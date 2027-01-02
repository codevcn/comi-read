import * as path from 'path';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import chokidar, { FSWatcher } from 'chokidar';
import { Repository } from 'typeorm';
import { FolderWatchMethod, FolderWatchMode, ServerSettingKey } from '../../common/enums';
import { findBestMatchingRoot, normalizePath, normalizePathForCompare } from '../../common/path-safety';
import { Library, ServerSetting } from '../../infrastructure/database/entities';
import { ScannerService } from './scanner.service';

const WATCHER_QUIET_MS = 30_000;
const WATCHER_CAP_MS = 10 * 60_000;
const MAX_WATCHER_SCOPED_FOLDERS = 20;

interface LibraryWatcherState {
  libraryId: number;
  roots: string[];
  watcher: FSWatcher;
  method: FolderWatchMethod;
  firstChangeMs?: number;
  debounceTimer?: NodeJS.Timeout;
  pendingFolders: Set<string>;
  forceFullScan: boolean;
}

@Injectable()
export class FolderWatchService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FolderWatchService.name);
  private readonly watchers = new Map<number, LibraryWatcherState>();
  private enabled = true;

  constructor(
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    private readonly scanner: ScannerService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.reconcileWatchers();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopAll();
  }

  async stopAll(): Promise<void> {
    for (const [libId] of this.watchers) {
      await this.stopLibraryWatcher(libId);
    }
  }

  async stopLibraryWatcher(libraryId: number): Promise<void> {
    const state = this.watchers.get(libraryId);
    if (!state) return;
    if (state.debounceTimer) clearTimeout(state.debounceTimer);
    try {
      await state.watcher.close();
    } catch {
      // ignore
    }
    this.watchers.delete(libraryId);
  }

  async reconcileWatchers(): Promise<void> {
    const setting = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableFolderWatching } });
    this.enabled = setting?.value !== 'false';
    if (!this.enabled) {
      await this.stopAll();
      return;
    }

    const libs = await this.libraryRepo.find({ relations: { folders: true } });
    const activeIds = new Set<number>();

    for (const lib of libs) {
      activeIds.add(lib.id);
      if (lib.folderWatchMode === FolderWatchMode.Off) {
        await this.stopLibraryWatcher(lib.id);
        lib.folderWatchState = { effectiveMethod: FolderWatchMethod.Off, lastCheckedUtc: new Date().toISOString() };
        await this.libraryRepo.save(lib);
        continue;
      }
      await this.startOrRestartWatcher(lib);
    }

    for (const existingId of this.watchers.keys()) {
      if (!activeIds.has(existingId)) {
        await this.stopLibraryWatcher(existingId);
      }
    }
  }

  async startOrRestartWatcher(lib: Library): Promise<void> {
    await this.stopLibraryWatcher(lib.id);
    const roots = (lib.folders ?? []).map((f) => normalizePath(f.path)).filter(Boolean);
    if (roots.length === 0) return;

    const usePolling = lib.folderWatchMode === FolderWatchMode.Polling;
    const method = usePolling ? FolderWatchMethod.Polling : FolderWatchMethod.FileWatcher;

    try {
      const watcher = chokidar.watch(roots, {
        ignoreInitial: true,
        persistent: true,
        usePolling,
        interval: usePolling ? 15_000 : undefined,
        ignored: /(^|[\/\\])\..|Thumbs\.db|\.DS_Store/,
        awaitWriteFinish: { stabilityThreshold: 2_000, pollInterval: 250 },
      });

      const state: LibraryWatcherState = {
        libraryId: lib.id,
        roots,
        watcher,
        method,
        pendingFolders: new Set<string>(),
        forceFullScan: false,
      };
      const onFileChange = (filePath: string) => this.scheduleDebouncedScan(state, filePath, false);
      const onDirRemoved = (dirPath: string) => this.scheduleDebouncedScan(state, dirPath, true);

      watcher.on('add', onFileChange);
      watcher.on('change', onFileChange);
      watcher.on('unlink', onFileChange);
      watcher.on('unlinkDir', onDirRemoved);
      watcher.on('error', (err) => {
        this.logger.warn(`Watcher error on library ${lib.id}: ${(err as Error).message}`);
        if (!usePolling && lib.folderWatchMode === FolderWatchMode.Automatic) {
          this.logger.log(`Falling back library ${lib.id} watcher to Polling mode`);
          void this.fallbackToPolling(lib.id);
        }
      });

      this.watchers.set(lib.id, state);
      lib.folderWatchState = { effectiveMethod: method, lastCheckedUtc: new Date().toISOString() };
      await this.libraryRepo.save(lib);
    } catch (err) {
      this.logger.error(`Failed to start watcher for library ${lib.id}: ${(err as Error).message}`);
      lib.folderWatchState = {
        effectiveMethod: FolderWatchMethod.Failed,
        lastCheckedUtc: new Date().toISOString(),
      };
      await this.libraryRepo.save(lib);
    }
  }

  private async fallbackToPolling(libraryId: number): Promise<void> {
    const lib = await this.libraryRepo.findOne({ where: { id: libraryId }, relations: { folders: true } });
    if (!lib) return;
    lib.folderWatchMode = FolderWatchMode.Polling;
    await this.libraryRepo.save(lib);
    await this.startOrRestartWatcher(lib);
  }

  private scheduleDebouncedScan(state: LibraryWatcherState, changedPath: string, isDirEvent: boolean): void {
    const now = Date.now();
    if (!state.firstChangeMs) state.firstChangeMs = now;
    if (state.debounceTimer) clearTimeout(state.debounceTimer);

    const normChanged = normalizePath(changedPath);
    const targetDir = isDirEvent ? normalizePath(path.dirname(normChanged)) : normalizePath(path.dirname(normChanged));
    const ownerRoot = findBestMatchingRoot(targetDir, state.roots);

    if (
      !ownerRoot ||
      normalizePathForCompare(targetDir) === normalizePathForCompare(ownerRoot) ||
      (isDirEvent && normalizePathForCompare(normChanged) === normalizePathForCompare(ownerRoot))
    ) {
      state.forceFullScan = true;
    } else if (!state.forceFullScan) {
      state.pendingFolders.add(targetDir);
      if (state.pendingFolders.size > MAX_WATCHER_SCOPED_FOLDERS) {
        state.forceFullScan = true;
        state.pendingFolders.clear();
      }
    }

    const remainingCap = Math.max(0, state.firstChangeMs + WATCHER_CAP_MS - now);
    const delay = Math.min(WATCHER_QUIET_MS, remainingCap);

    state.debounceTimer = setTimeout(() => {
      const useFull = state.forceFullScan || state.pendingFolders.size === 0;
      const scopedFolders = useFull ? undefined : [...state.pendingFolders];
      state.firstChangeMs = undefined;
      state.debounceTimer = undefined;
      state.forceFullScan = false;
      state.pendingFolders.clear();

      void this.scanner.enqueueLibraryScan(state.libraryId, {
        force: false,
        scopedFolders,
      });
    }, delay);
    state.debounceTimer.unref();
  }

  getStatus(libraryId: number) {
    const w = this.watchers.get(libraryId);
    return {
      libraryId,
      watching: Boolean(w),
      effectiveMethod: w ? w.method : FolderWatchMethod.Off,
      pendingScan: Boolean(w?.debounceTimer),
    };
  }
}
