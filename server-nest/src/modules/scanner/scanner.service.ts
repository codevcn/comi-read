import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { MessageFactory, TaskSchedulerConstants } from '../../common/constants';
import {
  AgeRating,
  CoverImageSize,
  EncodeFormat,
  FileTypeGroup,
  ImageKind,
  ImageOrigin,
  LibraryType,
  MangaFormat,
  PersonRole,
  PublicationStatus,
  ScanOutcome,
  ServerSettingKey,
} from '../../common/enums';
import {
  escapeSqlLikePrefix,
  findBestMatchingRoot,
  isLibraryTrashPath,
  isPathInsideRoot,
  naturalCompare,
  normalizePath,
  normalizePathForCompare,
  normalizeSeriesName,
} from '../../common/path-safety';
import {
  Chapter,
  ChapterPeople,
  Genre,
  ImageFile,
  Library,
  LibrarySeries,
  MangaFile,
  MediaError,
  Person,
  Series,
  SeriesMetadata,
  SeriesMetadataPeople,
  ServerSetting,
  Tag,
  Volume,
} from '../../infrastructure/database/entities';
import { ArchiveService, ComicInfo, EpubMetadata } from '../../infrastructure/media/archive.service';
import { ImageService } from '../../infrastructure/media/image.service';
import { JobHandlerResult, JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { SignalRService } from '../../infrastructure/realtime/signalr.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { KavitaParser, ParsedInfo } from './parser';

export interface ScanOptions {
  force?: boolean;
  scopedFolders?: string[];
  seriesIdFilter?: number;
}

export interface ScanLibraryResult {
  libraryId: number;
  outcome: ScanOutcome;
  filesFound: number;
  filesSkippedUnchanged: number;
  filesDeleted: number;
  seriesAdded: number;
  seriesUpdated: number;
  seriesRemoved: number;
  unreadableFolders: string[];
  emptyRoots: string[];
  statErrorCount: number;
  scopedFolders?: string[];
  durationMs: number;
  walkMs: number;
  parseMs: number;
  dbMs: number;
  coverMs: number;
  peakRssMb: number;
  error?: string;
}

export interface FolderScanEnqueueResult {
  ok: true;
  jobId: number | null;
  aborted?: boolean;
  reason?: string;
}

interface ScanLibraryPayload {
  libraryId: number;
  force?: boolean;
  scopedFolders?: string[];
  seriesIdFilter?: number;
}

interface ExistingFileRow {
  id: number;
  filePath: string;
  bytes: number;
  fileLastWriteTimeUtc: string | null;
  pages: number;
  chapterId: number;
  volumeId: number;
  seriesId: number;
  chCoverImageFileId: number | null;
  chCoverImageLocked: number | boolean;
  chCoverFileWriteTimeUtc: string | null;
}

interface DiskFileEntry {
  filePath: string;
  libraryRoot: string;
  size: number;
  mtimeIso: string;
}

interface PrecomputedCoverMeta {
  fileName: string;
  primaryColor: string;
  secondaryColor: string;
}

interface ParsedBatchItem {
  disk: DiskFileEntry;
  parsed: ParsedInfo;
  pageCount: number;
  wordCount: number;
  epubMeta?: EpubMetadata;
  pdfMeta?: {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string;
    pageCount: number;
    creationDate?: string;
  };
  precomputedCover?: PrecomputedCoverMeta | null;
}

const JOB_SCAN_LIBRARY = 'scanner.scan-library';
const JOB_SCAN_ALL = 'scanner.scan-all';
const JOB_SCAN_SERIES = 'scanner.scan-series';
const JOB_REFRESH_COVERS = 'metadata.refresh-covers';

const MAX_SCOPED_FOLDERS_BEFORE_FULL = 20;
const SQLITE_DELETE_BATCH_SIZE = 500;
const SQLITE_INSERT_BATCH_SIZE = 200;

const SPLIT_LIST = (raw?: string): string[] =>
  raw
    ? raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function dedupeFolders(folders?: string[]): string[] | undefined {
  if (!folders || folders.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of folders) {
    const norm = normalizePath(raw);
    if (!norm) continue;
    const key = normalizePathForCompare(norm);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Remove nested child directories when a parent directory is already in the scan list.
 */
function collapseNestedFolders(folders: string[]): string[] {
  const unique = dedupeFolders(folders) ?? [];
  const sorted = [...unique].sort(
    (a, b) => normalizePathForCompare(a).length - normalizePathForCompare(b).length,
  );
  const out: string[] = [];
  for (const f of sorted) {
    if (out.some((parent) => isPathInsideRoot(f, parent))) continue;
    out.push(f);
  }
  return out;
}

function mergeScopedFolders(a?: string[], b?: string[]): string[] | undefined {
  // Either empty/undefined means a full-library scan — preserve the wider scope.
  if (!a || a.length === 0 || !b || b.length === 0) return undefined;
  const collapsed = collapseNestedFolders([...a, ...b]);
  if (collapsed.length > MAX_SCOPED_FOLDERS_BEFORE_FULL) return undefined;
  return collapsed;
}

function mergeScanLibraryPayload(
  existing: ScanLibraryPayload,
  incoming: ScanLibraryPayload,
): ScanLibraryPayload {
  return {
    libraryId: existing.libraryId,
    force: Boolean(existing.force) || Boolean(incoming.force),
    scopedFolders: mergeScopedFolders(existing.scopedFolders, incoming.scopedFolders),
    seriesIdFilter:
      existing.seriesIdFilter && existing.seriesIdFilter === incoming.seriesIdFilter
        ? existing.seriesIdFilter
        : undefined,
  };
}

function computeCommonParentDirectory(dirs: string[]): string | null {
  if (dirs.length === 0) return null;
  const splitParts = dirs.map((d) => normalizePath(d).split('/').filter(Boolean));
  const first = splitParts[0];
  let commonLen = first.length;
  const caseInsensitive = process.platform === 'win32';
  for (let i = 1; i < splitParts.length; i++) {
    const cur = splitParts[i];
    const max = Math.min(commonLen, cur.length);
    let j = 0;
    while (j < max) {
      const a = caseInsensitive ? first[j].toLowerCase() : first[j];
      const b = caseInsensitive ? cur[j].toLowerCase() : cur[j];
      if (a !== b) break;
      j++;
    }
    commonLen = j;
  }
  if (commonLen === 0) return null;
  const prefix = normalizePath(dirs[0]).startsWith('//')
    ? '//'
    : normalizePath(dirs[0]).startsWith('/')
      ? '/'
      : '';
  return normalizePath(prefix + first.slice(0, commonLen).join('/'));
}

export function computeSeriesFolderLayout(
  libraryRoots: string[],
  filePaths: string[],
): {
  folderPath: string | null;
  lowestFolderPath: string | null;
  scanTargets: string[];
} {
  if (filePaths.length === 0) {
    return { folderPath: null, lowestFolderPath: null, scanTargets: [] };
  }

  const dirsByRoot = new Map<string, { root: string; dirs: Set<string> }>();
  const allDirs = new Set<string>();
  const looseTargets: string[] = [];

  for (const fp of filePaths) {
    const dir = normalizePath(path.dirname(fp));
    allDirs.add(dir);
    const root = findBestMatchingRoot(fp, libraryRoots);
    if (!root) continue;
    const key = normalizePathForCompare(root);
    let bucket = dirsByRoot.get(key);
    if (!bucket) {
      bucket = { root, dirs: new Set<string>() };
      dirsByRoot.set(key, bucket);
    }
    bucket.dirs.add(dir);
    if (normalizePathForCompare(dir) !== key) {
      looseTargets.push(dir);
    }
  }

  let lowestFolderPath: string | null = null;
  if (dirsByRoot.size === 1) {
    const only = [...dirsByRoot.values()][0];
    const common = computeCommonParentDirectory([...only.dirs]);
    if (
      common &&
      isPathInsideRoot(common, only.root, { allowEqual: false })
    ) {
      lowestFolderPath = common;
    }
  }

  // Prefer lowestFolderPath when it cleanly isolates the series below root; otherwise scan unique file parent dirs
  const scanTargets = lowestFolderPath
    ? [lowestFolderPath]
    : collapseNestedFolders([...allDirs].filter((d) => {
        const matched = findBestMatchingRoot(d, libraryRoots);
        return matched !== null && normalizePathForCompare(d) !== normalizePathForCompare(matched);
      }));

  // Fallback to exact dirs only when files sit directly under library root (never silently upgrade to full library scan)
  const fallbackTargets = scanTargets.length > 0 ? scanTargets : collapseNestedFolders([...allDirs]);

  const firstDir = [...allDirs].sort(naturalCompare)[0] ?? null;
  const folderPath = lowestFolderPath ?? firstDir ?? looseTargets[0] ?? null;

  return { folderPath, lowestFolderPath, scanTargets: fallbackTargets };
}

function isFailureOutcome(outcome: ScanOutcome): boolean {
  return (
    outcome === ScanOutcome.RootMissing ||
    outcome === ScanOutcome.RootEmpty ||
    outcome === ScanOutcome.RootUnreadable ||
    outcome === ScanOutcome.Failed
  );
}

function toJobHandlerResult(res: ScanLibraryResult | null): JobHandlerResult {
  if (!res) {
    return { status: 'completed', outcome: 'Skipped', result: null };
  }
  const outcomeName = ScanOutcome[res.outcome] ?? String(res.outcome);
  if (isFailureOutcome(res.outcome)) {
    return {
      status: 'failed',
      outcome: outcomeName,
      error: res.error ?? `Scan ended with ${outcomeName}`,
      result: res as unknown as Record<string, unknown>,
    };
  }
  return {
    status: 'completed',
    outcome: outcomeName,
    result: res as unknown as Record<string, unknown>,
  };
}

function rssMb(): number {
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
}

@Injectable()
export class ScannerService implements OnModuleInit {
  private readonly logger = new Logger(ScannerService.name);
  private scanChain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(LibrarySeries) private readonly librarySeriesRepo: Repository<LibrarySeries>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(SeriesMetadata) private readonly seriesMetaRepo: Repository<SeriesMetadata>,
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(SeriesMetadataPeople) private readonly smpRepo: Repository<SeriesMetadataPeople>,
    @InjectRepository(ChapterPeople) private readonly cpRepo: Repository<ChapterPeople>,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(MediaError) private readonly mediaErrorRepo: Repository<MediaError>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    private readonly storage: StorageService,
    private readonly archive: ArchiveService,
    private readonly imageService: ImageService,
    private readonly jobQueue: JobQueueService,
    private readonly signalR: SignalRService,
  ) {}

  onModuleInit(): void {
    this.jobQueue.registerHandler<{ seriesId: number }>('scanner.refresh-series-covers', ({ seriesId }) =>
      this.serializeCatalogWrite(async () => {
        const format = await this.getEncodeFormat();
        const size = await this.getCoverImageSize();
        await this.recalculateSeriesTotalsAndCovers(seriesId, format, size);
      }),
    );
    this.jobQueue.registerHandler<ScanLibraryPayload>(
      JOB_SCAN_LIBRARY,
      async (p) => {
        const res = await this.scanLibrary(p.libraryId, {
          force: Boolean(p.force),
          scopedFolders: p.scopedFolders,
          seriesIdFilter: p.seriesIdFilter,
        });
        return toJobHandlerResult(res);
      },
      { mergePayload: mergeScanLibraryPayload },
    );

    this.jobQueue.registerHandler<{ force?: boolean }>(
      JOB_SCAN_ALL,
      async (p) => {
        const results = await this.scanAllLibraries(Boolean(p.force));
        const failed = results.filter((r) => isFailureOutcome(r.outcome));
        if (failed.length > 0) {
          const summary = failed
            .map((f) => `lib#${f.libraryId}=${ScanOutcome[f.outcome] ?? f.outcome}${f.error ? ` (${f.error})` : ''}`)
            .join('; ');
          return {
            status: 'failed',
            outcome: 'PartialFailure',
            error: summary,
            result: { libraries: results },
          };
        }
        return {
          status: 'completed',
          outcome: 'Completed',
          result: { libraries: results },
        };
      },
      {
        mergePayload: (existing, incoming) => ({
          force: Boolean(existing.force) || Boolean(incoming.force),
        }),
      },
    );

    this.jobQueue.registerHandler<{ seriesId: number; force?: boolean }>(
      JOB_SCAN_SERIES,
      async (p) => {
        const res = await this.scanSeries(p.seriesId, Boolean(p.force));
        return toJobHandlerResult(res);
      },
      {
        mergePayload: (existing, incoming) => ({
          seriesId: existing.seriesId,
          force: Boolean(existing.force) || Boolean(incoming.force),
        }),
      },
    );

    this.jobQueue.registerHandler<{ libraryId: number; force?: boolean }>(
      JOB_REFRESH_COVERS,
      async (p) => {
        await this.refreshCoversForLibrary(p.libraryId, Boolean(p.force));
        return { status: 'completed', outcome: 'Completed' };
      },
      {
        mergePayload: (existing, incoming) => ({
          libraryId: existing.libraryId,
          force: Boolean(existing.force) || Boolean(incoming.force),
        }),
      },
    );
  }

  enqueueSeriesCoverRefresh(seriesId: number) {
    return this.jobQueue.enqueue('scanner.refresh-series-covers', { seriesId }, {
      queue: TaskSchedulerConstants.ScanQueue,
      dedupKey: 'covers:series:' + seriesId,
    });
  }

  async enqueueLibraryScan(libraryId: number, forceOrOptions: boolean | ScanOptions = false) {
    const opts: ScanOptions =
      typeof forceOrOptions === 'boolean' ? { force: forceOrOptions } : forceOrOptions;
    const scopedFolders = dedupeFolders(opts.scopedFolders);
    return this.jobQueue.enqueue<ScanLibraryPayload>(
      JOB_SCAN_LIBRARY,
      {
        libraryId,
        force: Boolean(opts.force),
        scopedFolders: scopedFolders ? collapseNestedFolders(scopedFolders) : undefined,
        seriesIdFilter: opts.seriesIdFilter,
      },
      {
        queue: TaskSchedulerConstants.ScanQueue,
        dedupKey: `scan:library:${libraryId}`,
        mergePayload: mergeScanLibraryPayload,
      },
    );
  }

  async enqueueAllLibrariesScan(force = false) {
    return this.jobQueue.enqueue(
      JOB_SCAN_ALL,
      { force },
      { queue: TaskSchedulerConstants.ScanQueue, dedupKey: 'scan:all' },
    );
  }

  async enqueueSeriesScan(seriesId: number, force = false) {
    return this.jobQueue.enqueue(
      JOB_SCAN_SERIES,
      { seriesId, force },
      { queue: TaskSchedulerConstants.ScanQueue, dedupKey: `scan:series:${seriesId}` },
    );
  }

  /**
   * Match `folderPath` to a single owning series inside `libraryId` when possible,
   * honoring `abortOnNoSeriesMatch` (matching upstream Kavita ScanFolder semantics).
   */
  async enqueueFolderScan(
    libraryId: number,
    folderPath: string,
    ownerRoot: string,
    abortOnNoSeriesMatch = false,
  ): Promise<FolderScanEnqueueResult> {
    const norm = normalizePath(folderPath);
    const isRoot = normalizePathForCompare(norm) === normalizePathForCompare(ownerRoot);

    if (isRoot) {
      if (abortOnNoSeriesMatch) {
        return { ok: true, jobId: null, aborted: true, reason: 'FolderIsLibraryRoot' };
      }
      const job = await this.enqueueLibraryScan(libraryId, { force: false });
      return { ok: true, jobId: job.id };
    }

    const matchingSeriesId = await this.findSingleOwningSeriesForFolder(libraryId, norm);
    if (matchingSeriesId !== null) {
      const job = await this.enqueueSeriesScan(matchingSeriesId, false);
      return { ok: true, jobId: job.id };
    }

    if (abortOnNoSeriesMatch) {
      return { ok: true, jobId: null, aborted: true, reason: 'NoSingleSeriesMatch' };
    }

    const job = await this.enqueueLibraryScan(libraryId, {
      force: false,
      scopedFolders: [norm],
    });
    return { ok: true, jobId: job.id };
  }

  async enqueueRefreshCovers(libraryId: number, force = false) {
    return this.jobQueue.enqueue(
      JOB_REFRESH_COVERS,
      { libraryId, force },
      { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: `covers:library:${libraryId}` },
    );
  }

  async scanAllLibraries(force = false): Promise<ScanLibraryResult[]> {
    const libs = await this.libraryRepo.find({ order: { id: 'ASC' } });
    const results: ScanLibraryResult[] = [];
    for (const lib of libs) {
      results.push(await this.scanLibrary(lib.id, { force }));
    }
    return results;
  }

  async scanSeries(seriesId: number, force = false): Promise<ScanLibraryResult | null> {
    const series = await this.seriesRepo.findOne({ where: { id: seriesId } });
    if (!series) return null;

    const library = await this.libraryRepo.findOne({
      where: { id: series.libraryId },
      relations: { folders: true },
    });
    if (!library) return null;
    const roots = (library.folders ?? []).map((f) => f.path).filter(Boolean);

    const fileRows: Array<{ filePath: string }> = await this.fileRepo
      .createQueryBuilder('mf')
      .innerJoin('mf.chapter', 'ch')
      .innerJoin('ch.volume', 'v')
      .select('mf.filePath', 'filePath')
      .where('v.seriesId = :seriesId', { seriesId })
      .getRawMany();

    let scanTargets: string[];
    if (fileRows.length > 0) {
      const layout = computeSeriesFolderLayout(
        roots,
        fileRows.map((r) => r.filePath),
      );
      scanTargets = layout.scanTargets;
    } else if (series.lowestFolderPath || series.folderPath) {
      scanTargets = [normalizePath(series.lowestFolderPath ?? series.folderPath!)];
    } else {
      scanTargets = [];
    }

    if (scanTargets.length === 0) {
      this.logger.warn(`Series #${seriesId} has no resolvable folder path; skipping series scan.`);
      return null;
    }

    return this.scanLibrary(series.libraryId, {
      force,
      scopedFolders: scanTargets,
      seriesIdFilter: series.id,
    });
  }

  async scanLibrary(
    libraryId: number,
    forceOrOptions: boolean | ScanOptions = false,
    scopedFolder?: string,
  ): Promise<ScanLibraryResult> {
    const options: ScanOptions =
      typeof forceOrOptions === 'boolean'
        ? {
            force: forceOrOptions,
            scopedFolders: scopedFolder ? [scopedFolder] : undefined,
          }
        : {
            force: Boolean(forceOrOptions.force),
            scopedFolders: forceOrOptions.scopedFolders ?? (scopedFolder ? [scopedFolder] : undefined),
            seriesIdFilter: forceOrOptions.seriesIdFilter,
          };

    return this.serializeCatalogWrite(() => this.scanLibraryInternal(libraryId, options));
  }

  // Share the in-process scanner lock with direct catalog mutations.
  serializeCatalogWrite<T>(write: () => Promise<T>): Promise<T> {
    const run = this.scanChain.then(write);
    this.scanChain = run.catch(() => undefined);
    return run;
  }

  private async scanLibraryInternal(libraryId: number, options: ScanOptions): Promise<ScanLibraryResult> {
    const startMs = Date.now();
    const force = Boolean(options.force);
    const seriesIdFilter = options.seriesIdFilter;
    const requestedFolders = dedupeFolders(options.scopedFolders);
    const isScoped = Boolean(requestedFolders && requestedFolders.length > 0);
    let peakRss = rssMb();
    const trackRss = () => {
      const cur = rssMb();
      if (cur > peakRss) peakRss = cur;
    };

    let walkMs = 0;
    let parseMs = 0;
    let dbMs = 0;
    let coverMs = 0;

    const makeEmptyResult = (
      outcome: ScanOutcome,
      overrides: Partial<ScanLibraryResult> = {},
    ): ScanLibraryResult => ({
      libraryId,
      outcome,
      filesFound: 0,
      filesSkippedUnchanged: 0,
      filesDeleted: 0,
      seriesAdded: 0,
      seriesUpdated: 0,
      seriesRemoved: 0,
      unreadableFolders: [],
      emptyRoots: [],
      statErrorCount: 0,
      scopedFolders: requestedFolders,
      durationMs: Date.now() - startMs,
      walkMs,
      parseMs,
      dbMs,
      coverMs,
      peakRssMb: peakRss,
      ...overrides,
    });

    const library = await this.libraryRepo.findOne({
      where: { id: libraryId },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
    });
    if (!library) {
      return makeEmptyResult(ScanOutcome.Failed, { error: 'Library not found' });
    }

    const roots = (library.folders ?? []).map((f) => normalizePath(f.path)).filter(Boolean);
    const unreadableFolders: string[] = [];
    const emptyRoots: string[] = [];
    const statErrorPaths = new Set<string>();

    // Safeguard 1: Abort without deleting catalog if ANY root folder is missing/inaccessible
    for (const root of roots) {
      const ok = await this.storage.isDirectoryAccessible(root);
      if (!ok) {
        const msg = `Root folder inaccessible: ${root}. Aborting scan to preserve catalog.`;
        this.logger.error(msg);
        library.scanInfo = {
          lastOutcome: ScanOutcome.RootMissing,
          lastError: msg,
          lastDurationMs: Date.now() - startMs,
        };
        await this.libraryRepo.save(library);
        await this.signalR.sendMessage(
          MessageFactory.Error,
          {
            name: MessageFactory.Error,
            title: 'Root folder inaccessible',
            subTitle: msg,
            body: { libraryId: library.id, libraryName: library.name, folders: [root] },
          },
          true,
        );
        return makeEmptyResult(ScanOutcome.RootMissing, {
          unreadableFolders: [root],
          error: msg,
        });
      }
    }

    const allowedGroups = new Set<FileTypeGroup>(
      (library.libraryFileTypes ?? []).map((g) => g.fileTypeGroup),
    );
    const excludePatterns = (library.libraryExcludePatterns ?? []).map((p) => p.pattern).filter(Boolean);

    // Build scan targets strictly contained within configured library roots
    const scanTargets: Array<{ target: string; ownerRoot: string }> = [];
    if (isScoped && requestedFolders) {
      for (const f of collapseNestedFolders(requestedFolders)) {
        const ownerRoot = findBestMatchingRoot(f, roots);
        if (!ownerRoot) {
          this.logger.warn(`Ignoring scoped folder outside library #${library.id} roots: ${f}`);
          continue;
        }
        scanTargets.push({ target: f, ownerRoot });
      }
    } else {
      for (const r of roots) {
        scanTargets.push({ target: r, ownerRoot: r });
      }
    }

    if (isScoped && scanTargets.length === 0) {
      return makeEmptyResult(ScanOutcome.Failed, {
        error: 'No scoped folder belongs to this library',
      });
    }

    const walkStart = Date.now();
    const diskFiles: DiskFileEntry[] = [];
    const scannedOkTargets: string[] = [];
    const rootFilesFound = new Map<string, number>();
    for (const r of roots) rootFilesFound.set(normalizePathForCompare(r), 0);

    for (const { target, ownerRoot } of scanTargets) {
      const beforeCount = diskFiles.length;
      const beforeUnreadable = unreadableFolders.length;
      const status = await this.walkDirectory(
        target,
        ownerRoot,
        library,
        allowedGroups,
        excludePatterns,
        diskFiles,
        unreadableFolders,
        statErrorPaths,
        isScoped,
      );
      if (status === 'ok' || status === 'missing_scoped') {
        scannedOkTargets.push(target);
      } else if (beforeUnreadable === unreadableFolders.length) {
        unreadableFolders.push(normalizePath(target));
      }
      const rootKey = normalizePathForCompare(ownerRoot);
      rootFilesFound.set(rootKey, (rootFilesFound.get(rootKey) ?? 0) + (diskFiles.length - beforeCount));
    }
    walkMs = Date.now() - walkStart;
    trackRss();

    // Load lightweight existing MangaFile rows scoped to libraryId (+ scopedFolders / seriesIdFilter)
    const existingFiles = await this.loadExistingFileRows(
      library.id,
      isScoped ? scanTargets.map((s) => s.target) : undefined,
      seriesIdFilter,
    );
    const existingByPath = new Map<string, ExistingFileRow>();
    const existingCountByRoot = new Map<string, number>();
    for (const ef of existingFiles) {
      existingByPath.set(normalizePathForCompare(ef.filePath), ef);
      const matchedRoot = findBestMatchingRoot(ef.filePath, roots);
      if (matchedRoot) {
        const rk = normalizePathForCompare(matchedRoot);
        existingCountByRoot.set(rk, (existingCountByRoot.get(rk) ?? 0) + 1);
      }
    }

    const existingSeriesCount = await this.seriesRepo.count({ where: { libraryId: library.id } });

    // Safeguard 2 (whole-library & per-root): Never wipe catalog when a root suddenly yields 0 files
    if (!isScoped) {
      for (const r of roots) {
        const rk = normalizePathForCompare(r);
        if ((existingCountByRoot.get(rk) ?? 0) > 0 && (rootFilesFound.get(rk) ?? 0) === 0) {
          emptyRoots.push(r);
        }
      }

      if (diskFiles.length === 0 && existingSeriesCount > 0) {
        const msg = `Library "${library.name}" yielded 0 readable files while catalog holds ${existingSeriesCount} series. Aborting deletion.`;
        this.logger.warn(msg);
        library.scanInfo = {
          lastOutcome: ScanOutcome.RootEmpty,
          lastError: msg,
          lastFilesScanned: 0,
          lastDurationMs: Date.now() - startMs,
          unreadableFolders: [...new Set([...unreadableFolders, ...emptyRoots])],
        };
        await this.libraryRepo.save(library);
        return makeEmptyResult(ScanOutcome.RootEmpty, {
          unreadableFolders,
          emptyRoots,
          statErrorCount: statErrorPaths.size,
          error: msg,
        });
      }
    }

    // Load target series identity if scanning a single series (prevents mutating sibling series in same folder)
    let filterSeriesInfo: {
      id: number;
      format: MangaFormat;
      names: Set<string>;
    } | null = null;
    if (seriesIdFilter) {
      const targetSeries = await this.seriesRepo.findOne({
        where: { id: seriesIdFilter, libraryId: library.id },
        select: {
          id: true,
          format: true,
          normalizedName: true,
          normalizedOriginalName: true,
          normalizedLocalizedName: true,
        },
      });
      if (!targetSeries) {
        return makeEmptyResult(ScanOutcome.Failed, { error: `Series #${seriesIdFilter} not found in library #${library.id}` });
      }
      const names = new Set<string>(
        [
          targetSeries.normalizedName,
          targetSeries.normalizedOriginalName,
          targetSeries.normalizedLocalizedName,
        ].filter(Boolean),
      );
      filterSeriesInfo = { id: targetSeries.id, format: targetSeries.format, names };
    }

    const encodeFormat = await this.getEncodeFormat();
    const coverSize = await this.getCoverImageSize();

    const parseStart = Date.now();
    let filesSkippedUnchanged = 0;
    let matchingSeriesDiskCount = 0;
    const seenPaths = new Set<string>();
    const seriesGroups = new Map<string, ParsedBatchItem[]>();

    for (const disk of diskFiles) {
      const pathKey = normalizePathForCompare(disk.filePath);
      seenPaths.add(pathKey);

      const prev = existingByPath.get(pathKey);
      if (seriesIdFilter && !prev && filterSeriesInfo) {
        // Defer membership check until after parse
      }

      if (
        !force &&
        prev &&
        prev.bytes === disk.size &&
        prev.fileLastWriteTimeUtc === disk.mtimeIso &&
        prev.pages > 0
      ) {
        filesSkippedUnchanged++;
        if (seriesIdFilter && prev.seriesId === seriesIdFilter) {
          matchingSeriesDiskCount++;
        }
        continue;
      }

      const format = this.archive.detectFormat(disk.filePath);
      let comicInfo: ComicInfo | null = null;
      let epubMeta: EpubMetadata | undefined;
      let pdfMeta: ParsedBatchItem['pdfMeta'];
      let pageCount = 0;
      let wordCount = 0;
      let precomputedCover: PrecomputedCoverMeta | null | undefined;

      // Single-pass archive read: extract cover only when missing or source mtime changed & cover not locked
      const shouldExtractCoverNow =
        (format === MangaFormat.Archive || format === MangaFormat.Epub) &&
        (!prev ||
          force ||
          !prev.chCoverImageFileId ||
          (!Boolean(prev.chCoverImageLocked) && prev.chCoverFileWriteTimeUtc !== disk.mtimeIso));

      try {
        if (format === MangaFormat.Archive || format === MangaFormat.Epub || format === MangaFormat.Pdf) {
          const insp = await this.archive.inspectArchive(disk.filePath, {
            readComicInfo: library.enableMetadata,
            readCover: shouldExtractCoverNow,
          });
          pageCount = insp.pageCount;
          comicInfo = insp.comicInfo;
          epubMeta = insp.epubMeta;
          pdfMeta = insp.pdfMeta;
          if (epubMeta) {
            wordCount = epubMeta.wordCount;
          }
          if (shouldExtractCoverNow && insp.coverBuffer) {
            // Check seriesIdFilter before spending sharp CPU on an unrelated sibling archive
            const preParsed = KavitaParser.parseFile(
              disk.filePath,
              disk.libraryRoot,
              library.type,
              library.enableMetadata,
              comicInfo,
            );
            if (epubMeta?.series && preParsed) preParsed.series = epubMeta.series;
            const matchesFilter = !filterSeriesInfo || this.matchesSeriesFilter(preParsed, filterSeriesInfo);
            if (matchesFilter) {
              const coverStart = Date.now();
              const hashBase = `sc_${crypto.createHash('sha1').update(pathKey).digest('hex').slice(0, 16)}`;
              precomputedCover = await this.imageService.writeCoverThumbnail(
                insp.coverBuffer,
                hashBase,
                encodeFormat,
                coverSize,
              );
              coverMs += Date.now() - coverStart;
            }
          }
        } else if (format === MangaFormat.Image) {
          pageCount = 1;
        }
      } catch (err) {
        await this.recordMediaError(library.id, disk.filePath, (err as Error).message);
        continue;
      }

      const parsed = KavitaParser.parseFile(
        disk.filePath,
        disk.libraryRoot,
        library.type,
        library.enableMetadata,
        comicInfo,
      );
      if (!parsed) continue;

      if (epubMeta?.series) parsed.series = epubMeta.series;
      else if (epubMeta?.title && !parsed.series) parsed.series = epubMeta.title;
      if (pdfMeta?.title && library.enableMetadata && format === MangaFormat.Pdf) {
        parsed.title = pdfMeta.title;
      }
      if (epubMeta?.volumeIndex) {
        const vr = KavitaParser.parseRange(epubMeta.volumeIndex);
        parsed.volumes = vr.normalized;
        parsed.volumeMinNumber = vr.min;
        parsed.volumeMaxNumber = vr.max;
      }

      if (filterSeriesInfo && !this.matchesSeriesFilter(parsed, filterSeriesInfo)) {
        continue;
      }
      if (filterSeriesInfo) {
        matchingSeriesDiskCount++;
      }

      const groupKey = `${normalizeSeriesName(parsed.series)}::${parsed.format}`;
      let list = seriesGroups.get(groupKey);
      if (!list) {
        list = [];
        seriesGroups.set(groupKey, list);
      }
      list.push({ disk, parsed, pageCount, wordCount, epubMeta, pdfMeta, precomputedCover });
    }
    const parseCoverMs = coverMs;
    parseMs = Math.max(0, Date.now() - parseStart - parseCoverMs);
    trackRss();

    // User-approved Kavita-safe behavior: ScanSeries with 0 files remaining on disk aborts without deleting series
    if (filterSeriesInfo && matchingSeriesDiskCount === 0 && existingFiles.length > 0) {
      const msg = `Series #${filterSeriesInfo.id} yielded 0 files on disk during series scan. Aborting without deletion; run library scan or delete series to remove.`;
      this.logger.warn(msg);
      return makeEmptyResult(ScanOutcome.Completed, {
        filesFound: diskFiles.length,
        filesSkippedUnchanged,
        unreadableFolders,
        statErrorCount: statErrorPaths.size,
      });
    }

    const dbStart = Date.now();
    const nowIso = new Date().toISOString();
    let seriesAdded = 0;
    let seriesUpdated = 0;
    let seriesRemoved = 0;
    let filesDeleted = 0;
    const affectedSeriesIds = new Set<number>();
    const precomputedCoversByChapterId = new Map<number, { meta: PrecomputedCoverMeta; mtimeIso: string }>();
    const seriesEventsToEmit: Array<{ isNew: boolean; seriesId: number; seriesName: string }> = [];

    // Preload Genres, Tags, and People referenced in this scan batch (eliminates per-file N+1 queries)
    const { genreMap, tagMap, personMap } = await this.preloadMetadataDictionaries(seriesGroups);

    for (const items of seriesGroups.values()) {
      const txResult = await this.upsertSeriesGroupTransaction(
        library,
        items,
        existingByPath,
        genreMap,
        tagMap,
        personMap,
        nowIso,
        filterSeriesInfo?.id,
      );
      if (!txResult) continue;
      if (txResult.isNew) seriesAdded++;
      else seriesUpdated++;
      affectedSeriesIds.add(txResult.seriesId);
      for (const oldSid of txResult.movedFromSeriesIds) {
        affectedSeriesIds.add(oldSid);
      }
      for (const [chId, info] of txResult.coversByChapterId) {
        precomputedCoversByChapterId.set(chId, info);
      }
      seriesEventsToEmit.push({
        isNew: txResult.isNew,
        seriesId: txResult.seriesId,
        seriesName: txResult.seriesName,
      });
    }

    // Cleanup missing files AFTER upserts (full scan or successfully scanned scoped folders)
    const removedSeriesIds: number[] = [];
    const canRunCleanup = !isScoped || scannedOkTargets.length > 0;
    if (canRunCleanup) {
      const unreadableNorms = unreadableFolders.map((uf) => normalizePath(uf));
      const emptyRootNorms = emptyRoots.map((er) => normalizePath(er));

      const removedFiles = existingFiles.filter((ef) => {
        const key = normalizePathForCompare(ef.filePath);
        if (seenPaths.has(key)) return false;
        if (statErrorPaths.has(key)) return false;
        if (unreadableNorms.some((uf) => isPathInsideRoot(ef.filePath, uf))) return false;
        if (emptyRootNorms.some((er) => isPathInsideRoot(ef.filePath, er))) return false;
        if (isScoped) {
          if (seriesIdFilter && ef.seriesId !== seriesIdFilter) return false;
          if (!scannedOkTargets.some((t) => isPathInsideRoot(ef.filePath, t))) return false;
        }
        return true;
      });

      if (removedFiles.length > 0) {
        filesDeleted = removedFiles.length;
        const impactedIds = new Set<number>(removedFiles.map((r) => r.seriesId));
        for (const sid of impactedIds) affectedSeriesIds.add(sid);

        await this.dataSource.transaction(async (manager) => {
          const mfRepo = manager.getRepository(MangaFile);
          for (const idChunk of chunkArray(removedFiles.map((r) => r.id), SQLITE_DELETE_BATCH_SIZE)) {
            await mfRepo.delete({ id: In(idChunk) });
          }
          const deletedSids = await this.cleanupEmptyContainersInTx(manager, [...impactedIds]);
          for (const sid of deletedSids) {
            affectedSeriesIds.delete(sid);
            removedSeriesIds.push(sid);
          }
          seriesRemoved = deletedSids.length;
        });
      }
    }
    dbMs += Date.now() - dbStart;

    // Emit SignalR events strictly after DB commits
    for (const ev of seriesEventsToEmit) {
      if (!affectedSeriesIds.has(ev.seriesId)) continue;
      await this.signalR.sendMessage(
        ev.isNew ? MessageFactory.SeriesAdded : MessageFactory.ScanSeries,
        {
          name: ev.isNew ? MessageFactory.SeriesAdded : MessageFactory.ScanSeries,
          body: { libraryId: library.id, seriesId: ev.seriesId, seriesName: ev.seriesName },
        },
        false,
      );
    }
    for (const sid of removedSeriesIds) {
      await this.signalR.sendMessage(
        MessageFactory.SeriesRemoved,
        { name: MessageFactory.SeriesRemoved, body: { libraryId: library.id, seriesId: sid } },
        false,
      );
    }

    // Recalculate folder paths, page totals, and covers AFTER cleanup for ALL affected surviving series
    const recalcStart = Date.now();
    for (const sid of affectedSeriesIds) {
      await this.updateSeriesFolderPaths(sid, roots);
      await this.recalculateSeriesTotalsAndCovers(
        sid,
        encodeFormat,
        coverSize,
        false,
        precomputedCoversByChapterId,
      );
    }
    coverMs += Date.now() - recalcStart;

    // Clear per-scan collections promptly before returning
    seriesGroups.clear();
    existingByPath.clear();
    genreMap.clear();
    tagMap.clear();
    personMap.clear();
    precomputedCoversByChapterId.clear();
    trackRss();

    let finalOutcome: ScanOutcome;
    let finalError: string | null = null;
    if (!isScoped && emptyRoots.length > 0) {
      finalOutcome = ScanOutcome.RootEmpty;
      finalError = `One or more library roots yielded 0 files while catalog still has entries: ${emptyRoots.join(', ')}. Catalog preserved for those roots.`;
    } else if (!isScoped && diskFiles.length === 0 && existingSeriesCount === 0) {
      finalOutcome = ScanOutcome.CompletedEmpty;
    } else {
      finalOutcome = ScanOutcome.Completed;
    }

    const durationMs = Date.now() - startMs;
    library.lastScanned = nowIso;
    library.scanInfo = {
      lastOutcome: finalOutcome,
      lastFilesScanned: diskFiles.length,
      lastDurationMs: durationMs,
      unreadableFolders: [...new Set([...unreadableFolders, ...emptyRoots])],
      lastError: finalError,
    };
    await this.libraryRepo.save(library);

    this.logger.log(
      `Scan library #${library.id} (${ScanOutcome[finalOutcome]}): ` +
        `files=${diskFiles.length} skipped=${filesSkippedUnchanged} deleted=${filesDeleted} ` +
        `added=${seriesAdded} updated=${seriesUpdated} removed=${seriesRemoved} ` +
        `statErrors=${statErrorPaths.size} walk=${walkMs}ms parse=${parseMs}ms db=${dbMs}ms cover=${coverMs}ms ` +
        `total=${durationMs}ms rss=${peakRss}MB`,
    );

    return makeEmptyResult(finalOutcome, {
      filesFound: diskFiles.length,
      filesSkippedUnchanged,
      filesDeleted,
      seriesAdded,
      seriesUpdated,
      seriesRemoved,
      unreadableFolders,
      emptyRoots,
      statErrorCount: statErrorPaths.size,
      durationMs,
      walkMs,
      parseMs,
      dbMs,
      coverMs,
      peakRssMb: peakRss,
      error: finalError ?? undefined,
    });
  }

  private matchesSeriesFilter(
    parsed: ParsedInfo | null,
    filter: { format: MangaFormat; names: Set<string> },
  ): boolean {
    if (!parsed) return false;
    if (parsed.format !== filter.format && filter.format !== MangaFormat.Unknown) return false;
    const normSeries = normalizeSeriesName(parsed.series);
    const normLocalized = normalizeSeriesName(parsed.localizedSeries);
    return (
      (Boolean(normSeries) && filter.names.has(normSeries)) ||
      (Boolean(normLocalized) && filter.names.has(normLocalized))
    );
  }

  private async findSingleOwningSeriesForFolder(libraryId: number, normFolder: string): Promise<number | null> {
    const allSeries = await this.seriesRepo.find({
      where: { libraryId },
      select: { id: true, folderPath: true, lowestFolderPath: true },
    });

    const byLowest = allSeries.filter(
      (s) => s.lowestFolderPath && isPathInsideRoot(normFolder, s.lowestFolderPath),
    );
    if (byLowest.length === 1) return byLowest[0].id;
    if (byLowest.length > 1) return null;

    const byFolder = allSeries.filter(
      (s) => s.folderPath && isPathInsideRoot(normFolder, s.folderPath),
    );
    if (byFolder.length === 1) return byFolder[0].id;

    // Fallback: inspect actual MangaFile locations under normFolder
    const rows = await this.loadExistingFileRows(libraryId, [normFolder]);
    const seriesIds = new Set<number>(rows.map((r) => r.seriesId));
    return seriesIds.size === 1 ? [...seriesIds][0] : null;
  }

  private async loadExistingFileRows(
    libraryId: number,
    scopedFolders?: string[],
    seriesIdFilter?: number,
  ): Promise<ExistingFileRow[]> {
    const qb = this.fileRepo
      .createQueryBuilder('mf')
      .innerJoin('mf.chapter', 'ch')
      .innerJoin('ch.volume', 'v')
      .innerJoin('v.series', 's')
      .select([
        'mf.id AS id',
        'mf.filePath AS filePath',
        'mf.bytes AS bytes',
        'mf.fileLastWriteTimeUtc AS fileLastWriteTimeUtc',
        'mf.pages AS pages',
        'mf.chapterId AS chapterId',
        'ch.volumeId AS volumeId',
        'v.seriesId AS seriesId',
        'ch.coverImageFileId AS chCoverImageFileId',
        'ch.coverImageLocked AS chCoverImageLocked',
        'ch.coverFileWriteTimeUtc AS chCoverFileWriteTimeUtc',
      ])
      .where('s.libraryId = :libraryId', { libraryId });

    if (seriesIdFilter) {
      qb.andWhere('v.seriesId = :seriesIdFilter', { seriesIdFilter });
    }

    if (scopedFolders && scopedFolders.length > 0) {
      const clauses: string[] = [];
      const params: Record<string, string> = {};
      const caseInsensitive = process.platform === 'win32';
      scopedFolders.forEach((folder, idx) => {
        const cmp = normalizePathForCompare(folder, caseInsensitive);
        const prefix = `${escapeSqlLikePrefix(cmp.endsWith('/') ? cmp : `${cmp}/`)}%`;
        const col = caseInsensitive ? 'LOWER(mf.filePath)' : 'mf.filePath';
        clauses.push(`(${col} = :exact${idx} OR ${col} LIKE :pref${idx} ESCAPE '\\')`);
        params[`exact${idx}`] = cmp;
        params[`pref${idx}`] = prefix;
      });
      qb.andWhere(`(${clauses.join(' OR ')})`, params);
    }

    const raw = await qb.getRawMany<ExistingFileRow>();
    if (scopedFolders && scopedFolders.length > 0) {
      return raw.filter((r) => scopedFolders.some((f) => isPathInsideRoot(r.filePath, f)));
    }
    return raw;
  }

  private async preloadMetadataDictionaries(
    seriesGroups: Map<string, ParsedBatchItem[]>,
  ): Promise<{
    genreMap: Map<string, Genre>;
    tagMap: Map<string, Tag>;
    personMap: Map<string, Person>;
  }> {
    const genreTitles = new Map<string, string>();
    const tagTitles = new Map<string, string>();
    const personNames = new Map<string, string>();

    const collect = (map: Map<string, string>, raw?: string) => {
      const clean = raw?.trim();
      if (!clean) return;
      const norm = normalizeSeriesName(clean);
      if (norm && !map.has(norm)) map.set(norm, clean);
    };

    for (const items of seriesGroups.values()) {
      for (const item of items) {
        const ci = item.parsed.comicInfo;
        if (ci) {
          for (const g of SPLIT_LIST(ci.genre)) collect(genreTitles, g);
          for (const t of SPLIT_LIST(ci.tags)) collect(tagTitles, t);
          for (const raw of [
            ci.writer, ci.penciller, ci.inker, ci.colorist, ci.letterer,
            ci.coverArtist, ci.editor, ci.translator, ci.publisher, ci.imprint,
            ci.characters, ci.teams, ci.locations,
          ]) {
            for (const p of SPLIT_LIST(raw)) collect(personNames, p);
          }
        }
        if (item.epubMeta) {
          for (const g of item.epubMeta.genres) collect(genreTitles, g);
          for (const a of item.epubMeta.authors) collect(personNames, a);
          if (item.epubMeta.publisher) collect(personNames, item.epubMeta.publisher);
        }
      }
    }

    const loadOrCreate = async <T extends { id: number }>(
      repo: Repository<T>,
      normField: string,
      titleField: string,
      entries: Map<string, string>,
    ): Promise<Map<string, T>> => {
      const result = new Map<string, T>();
      if (entries.size === 0) return result;
      const norms = [...entries.keys()];
      for (const batch of chunkArray(norms, SQLITE_DELETE_BATCH_SIZE)) {
        const found = await repo
          .createQueryBuilder('e')
          .where(`e.${normField} IN (:...batch)`, { batch })
          .getMany();
        for (const row of found) {
          result.set((row as any)[normField], row);
        }
      }
      const missing = norms.filter((n) => !result.has(n));
      if (missing.length > 0) {
        for (const batch of chunkArray(missing, SQLITE_INSERT_BATCH_SIZE)) {
          await repo
            .createQueryBuilder()
            .insert()
            .values(
              batch.map((n) => ({
                [titleField]: entries.get(n)!,
                [normField]: n,
              })) as any,
            )
            .orIgnore()
            .execute();
        }
        for (const batch of chunkArray(missing, SQLITE_DELETE_BATCH_SIZE)) {
          const found = await repo
            .createQueryBuilder('e')
            .where(`e.${normField} IN (:...batch)`, { batch })
            .getMany();
          for (const row of found) {
            result.set((row as any)[normField], row);
          }
        }
      }
      return result;
    };

    const [genreMap, tagMap, personMap] = await Promise.all([
      loadOrCreate(this.genreRepo, 'normalizedTitle', 'title', genreTitles),
      loadOrCreate(this.tagRepo, 'normalizedTitle', 'title', tagTitles),
      loadOrCreate(this.personRepo, 'normalizedName', 'name', personNames),
    ]);

    return { genreMap, tagMap, personMap };
  }

  private async upsertSeriesGroupTransaction(
    library: Library,
    items: ParsedBatchItem[],
    existingByPath: Map<string, ExistingFileRow>,
    genreMap: Map<string, Genre>,
    tagMap: Map<string, Tag>,
    personMap: Map<string, Person>,
    nowIso: string,
    seriesIdFilter?: number,
  ): Promise<{
    isNew: boolean;
    seriesId: number;
    seriesName: string;
    movedFromSeriesIds: Set<number>;
    coversByChapterId: Map<number, { meta: PrecomputedCoverMeta; mtimeIso: string }>;
  } | null> {
    return this.dataSource.transaction(async (manager) => {
      const seriesRepo = manager.getRepository(Series);
      const seriesMetaRepo = manager.getRepository(SeriesMetadata);
      const librarySeriesRepo = manager.getRepository(LibrarySeries);
      const volumeRepo = manager.getRepository(Volume);
      const chapterRepo = manager.getRepository(Chapter);
      const fileRepo = manager.getRepository(MangaFile);
      const smpRepo = manager.getRepository(SeriesMetadataPeople);
      const cpRepo = manager.getRepository(ChapterPeople);

      const sample = items[0];
      const normName = normalizeSeriesName(sample.parsed.series);
      const normLocalized = normalizeSeriesName(sample.parsed.localizedSeries);

      let series: Series | null = null;
      if (seriesIdFilter) {
        series = await seriesRepo.findOne({
          where: { id: seriesIdFilter, libraryId: library.id },
          relations: { metadata: { genres: true, tags: true } },
        });
      } else {
        series = await seriesRepo.findOne({
          where: [
            { libraryId: library.id, format: sample.parsed.format, normalizedName: normName },
            { libraryId: library.id, format: sample.parsed.format, normalizedOriginalName: normName },
            ...(normLocalized
              ? [{ libraryId: library.id, format: sample.parsed.format, normalizedLocalizedName: normLocalized }]
              : []),
          ],
          relations: { metadata: { genres: true, tags: true } },
        });
      }

      const isNew = !series;
      const initialFolder = normalizePath(path.dirname(sample.disk.filePath));
      let seriesDirty = false;

      if (!series) {
        if (seriesIdFilter) return null;
        const sortName = library.removePrefixForSortName
          ? sample.parsed.seriesSort.replace(/^(?:the|a|an)\s+/i, '').trim()
          : sample.parsed.seriesSort;
        series = await seriesRepo.save(
          seriesRepo.create({
            libraryId: library.id,
            name: sample.parsed.series,
            normalizedName: normName,
            localizedName: sample.parsed.localizedSeries,
            normalizedLocalizedName: normLocalized,
            sortName: sortName || sample.parsed.series,
            originalName: sample.parsed.series,
            normalizedOriginalName: normName,
            format: sample.parsed.format,
            folderPath: initialFolder,
            lowestFolderPath: initialFolder,
            created: nowIso,
            createdUtc: nowIso,
            lastModified: nowIso,
            lastModifiedUtc: nowIso,
            lastFolderScanned: nowIso,
            lastFolderScannedUtc: nowIso,
            lastChapterAdded: nowIso,
            lastChapterAddedUtc: nowIso,
          }),
        );
        const meta = await seriesMetaRepo.save(
          seriesMetaRepo.create({
            seriesId: series.id,
            language: library.defaultLanguage || '',
            publicationStatus: PublicationStatus.OnGoing,
            ageRating: AgeRating.Unknown,
            genres: [],
            tags: [],
          }),
        );
        series.metadata = meta;
      } else {
        if (!series.localizedNameLocked && sample.parsed.localizedSeries && series.localizedName !== sample.parsed.localizedSeries) {
          series.localizedName = sample.parsed.localizedSeries;
          series.normalizedLocalizedName = normLocalized;
          seriesDirty = true;
        }
        series.lastFolderScanned = nowIso;
        series.lastFolderScannedUtc = nowIso;
        series.lastModified = nowIso;
        series.lastModifiedUtc = nowIso;
        seriesDirty = true;
      }

      await librarySeriesRepo
        .createQueryBuilder()
        .insert()
        .into(LibrarySeries)
        .values({ libraryId: library.id, seriesId: series.id, addedByUserId: null, addedUtc: nowIso })
        .orIgnore()
        .execute();

      // Preload existing volumes & chapters for this series
      const existingVolumes = await volumeRepo.find({ where: { seriesId: series.id } });
      const volumesByName = new Map<string, Volume>(existingVolumes.map((v) => [v.name, v]));

      const chaptersByVolAndRange = new Map<string, Chapter>();
      if (existingVolumes.length > 0) {
        const existingChapters = await chapterRepo.find({
          where: { volumeId: In(existingVolumes.map((v) => v.id)) },
        });
        for (const ch of existingChapters) {
          chaptersByVolAndRange.set(`${ch.volumeId}::${ch.range}`, ch);
        }
      }

      let meta = series.metadata;
      if (!meta) {
        meta = await seriesMetaRepo.findOne({
          where: { seriesId: series.id },
          relations: { genres: true, tags: true },
        }) ?? await seriesMetaRepo.save(
          seriesMetaRepo.create({
            seriesId: series.id,
            language: library.defaultLanguage || '',
            publicationStatus: PublicationStatus.OnGoing,
            ageRating: AgeRating.Unknown,
            genres: [],
            tags: [],
          }),
        );
      }

      let metaChanged = false;
      const existingGenreIds = new Set<number>((meta.genres ?? []).map((g) => g.id));
      const existingTagIds = new Set<number>((meta.tags ?? []).map((t) => t.id));
      const smpRows: Array<{ seriesMetadataId: number; personId: number; role: PersonRole; orderWeight: number }> = [];
      const cpRows: Array<{ chapterId: number; personId: number; role: PersonRole; orderWeight: number }> = [];
      const smpDedup = new Set<string>();
      const cpDedup = new Set<string>();
      const movedFromSeriesIds = new Set<number>();
      const coversByChapterId = new Map<number, { meta: PrecomputedCoverMeta; mtimeIso: string }>();

      const pushPerson = (
        chapterId: number | null,
        personName: string,
        role: PersonRole,
        orderWeight: number,
      ) => {
        const person = personMap.get(normalizeSeriesName(personName));
        if (!person) return;
        const sk = `${meta.id}:${person.id}:${role}`;
        if (!smpDedup.has(sk)) {
          smpDedup.add(sk);
          smpRows.push({ seriesMetadataId: meta.id, personId: person.id, role, orderWeight });
        }
        if (chapterId !== null) {
          const ck = `${chapterId}:${person.id}:${role}`;
          if (!cpDedup.has(ck)) {
            cpDedup.add(ck);
            cpRows.push({ chapterId, personId: person.id, role, orderWeight });
          }
        }
      };

      for (const item of items) {
        const normVol = item.parsed.volumes;
        let volume = volumesByName.get(normVol);
        if (!volume) {
          volume = await volumeRepo.save(
            volumeRepo.create({
              seriesId: series.id,
              name: normVol,
              lookupName: normVol,
              minNumber: item.parsed.volumeMinNumber,
              maxNumber: item.parsed.volumeMaxNumber,
              created: nowIso,
              createdUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            }),
          );
          volumesByName.set(normVol, volume);
        }

        const chRange = item.parsed.isSpecial ? item.parsed.title : item.parsed.chapters;
        const chKey = `${volume.id}::${chRange}`;
        let chapter = chaptersByVolAndRange.get(chKey);
        if (!chapter) {
          chapter = await chapterRepo.save(
            chapterRepo.create({
              volumeId: volume.id,
              range: chRange,
              minNumber: item.parsed.minNumber,
              maxNumber: item.parsed.maxNumber,
              sortOrder: item.parsed.minNumber,
              isSpecial: item.parsed.isSpecial,
              title: item.parsed.isSpecial ? item.parsed.title : chRange,
              titleName: item.parsed.comicInfo?.title ?? item.epubMeta?.title ?? item.pdfMeta?.title ?? '',
              summary: item.parsed.comicInfo?.summary ?? item.epubMeta?.summary ?? item.pdfMeta?.subject ?? null,
              language: item.parsed.comicInfo?.languageISO ?? item.epubMeta?.language ?? library.defaultLanguage ?? null,
              ageRating: KavitaParser.isImage(item.disk.filePath)
                ? AgeRating.Unknown
                : ArchiveService.parseAgeRating(item.parsed.comicInfo?.ageRating),
              seriesGroup: item.parsed.comicInfo?.seriesGroup ?? '',
              storyArc: item.parsed.comicInfo?.storyArc ?? '',
              storyArcNumber: item.parsed.comicInfo?.storyArcNumber ?? '',
              alternateSeries: item.parsed.comicInfo?.alternateSeries ?? '',
              alternateNumber: item.parsed.comicInfo?.alternateNumber ?? '',
              alternateCount: item.parsed.comicInfo?.alternateCount ?? 0,
              totalCount: item.parsed.comicInfo?.count ?? 0,
              isbn: item.epubMeta?.isbn ?? item.parsed.comicInfo?.gtin ?? '',
              webLinks: item.parsed.comicInfo?.web ?? '',
              releaseDate: this.extractReleaseDate(item.parsed.comicInfo ?? undefined, item.epubMeta?.releaseDate),
              created: nowIso,
              createdUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            }),
          );
          chaptersByVolAndRange.set(chKey, chapter);
          series.lastChapterAdded = nowIso;
          series.lastChapterAddedUtc = nowIso;
          seriesDirty = true;
        } else if (item.parsed.comicInfo) {
          const ci = item.parsed.comicInfo;
          let chDirty = false;
          if (!chapter.titleNameLocked && ci.title && chapter.titleName !== ci.title) {
            chapter.titleName = ci.title;
            chDirty = true;
          }
          if (!chapter.summaryLocked && ci.summary && chapter.summary !== ci.summary) {
            chapter.summary = ci.summary;
            chDirty = true;
          }
          if (!chapter.languageLocked && ci.languageISO && chapter.language !== ci.languageISO) {
            chapter.language = ci.languageISO;
            chDirty = true;
          }
          if (!chapter.ageRatingLocked && ci.ageRating) {
            const parsedAge = ArchiveService.parseAgeRating(ci.ageRating);
            if (chapter.ageRating !== parsedAge) {
              chapter.ageRating = parsedAge;
              chDirty = true;
            }
          }
          if (!chapter.releaseDateLocked) {
            const rd = this.extractReleaseDate(ci, undefined);
            if (!rd.startsWith('0001-') && chapter.releaseDate !== rd) {
              chapter.releaseDate = rd;
              chDirty = true;
            }
          }
          if (ci.count && chapter.totalCount !== ci.count) {
            chapter.totalCount = ci.count;
            chDirty = true;
          }
          if (ci.seriesGroup && chapter.seriesGroup !== ci.seriesGroup) {
            chapter.seriesGroup = ci.seriesGroup;
            chDirty = true;
          }
          if (ci.web && chapter.webLinks !== ci.web) {
            chapter.webLinks = ci.web;
            chDirty = true;
          }
          if (chDirty) {
            chapter.lastModified = nowIso;
            chapter.lastModifiedUtc = nowIso;
            await chapterRepo.save(chapter);
          }
        }

        // Strict library-scoped MangaFile upsert (never hijack another library's row on overlapping roots!)
        const normFilePath = normalizePath(item.disk.filePath);
        const pathKey = normalizePathForCompare(normFilePath);
        const existingMf = existingByPath.get(pathKey);
        if (!existingMf) {
          const created = fileRepo.create({
            chapterId: chapter.id,
            fileName: path.basename(item.disk.filePath, path.extname(item.disk.filePath)),
            filePath: normFilePath,
            extension: path.extname(item.disk.filePath).toLowerCase(),
            format: item.parsed.format,
            pages: item.pageCount,
            bytes: item.disk.size,
            fileLastWriteTimeUtc: item.disk.mtimeIso,
            lastFileAnalysis: nowIso,
            lastFileAnalysisUtc: nowIso,
            created: nowIso,
            createdUtc: nowIso,
            lastModified: nowIso,
            lastModifiedUtc: nowIso,
          });
          const savedMf = await fileRepo.save(created);
          existingByPath.set(pathKey, {
            id: savedMf.id,
            filePath: savedMf.filePath,
            bytes: savedMf.bytes,
            fileLastWriteTimeUtc: savedMf.fileLastWriteTimeUtc,
            pages: savedMf.pages,
            chapterId: savedMf.chapterId,
            volumeId: volume.id,
            seriesId: series.id,
            chCoverImageFileId: chapter.coverImageFileId,
            chCoverImageLocked: chapter.coverImageLocked,
            chCoverFileWriteTimeUtc: chapter.coverFileWriteTimeUtc,
          });
        } else {
          if (existingMf.seriesId !== series.id) {
            movedFromSeriesIds.add(existingMf.seriesId);
          }
          await fileRepo.update(
            { id: existingMf.id },
            {
              chapterId: chapter.id,
              pages: item.pageCount,
              bytes: item.disk.size,
              fileLastWriteTimeUtc: item.disk.mtimeIso,
              lastFileAnalysis: nowIso,
              lastFileAnalysisUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            },
          );
          existingMf.chapterId = chapter.id;
          existingMf.volumeId = volume.id;
          existingMf.seriesId = series.id;
          existingMf.bytes = item.disk.size;
          existingMf.pages = item.pageCount;
          existingMf.fileLastWriteTimeUtc = item.disk.mtimeIso;
        }

        if (item.precomputedCover && !coversByChapterId.has(chapter.id)) {
          coversByChapterId.set(chapter.id, {
            meta: item.precomputedCover,
            mtimeIso: item.disk.mtimeIso,
          });
        }

        // Accumulate series metadata + people without N+1 queries
        const ci = item.parsed.comicInfo;
        if (ci) {
          if (!meta.summaryLocked && ci.summary && !meta.summary) {
            meta.summary = ci.summary;
            metaChanged = true;
          }
          if (!meta.languageLocked && ci.languageISO && !meta.language) {
            meta.language = ci.languageISO;
            metaChanged = true;
          }
          if (!meta.releaseYearLocked && ci.year && ci.year > 1900 && meta.releaseYear === 0) {
            meta.releaseYear = ci.year;
            metaChanged = true;
          }
          if (!meta.ageRatingLocked && ci.ageRating) {
            const parsedAge = ArchiveService.parseAgeRating(ci.ageRating);
            if (parsedAge > meta.ageRating) {
              meta.ageRating = parsedAge;
              metaChanged = true;
            }
          }
          if (!meta.genresLocked && ci.genre) {
            for (const raw of SPLIT_LIST(ci.genre)) {
              const g = genreMap.get(normalizeSeriesName(raw));
              if (g && !existingGenreIds.has(g.id)) {
                existingGenreIds.add(g.id);
                (meta.genres = meta.genres ?? []).push(g);
                metaChanged = true;
              }
            }
          }
          if (!meta.tagsLocked && ci.tags) {
            for (const raw of SPLIT_LIST(ci.tags)) {
              const t = tagMap.get(normalizeSeriesName(raw));
              if (t && !existingTagIds.has(t.id)) {
                existingTagIds.add(t.id);
                (meta.tags = meta.tags ?? []).push(t);
                metaChanged = true;
              }
            }
          }
          const rolePairs: Array<[PersonRole, string | undefined]> = [
            [PersonRole.Writer, ci.writer],
            [PersonRole.Penciller, ci.penciller],
            [PersonRole.Inker, ci.inker],
            [PersonRole.Colorist, ci.colorist],
            [PersonRole.Letterer, ci.letterer],
            [PersonRole.CoverArtist, ci.coverArtist],
            [PersonRole.Editor, ci.editor],
            [PersonRole.Translator, ci.translator],
            [PersonRole.Publisher, ci.publisher],
            [PersonRole.Imprint, ci.imprint],
            [PersonRole.Character, ci.characters],
            [PersonRole.Team, ci.teams],
            [PersonRole.Location, ci.locations],
          ];
          for (const [role, raw] of rolePairs) {
            const names = SPLIT_LIST(raw);
            for (let i = 0; i < names.length; i++) {
              pushPerson(chapter.id, names[i], role, i);
            }
          }
        }

        if (item.epubMeta) {
          const epub = item.epubMeta;
          if (!meta.summaryLocked && epub.summary && !meta.summary) {
            meta.summary = epub.summary;
            metaChanged = true;
          }
          if (!meta.languageLocked && epub.language && !meta.language) {
            meta.language = epub.language;
            metaChanged = true;
          }
          if (!meta.genresLocked && epub.genres.length > 0) {
            for (const raw of epub.genres) {
              const g = genreMap.get(normalizeSeriesName(raw));
              if (g && !existingGenreIds.has(g.id)) {
                existingGenreIds.add(g.id);
                (meta.genres = meta.genres ?? []).push(g);
                metaChanged = true;
              }
            }
          }
          for (let i = 0; i < epub.authors.length; i++) {
            pushPerson(null, epub.authors[i], PersonRole.Writer, i);
          }
          if (epub.publisher) {
            pushPerson(null, epub.publisher, PersonRole.Publisher, 0);
          }
        }
      }

      if (seriesDirty) {
        await seriesRepo.save(series);
      }
      if (metaChanged) {
        await seriesMetaRepo.save(meta);
      }
      for (const batch of chunkArray(smpRows, SQLITE_INSERT_BATCH_SIZE)) {
        await smpRepo
          .createQueryBuilder()
          .insert()
          .into(SeriesMetadataPeople)
          .values(batch)
          .orIgnore()
          .execute();
      }
      for (const batch of chunkArray(cpRows, SQLITE_INSERT_BATCH_SIZE)) {
        await cpRepo
          .createQueryBuilder()
          .insert()
          .into(ChapterPeople)
          .values(batch)
          .orIgnore()
          .execute();
      }

      return {
        isNew,
        seriesId: series.id,
        seriesName: series.name,
        movedFromSeriesIds,
        coversByChapterId,
      };
    });
  }

  private async cleanupEmptyContainersInTx(manager: EntityManager, seriesIds: number[]): Promise<number[]> {
    if (seriesIds.length === 0) return [];
    const seriesRepo = manager.getRepository(Series);
    const volumeRepo = manager.getRepository(Volume);
    const chapterRepo = manager.getRepository(Chapter);
    const removedSeriesIds: number[] = [];

    const targets = await seriesRepo.find({
      where: { id: In(seriesIds) },
      relations: { volumes: { chapters: { files: true } } },
    });

    for (const s of targets) {
      let remainingFiles = 0;
      const emptyChapterIds: number[] = [];
      const emptyVolumeIds: number[] = [];

      for (const v of s.volumes ?? []) {
        let volFiles = 0;
        for (const c of v.chapters ?? []) {
          const cf = (c.files ?? []).length;
          if (cf === 0) emptyChapterIds.push(c.id);
          else volFiles += cf;
        }
        if (volFiles === 0) emptyVolumeIds.push(v.id);
        else remainingFiles += volFiles;
      }

      for (const batch of chunkArray(emptyChapterIds, SQLITE_DELETE_BATCH_SIZE)) {
        await chapterRepo.delete({ id: In(batch) });
      }
      for (const batch of chunkArray(emptyVolumeIds, SQLITE_DELETE_BATCH_SIZE)) {
        await volumeRepo.delete({ id: In(batch) });
      }
      if (remainingFiles === 0) {
        await seriesRepo.delete({ id: s.id });
        removedSeriesIds.push(s.id);
      }
    }
    return removedSeriesIds;
  }

  private async updateSeriesFolderPaths(seriesId: number, libraryRoots: string[]): Promise<void> {
    const series = await this.seriesRepo.findOne({
      where: { id: seriesId },
      select: { id: true, folderPath: true, lowestFolderPath: true },
    });
    if (!series) return;

    const fileRows: Array<{ filePath: string }> = await this.fileRepo
      .createQueryBuilder('mf')
      .innerJoin('mf.chapter', 'ch')
      .innerJoin('ch.volume', 'v')
      .select('mf.filePath', 'filePath')
      .where('v.seriesId = :seriesId', { seriesId })
      .getRawMany();

    if (fileRows.length === 0) return;

    const layout = computeSeriesFolderLayout(
      libraryRoots,
      fileRows.map((r) => r.filePath),
    );
    if (
      layout.folderPath !== series.folderPath ||
      layout.lowestFolderPath !== series.lowestFolderPath
    ) {
      await this.seriesRepo.update(
        { id: seriesId },
        {
          folderPath: layout.folderPath,
          lowestFolderPath: layout.lowestFolderPath,
          lastModifiedUtc: new Date().toISOString(),
        },
      );
    }
  }

  async recalculateSeriesTotalsAndCovers(
    seriesId: number,
    encodeFormat: EncodeFormat = EncodeFormat.PNG,
    coverSize: CoverImageSize = CoverImageSize.Default,
    forceCover = false,
    precomputedCoversByChapterId?: Map<number, { meta: PrecomputedCoverMeta; mtimeIso: string }>,
  ): Promise<void> {
    const series = await this.seriesRepo.findOne({
      where: { id: seriesId },
      relations: { volumes: { chapters: { files: true } } },
    });
    if (!series) return;

    let seriesPages = 0;
    let seriesWords = 0;
    let firstSeriesCoverId: number | null = null;
    let firstSeriesCoverChanged = false;

    const volumes = [...(series.volumes ?? [])].sort((a, b) => a.minNumber - b.minNumber);
    for (let vIdx = 0; vIdx < volumes.length; vIdx++) {
      const vol = volumes[vIdx];
      let volPages = 0;
      let volWords = 0;
      let firstVolCoverId: number | null = null;
      let firstVolCoverChanged = false;

      const chapters = [...(vol.chapters ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.minNumber - b.minNumber);
      for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
        const ch = chapters[cIdx];
        const files = [...(ch.files ?? [])].sort((a, b) => naturalCompare(a.filePath, b.filePath));
        const nextChPages = files.reduce((sum, f) => sum + (f.pages || 0), 0);
        let chDirty = ch.pages !== nextChPages;
        ch.pages = nextChPages;
        volPages += nextChPages;
        volWords += ch.wordCount || 0;

        if (!ch.coverImageLocked && files.length > 0) {
          const leadFile = files[0];
          const sourceChanged =
            !ch.coverImageFileId || ch.coverFileWriteTimeUtc !== leadFile.fileLastWriteTimeUtc;
          if (forceCover || sourceChanged) {
            const pre = !forceCover ? precomputedCoversByChapterId?.get(ch.id) : undefined;
            let coverId: number | null = null;
            if (pre && pre.mtimeIso === leadFile.fileLastWriteTimeUtc) {
              coverId = await this.upsertImageFile(pre.meta, ImageKind.Chapter, String(ch.id));
            } else {
              coverId = await this.generateCoverFromFile(
                leadFile.filePath,
                `v${vol.id}_c${ch.id}`,
                ImageKind.Chapter,
                String(ch.id),
                encodeFormat,
                coverSize,
              );
            }
            if (coverId) {
              ch.coverImageFileId = coverId;
              ch.coverFileWriteTimeUtc = leadFile.fileLastWriteTimeUtc;
              chDirty = true;
              if (cIdx === 0) firstVolCoverChanged = true;
              if (vIdx === 0 && cIdx === 0) firstSeriesCoverChanged = true;
            }
          }
        }

        if (chDirty) {
          await this.chapterRepo.update(
            { id: ch.id },
            {
              pages: ch.pages,
              coverImageFileId: ch.coverImageFileId,
              coverFileWriteTimeUtc: ch.coverFileWriteTimeUtc,
              lastModifiedUtc: new Date().toISOString(),
            },
          );
        }
        if (!firstVolCoverId && ch.coverImageFileId) firstVolCoverId = ch.coverImageFileId;
      }

      let volDirty = vol.pages !== volPages || vol.wordCount !== volWords;
      vol.pages = volPages;
      vol.wordCount = volWords;
      if (
        !vol.coverImageLocked &&
        firstVolCoverId &&
        (!vol.coverImageFileId || forceCover || firstVolCoverChanged)
      ) {
        vol.coverImageFileId = firstVolCoverId;
        volDirty = true;
      }
      if (volDirty) {
        await this.volumeRepo.update(
          { id: vol.id },
          {
            pages: vol.pages,
            wordCount: vol.wordCount,
            coverImageFileId: vol.coverImageFileId,
            lastModifiedUtc: new Date().toISOString(),
          },
        );
      }

      seriesPages += volPages;
      seriesWords += volWords;
      if (!firstSeriesCoverId && vol.coverImageFileId) firstSeriesCoverId = vol.coverImageFileId;
    }

    let seriesDirty = series.pages !== seriesPages || series.wordCount !== seriesWords;
    series.pages = seriesPages;
    series.wordCount = seriesWords;
    if (
      !series.coverImageLocked &&
      firstSeriesCoverId &&
      (!series.coverImageFileId || forceCover || firstSeriesCoverChanged)
    ) {
      series.coverImageFileId = firstSeriesCoverId;
      seriesDirty = true;
    }
    if (seriesDirty) {
      await this.seriesRepo.update(
        { id: series.id },
        {
          pages: series.pages,
          wordCount: series.wordCount,
          coverImageFileId: series.coverImageFileId,
          lastModifiedUtc: new Date().toISOString(),
        },
      );
    }
  }

  async refreshCoversForLibrary(libraryId: number, force = false): Promise<void> {
    const encodeFormat = await this.getEncodeFormat();
    const coverSize = await this.getCoverImageSize();
    const allSeries = await this.seriesRepo.find({ where: { libraryId }, select: { id: true } });
    for (const s of allSeries) {
      await this.recalculateSeriesTotalsAndCovers(s.id, encodeFormat, coverSize, force);
    }
  }

  private async upsertImageFile(
    meta: PrecomputedCoverMeta,
    kind: ImageKind,
    key: string,
  ): Promise<number> {
    let img = await this.imageFileRepo.findOne({ where: { fileName: meta.fileName, kind } });
    if (!img) {
      img = this.imageFileRepo.create({
        fileName: meta.fileName,
        kind,
        key,
        origin: ImageOrigin.Scan,
        primaryColor: meta.primaryColor,
        secondaryColor: meta.secondaryColor,
      });
    } else {
      img.key = key;
      img.primaryColor = meta.primaryColor;
      img.secondaryColor = meta.secondaryColor;
      img.lastModifiedUtc = new Date().toISOString();
    }
    const saved = await this.imageFileRepo.save(img);
    return saved.id;
  }

  private async generateCoverFromFile(
    filePath: string,
    fileBase: string,
    kind: ImageKind,
    key: string,
    encodeFormat: EncodeFormat,
    coverSize: CoverImageSize,
  ): Promise<number | null> {
    try {
      const raw = await this.archive.extractCoverBuffer(filePath);
      if (!raw) return null;
      const meta = await this.imageService.writeCoverThumbnail(raw, fileBase, encodeFormat, coverSize);
      return await this.upsertImageFile(meta, kind, key);
    } catch (err) {
      this.logger.warn(`Cover generation skipped for ${path.basename(filePath)}: ${(err as Error).message}`);
      return null;
    }
  }

  private async walkDirectory(
    dirPath: string,
    libraryRoot: string,
    library: Library,
    allowedGroups: Set<FileTypeGroup>,
    excludePatterns: string[],
    out: DiskFileEntry[],
    unreadableFolders: string[],
    statErrorPaths: Set<string>,
    isScoped: boolean,
  ): Promise<'ok' | 'unreadable' | 'missing_scoped'> {
    if (isLibraryTrashPath(dirPath)) return 'ok';
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (isScoped && code === 'ENOENT') {
        // Scoped subfolder was removed while library root itself is still accessible
        return 'missing_scoped';
      }
      this.logger.warn(`Unreadable folder skipped (preserved in catalog): ${dirPath} (${(err as Error).message})`);
      unreadableFolders.push(normalizePath(dirPath));
      return 'unreadable';
    }

    const normRoot = normalizePath(libraryRoot);
    for (const entry of entries) {
      if (entry.name.startsWith('._') || entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const full = path.join(dirPath, entry.name);
      const norm = normalizePath(full);
      if (excludePatterns.some((pat) => this.matchesExclude(norm, pat))) continue;

      if (entry.isDirectory()) {
        await this.walkDirectory(
          full,
          libraryRoot,
          library,
          allowedGroups,
          excludePatterns,
          out,
          unreadableFolders,
          statErrorPaths,
          false,
        );
      } else if (entry.isFile()) {
        const fmt = this.archive.detectFormat(full);
        if (fmt === MangaFormat.Unknown) continue;
        if (library.type === LibraryType.Image && fmt !== MangaFormat.Image) continue;
        if (library.type !== LibraryType.Image && fmt === MangaFormat.Image && KavitaParser.isCoverImage(entry.name)) {
          continue;
        }
        if (allowedGroups.size > 0 && !this.isFormatAllowedByGroups(fmt, allowedGroups)) continue;
        try {
          const stat = await fsp.stat(full);
          out.push({
            filePath: norm,
            libraryRoot: normRoot,
            size: stat.size,
            mtimeIso: stat.mtime.toISOString(),
          });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT') {
            this.logger.warn(`Transient stat failure preserved in catalog: ${full} (${code ?? (err as Error).message})`);
            statErrorPaths.add(normalizePathForCompare(norm));
          }
        }
      }
    }
    return 'ok';
  }

  private matchesExclude(filePath: string, pattern: string): boolean {
    const clean = pattern.replace(/^\*+/, '').replace(/\*+$/, '').toLowerCase();
    return Boolean(clean && filePath.toLowerCase().includes(clean));
  }

  private isFormatAllowedByGroups(fmt: MangaFormat, groups: Set<FileTypeGroup>): boolean {
    if (fmt === MangaFormat.Archive) return groups.has(FileTypeGroup.Archive);
    if (fmt === MangaFormat.Epub) return groups.has(FileTypeGroup.Epub);
    if (fmt === MangaFormat.Pdf) return groups.has(FileTypeGroup.Pdf);
    if (fmt === MangaFormat.Image) return groups.has(FileTypeGroup.Images);
    return false;
  }

  private extractReleaseDate(ci?: ComicInfo, fallback?: string): string {
    if (ci?.year && ci.year > 1900 && ci.year < 2200) {
      const m = String(Math.max(1, Math.min(12, ci.month ?? 1))).padStart(2, '0');
      const d = String(Math.max(1, Math.min(28, ci.day ?? 1))).padStart(2, '0');
      return `${ci.year}-${m}-${d}T00:00:00.000Z`;
    }
    if (fallback && !Number.isNaN(Date.parse(fallback))) {
      return new Date(fallback).toISOString();
    }
    return '0001-01-01T00:00:00.000Z';
  }

  private async recordMediaError(libraryId: number, filePath: string, comment: string): Promise<void> {
    await this.mediaErrorRepo.save(
      this.mediaErrorRepo.create({
        extension: path.extname(filePath).toLowerCase(),
        filePath: normalizePath(filePath),
        comment,
        details: comment,
        libraryId,
      }),
    );
  }

  private async getEncodeFormat(): Promise<EncodeFormat> {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EncodeMediaAs } });
    const v = s?.value?.toUpperCase();
    if (v === 'WEBP') return EncodeFormat.WEBP;
    if (v === 'AVIF') return EncodeFormat.AVIF;
    if (v === 'JPEG' || v === 'JPG') return EncodeFormat.JPEG;
    return EncodeFormat.PNG;
  }

  private async getCoverImageSize(): Promise<CoverImageSize> {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.CoverImageSize } });
    const v = s?.value?.toLowerCase();
    if (v === 'medium') return CoverImageSize.Medium;
    if (v === 'large') return CoverImageSize.Large;
    if (v === 'xlarge') return CoverImageSize.XLarge;
    return CoverImageSize.Default;
  }
}
