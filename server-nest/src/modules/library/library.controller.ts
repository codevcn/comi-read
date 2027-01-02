import * as fs from 'fs/promises';
import * as path from 'path';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, IsNull, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { MAX_PERSONAL_LIBRARIES_PER_USER, MessageFactory, PolicyConstants } from '../../common/constants';
import {
  AgeRating,
  FileTypeGroup,
  FolderWatchMode,
  LibraryType,
  MetadataProvider,
} from '../../common/enums';
import {
  areFoldersOverlapping,
  findBestMatchingRoot,
  normalizePath,
  normalizePathForCompare,
  resolveContainedPath,
} from '../../common/path-safety';
import {
  AppUser,
  FolderPath,
  Library,
  LibraryExcludePattern,
  LibraryFileTypeGroup,
  LibrarySeries,
  Series,
  SeriesMetricTotals,
} from '../../infrastructure/database/entities';
import { SignalRService } from '../../infrastructure/realtime/signalr.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AccessControlService, AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';
import { setPaginationHeader } from '../catalog/catalog.controllers';
import { FolderWatchService } from '../scanner/folder-watch.service';
import { ScannerService } from '../scanner/scanner.service';

function hashSeedToUint32(raw: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function seededRankScore(seriesId: number, seedHash: number): number {
  let x = (seriesId ^ seedHash ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function slugifyLibraryName(raw: string): string {
  const slug = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || `lib-${Date.now()}`;
}

@ApiTags('Library')
@Controller('api/Library')
export class LibraryController {
  private readonly logger = new Logger(LibraryController.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(FolderPath) private readonly folderRepo: Repository<FolderPath>,
    @InjectRepository(LibraryFileTypeGroup) private readonly ftRepo: Repository<LibraryFileTypeGroup>,
    @InjectRepository(LibraryExcludePattern) private readonly epRepo: Repository<LibraryExcludePattern>,
    @InjectRepository(LibrarySeries) private readonly librarySeriesRepo: Repository<LibrarySeries>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(SeriesMetricTotals) private readonly metricTotalsRepo: Repository<SeriesMetricTotals>,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    private readonly accessControl: AccessControlService,
    private readonly storage: StorageService,
    private readonly scanner: ScannerService,
    private readonly watcher: FolderWatchService,
    private readonly signalR: SignalRService,
  ) {}

  private getUserLibrariesBase(userId: number): string {
    return resolveContainedPath(this.config.librariesRoot, path.join('users', String(userId)));
  }

  private toDto(lib: Library) {
    return {
      id: lib.id,
      name: lib.name,
      ownerUserId: lib.ownerUserId ?? null,
      isShared: Boolean(lib.isShared),
      lastScanned: lib.lastScanned,
      type: lib.type,
      coverImage: lib.coverImageFileId ? `library-${lib.id}` : null,
      folderWatching: lib.folderWatchMode !== FolderWatchMode.Off,
      folderWatchMode: lib.folderWatchMode,
      includeInDashboard: lib.includeInDashboard,
      includeInRecommended: lib.includeInRecommended,
      includeInSearch: lib.includeInSearch,
      manageCollections: lib.manageCollections,
      manageReadingLists: lib.manageReadingLists,
      allowScrobbling: lib.allowScrobbling,
      allowMetadataMatching: lib.allowMetadataMatching,
      enableMetadata: lib.enableMetadata,
      removePrefixForSortName: lib.removePrefixForSortName,
      inheritWebLinksFromFirstChapter: lib.inheritWebLinksFromFirstChapter,
      defaultLanguage: lib.defaultLanguage,
      metadataProvider: lib.metadataProvider,
      folders: (lib.folders ?? []).map((f) => f.path),
      libraryFileTypes: (lib.libraryFileTypes ?? []).map((ft) => ft.fileTypeGroup),
      excludePatterns: (lib.libraryExcludePatterns ?? []).map((ep) => ep.pattern),
      scanInfo: lib.scanInfo,
      folderWatchState: lib.folderWatchState,
    };
  }

  @Get()
  async getLibrary(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!Number.isInteger(id) || !(await this.accessControl.hasAccessToLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new NotFoundException('Library not found');
    }
    const lib = await this.libraryRepo.findOne({
      where: { id },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
    });
    if (!lib) throw new NotFoundException('Library not found');
    return this.toDto(lib);
  }

  @Get('libraries')
  async getLibraries(@Req() req: AuthenticatedRequest) {
    const ids = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    if (ids.length === 0) return [];
    const libs = await this.libraryRepo.find({
      where: { id: In(ids) },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
      order: { name: 'ASC' },
    });
    return libs.map((l) => this.toDto(l));
  }

  @Get('user-libraries')
  async getUserLibraries(@Req() req: AuthenticatedRequest, @Query('userId') userId?: string) {
    const targetId = req.user!.isAdmin && userId ? Number(userId) : req.user!.userId;
    const ids = await this.accessControl.getAccessibleLibraryIds(targetId);
    if (ids.length === 0) return [];
    const libs = await this.libraryRepo.find({
      where: { id: In(ids) },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
      order: { name: 'ASC' },
    });
    return libs.map((l) => this.toDto(l));
  }

  @Get('metadata-enabled-libraries')
  getMetadataEnabled() {
    return [
      LibraryType.Manga,
      LibraryType.Comic,
      LibraryType.Book,
      LibraryType.LightNovel,
      LibraryType.ComicVine,
    ];
  }

  @Get('scrobble-enabled-libraries')
  getScrobbleEnabled() {
    return [
      LibraryType.Manga,
      LibraryType.Comic,
      LibraryType.Book,
      LibraryType.LightNovel,
      LibraryType.ComicVine,
    ];
  }

  @Get('metadata-providers')
  getMetadataProviders(@Query('libraryType') libraryTypeRaw?: string) {
    const libType = libraryTypeRaw !== undefined && libraryTypeRaw !== '' ? Number(libraryTypeRaw) : NaN;
    if (libType === LibraryType.Image) return [];
    if (libType === LibraryType.Book) return [MetadataProvider.Hardcover];
    if (libType === LibraryType.Comic || libType === LibraryType.ComicVine) {
      return [MetadataProvider.ComicBookRoundup, MetadataProvider.Hardcover];
    }
    if (libType === LibraryType.Manga || libType === LibraryType.LightNovel) {
      return [MetadataProvider.Mangabaka, MetadataProvider.Hardcover];
    }
    return [MetadataProvider.Mangabaka, MetadataProvider.Hardcover, MetadataProvider.ComicBookRoundup];
  }

  @Get('empty-state')
  async getEmptyState(@Req() req: AuthenticatedRequest) {
    const ids = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    if (ids.length === 0) return { hasLibraries: false, hasSeries: false };
    const seriesIds = await this.accessControl.getSeriesIdsInLibraries(ids);
    return { hasLibraries: true, hasSeries: seriesIds.length > 0 };
  }

  @Get('list')
  @RequireRoles(PolicyConstants.LibraryRole)
  async listDirectories(@Req() req: AuthenticatedRequest, @Query('path') folderPath?: string) {
    try {
      if (!req.user!.isAdmin) {
        const userRoot = this.getUserLibrariesBase(req.user!.userId);
        await fs.mkdir(userRoot, { recursive: true });
        if (!folderPath || !folderPath.trim()) {
          return [{ name: path.posix.basename(normalizePath(userRoot)), fullPath: normalizePath(userRoot), disabled: false }];
        }
        let target: string;
        try {
          target = resolveContainedPath(userRoot, folderPath);
        } catch {
          return [];
        }
        const dirs = await this.storage.listSubdirectories(target);
        return dirs.map((full) => {
          const norm = normalizePath(full);
          return { name: path.posix.basename(norm) || norm, fullPath: norm, disabled: false };
        });
      }

      const dirs = await this.storage.listSubdirectories(folderPath);
      return dirs.map((full) => {
        const norm = normalizePath(full);
        const name = /^[A-Za-z]:\/$/.test(norm) ? norm : (path.posix.basename(norm) || norm);
        return { name, fullPath: norm, disabled: false };
      });
    } catch {
      return [];
    }
  }

  @Post('check-folders')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async checkFolders(
    @Req() req: AuthenticatedRequest,
    @Body() body: { roots?: string[]; folders?: string[]; excludePatterns?: string[]; libraryType?: LibraryType },
  ) {
    const candidates = Array.isArray(body?.roots) ? body.roots : (Array.isArray(body?.folders) ? body.folders : []);
    const userRoot = req.user!.isAdmin ? null : this.getUserLibrariesBase(req.user!.userId);
    const results = [];
    for (const f of candidates) {
      const norm = normalizePath(String(f ?? ''));
      if (userRoot) {
        try {
          resolveContainedPath(userRoot, norm);
        } catch {
          results.push({
            path: norm,
            exists: false,
            readable: false,
            isEmpty: true,
            hasFilesAtRoot: false,
            fileCounts: [],
            countCapped: false,
            timedOut: false,
            unreadableFolderCount: 0,
          });
          continue;
        }
      }
      const readable = await this.storage.isDirectoryAccessible(norm);
      let exists = readable;
      let isEmpty = false;
      if (readable) {
        try {
          isEmpty = (await fs.readdir(norm)).length === 0;
        } catch {
          isEmpty = false;
        }
      } else {
        try {
          await fs.access(norm);
          exists = true;
        } catch {
          exists = false;
        }
      }
      results.push({
        path: norm,
        exists,
        readable,
        isEmpty,
        hasFilesAtRoot: false,
        fileCounts: [],
        countCapped: false,
        timedOut: false,
        unreadableFolderCount: 0,
      });
    }
    return results;
  }

  @Get('name-exists')
  @RequireRoles(PolicyConstants.LibraryRole)
  async nameExists(@Req() req: AuthenticatedRequest, @Query('name') name: string) {
    const targetName = (name ?? '').trim().toLowerCase();
    if (!targetName) return false;
    const libs = req.user!.isAdmin
      ? await this.libraryRepo.find({ where: { ownerUserId: IsNull() } })
      : await this.libraryRepo.find({ where: { ownerUserId: req.user!.userId } });
    return libs.some((l) => l.name.toLowerCase() === targetName);
  }

  @Get('type')
  async getType(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.hasAccessToLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new NotFoundException('Library not found');
    }
    const lib = await this.libraryRepo.findOne({ where: { id } });
    if (!lib) throw new NotFoundException('Library not found');
    return lib.type;
  }

  @Get('jump-bar')
  async getJumpBar(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.hasAccessToLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      return [];
    }
    const seriesIds = await this.accessControl.getSeriesIdsInLibraries([id]);
    const series = seriesIds.length
      ? await this.seriesRepo.find({ where: { id: In(seriesIds) }, select: { name: true, sortName: true } })
      : [];
    const counts = new Map<string, number>();
    for (const s of series) {
      const first = (s.sortName || s.name || '#').charAt(0).toUpperCase();
      const key = /[A-Z]/.test(first) ? first : '#';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, size]) => ({ key, title: key, size }));
  }

  private async ensureFolderIfInsideLibrariesRoot(folderPath: string): Promise<void> {
    let safePath: string;
    try {
      safePath = resolveContainedPath(this.config.librariesRoot, folderPath);
    } catch {
      return;
    }
    await fs.mkdir(safePath, { recursive: true });
  }

  private toIntEnum(val: unknown, fallback: number): number {
    if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
    if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) return Math.trunc(Number(val));
    if (val && typeof val === 'object' && 'id' in (val as any) && Number.isFinite(Number((val as any).id))) {
      return Math.trunc(Number((val as any).id));
    }
    return fallback;
  }

  @Post('create')
  @RequireRoles(PolicyConstants.LibraryRole)
  async create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new BadRequestException('Library name is required');

    const isAdmin = req.user!.isAdmin;
    const ownerUserId = isAdmin ? null : req.user!.userId;
    if (Boolean(body.isShared) && !isAdmin) {
      throw new ForbiddenException('Only Admin can mark a system library as shared');
    }

    // Duplicate check scoped per owner (system vs personal)
    const scopedLibs = isAdmin
      ? await this.libraryRepo.find({ where: { ownerUserId: IsNull() }, select: { id: true, name: true } })
      : await this.libraryRepo.find({ where: { ownerUserId: req.user!.userId }, select: { id: true, name: true } });
    if (scopedLibs.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      throw new ConflictException(`Library '${name}' already exists`);
    }

    let folders: string[];
    if (isAdmin) {
      folders = Array.isArray(body.folders)
        ? body.folders.map((f: unknown) => normalizePath(String(f ?? ''))).filter(Boolean)
        : [];
      if (folders.length === 0) throw new BadRequestException('At least one folder is required');
    } else {
      if (scopedLibs.length >= MAX_PERSONAL_LIBRARIES_PER_USER) {
        throw new ForbiddenException(`Personal library limit reached (max ${MAX_PERSONAL_LIBRARIES_PER_USER} libraries per account)`);
      }
      // Strictly isolate non-Admin libraries inside <librariesRoot>/users/<userId>/<slug>
      const userBase = this.getUserLibrariesBase(req.user!.userId);
      const slug = slugifyLibraryName(name);
      let candidate = resolveContainedPath(userBase, slug);
      const existingFolder = await this.folderRepo.findOne({ where: { path: normalizePath(candidate) } });
      if (existingFolder) {
        candidate = resolveContainedPath(userBase, `${slug}-${Date.now()}`);
      }
      await fs.mkdir(candidate, { recursive: true });
      folders = [normalizePath(candidate)];
    }

    const defaultWatch = body.folderWatching === false ? FolderWatchMode.Off : FolderWatchMode.Automatic;
    const lib = await this.libraryRepo.save(
      this.libraryRepo.create({
        name,
        ownerUserId,
        isShared: isAdmin ? Boolean(body.isShared ?? false) : false,
        type: this.toIntEnum(body.type, LibraryType.Manga) as LibraryType,
        folderWatchMode: this.toIntEnum(body.folderWatchMode, defaultWatch) as FolderWatchMode,
        includeInDashboard: Boolean(body.includeInDashboard ?? true),
        includeInRecommended: Boolean(body.includeInRecommended ?? true),
        includeInSearch: Boolean(body.includeInSearch ?? true),
        manageCollections: Boolean(body.manageCollections ?? true),
        manageReadingLists: Boolean(body.manageReadingLists ?? true),
        allowScrobbling: Boolean(body.allowScrobbling ?? true),
        allowMetadataMatching: Boolean(body.allowMetadataMatching ?? true),
        enableMetadata: Boolean(body.enableMetadata ?? true),
        removePrefixForSortName: Boolean(body.removePrefixForSortName ?? false),
        inheritWebLinksFromFirstChapter: Boolean(body.inheritWebLinksFromFirstChapter ?? false),
        defaultLanguage: typeof body.defaultLanguage === 'string' ? body.defaultLanguage : '',
        metadataProvider: this.toIntEnum(body.metadataProvider, MetadataProvider.None) as MetadataProvider,
      }),
    );

    for (const p of [...new Set(folders)]) {
      await this.ensureFolderIfInsideLibrariesRoot(p);
      await this.folderRepo.save(this.folderRepo.create({ path: p, libraryId: lib.id }));
    }
    await this.warnIfOverlappingFolders(lib.id, lib.name, [...new Set(folders)]);

    // Grant owner direct AppUserLibrary link for personal libraries
    if (!isAdmin) {
      const owner = await this.userRepo.findOne({ where: { id: req.user!.userId }, relations: { libraries: true } });
      if (owner) {
        owner.libraries = [...(owner.libraries ?? []), lib];
        await this.userRepo.save(owner);
      }
    }

    const rawTypes = Array.isArray(body.libraryFileTypes)
      ? body.libraryFileTypes
      : (Array.isArray(body.fileGroupTypes) ? body.fileGroupTypes : []);
    const fileTypes: FileTypeGroup[] = rawTypes
      .map((ft: unknown) => Number(ft))
      .filter((n: number) => Number.isInteger(n));
    for (const ft of [...new Set(fileTypes)]) {
      await this.ftRepo.save(this.ftRepo.create({ fileTypeGroup: ft, libraryId: lib.id }));
    }
    const excludes: string[] = Array.isArray(body.excludePatterns)
      ? body.excludePatterns.map((p: unknown) => String(p ?? ''))
      : [];
    for (const pat of excludes) {
      if (pat.trim()) await this.epRepo.save(this.epRepo.create({ pattern: pat.trim(), libraryId: lib.id }));
    }

    const full = await this.libraryRepo.findOneOrFail({
      where: { id: lib.id },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
    });
    await this.watcher.reconcileWatchers();
    await this.scanner.enqueueLibraryScan(lib.id, false);
    await this.signalR.sendMessage(
      MessageFactory.LibraryModified,
      { name: MessageFactory.LibraryModified, body: { libraryId: lib.id, action: 'Add' } },
      false,
    );
    return this.toDto(full);
  }

  @Post('update')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const id = Number(body.id);
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('You can only edit libraries you own');
    }
    const lib = await this.libraryRepo.findOne({ where: { id } });
    if (!lib) throw new NotFoundException('Library not found');

    if (typeof body.name === 'string' && body.name.trim() && body.name.trim() !== lib.name) {
      const nextName = body.name.trim();
      const scopedLibs = lib.ownerUserId === null
        ? await this.libraryRepo.find({ where: { ownerUserId: IsNull() }, select: { id: true, name: true } })
        : await this.libraryRepo.find({ where: { ownerUserId: lib.ownerUserId }, select: { id: true, name: true } });
      if (scopedLibs.some((l) => l.id !== lib.id && l.name.toLowerCase() === nextName.toLowerCase())) {
        throw new ConflictException(`Library '${nextName}' already exists`);
      }
      lib.name = nextName;
    }
    if (body.type !== undefined) lib.type = this.toIntEnum(body.type, lib.type) as LibraryType;
    if (body.folderWatchMode !== undefined) lib.folderWatchMode = this.toIntEnum(body.folderWatchMode, lib.folderWatchMode) as FolderWatchMode;
    else if (typeof body.folderWatching === 'boolean') {
      lib.folderWatchMode = body.folderWatching ? FolderWatchMode.Automatic : FolderWatchMode.Off;
    }
    for (const key of [
      'includeInDashboard', 'includeInRecommended', 'includeInSearch', 'manageCollections',
      'manageReadingLists', 'allowScrobbling', 'allowMetadataMatching', 'enableMetadata',
      'removePrefixForSortName', 'inheritWebLinksFromFirstChapter',
    ] as const) {
      if (body[key] !== undefined) (lib as any)[key] = Boolean(body[key]);
    }
    if (body.isShared !== undefined) {
      const nextShared = Boolean(body.isShared);
      if (nextShared && (!req.user!.isAdmin || lib.ownerUserId !== null)) {
        throw new ForbiddenException('Only system libraries managed by an Admin can be shared');
      }
      lib.isShared = req.user!.isAdmin && lib.ownerUserId === null ? nextShared : false;
    }
    if (typeof body.defaultLanguage === 'string') lib.defaultLanguage = body.defaultLanguage;
    if (body.metadataProvider !== undefined) lib.metadataProvider = this.toIntEnum(body.metadataProvider, lib.metadataProvider) as MetadataProvider;
    lib.lastModifiedUtc = new Date().toISOString();
    await this.libraryRepo.save(lib);

    // Only Admins can reassign arbitrary filesystem paths; non-Admin personal libraries stay pinned
    if (req.user!.isAdmin && Array.isArray(body.folders)) {
      await this.folderRepo.delete({ libraryId: lib.id });
      const uniqueFolders = [...new Set(body.folders.map((f: unknown) => normalizePath(String(f ?? ''))).filter(Boolean))] as string[];
      for (const p of uniqueFolders) {
        await this.ensureFolderIfInsideLibrariesRoot(p);
        await this.folderRepo.save(this.folderRepo.create({ path: p, libraryId: lib.id }));
      }
      await this.warnIfOverlappingFolders(lib.id, lib.name, uniqueFolders);
    }
    const rawUpdateTypes = Array.isArray(body.libraryFileTypes)
      ? body.libraryFileTypes
      : (Array.isArray(body.fileGroupTypes) ? body.fileGroupTypes : null);
    if (rawUpdateTypes !== null) {
      await this.ftRepo.delete({ libraryId: lib.id });
      for (const ft of [...new Set(rawUpdateTypes.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n)))]) {
        await this.ftRepo.save(this.ftRepo.create({ fileTypeGroup: ft as FileTypeGroup, libraryId: lib.id }));
      }
    }
    if (Array.isArray(body.excludePatterns)) {
      await this.epRepo.delete({ libraryId: lib.id });
      for (const pat of body.excludePatterns as string[]) {
        if (pat?.trim()) await this.epRepo.save(this.epRepo.create({ pattern: pat.trim(), libraryId: lib.id }));
      }
    }

    await this.watcher.reconcileWatchers();
    await this.signalR.sendMessage(
      MessageFactory.LibraryModified,
      { name: MessageFactory.LibraryModified, body: { libraryId: lib.id, action: 'Edit' } },
      false,
    );
    const full = await this.libraryRepo.findOneOrFail({
      where: { id: lib.id },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
    });
    return this.toDto(full);
  }

  @Post('copy-settings-from')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async copySettingsFrom(@Body() body: { sourceLibraryId: number; targetLibraryIds: number[]; includeType?: boolean }) {
    const src = await this.libraryRepo.findOne({ where: { id: body.sourceLibraryId } });
    if (!src) throw new NotFoundException('Source library not found');
    for (const targetId of body.targetLibraryIds ?? []) {
      const target = await this.libraryRepo.findOne({ where: { id: targetId } });
      if (!target) continue;
      if (body.includeType) target.type = src.type;
      target.folderWatchMode = src.folderWatchMode;
      target.includeInDashboard = src.includeInDashboard;
      target.includeInRecommended = src.includeInRecommended;
      target.includeInSearch = src.includeInSearch;
      target.manageCollections = src.manageCollections;
      target.manageReadingLists = src.manageReadingLists;
      target.enableMetadata = src.enableMetadata;
      target.removePrefixForSortName = src.removePrefixForSortName;
      target.inheritWebLinksFromFirstChapter = src.inheritWebLinksFromFirstChapter;
      target.defaultLanguage = src.defaultLanguage;
      await this.libraryRepo.save(target);
    }
    return { ok: true };
  }

  @Post('grant-access')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async grantAccess(@Body() body: { username: string; selectedLibraries: Array<{ id: number }> }) {
    const user = await this.userRepo.findOne({
      where: { normalizedUserName: (body.username ?? '').trim().toUpperCase() },
      relations: { libraries: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const ids = (body.selectedLibraries ?? []).map((l) => l.id);
    user.libraries = ids.length > 0 ? await this.libraryRepo.find({ where: { id: In(ids) } }) : [];
    await this.userRepo.save(user);
    return { ok: true };
  }

  @Delete('delete')
  @RequireRoles(PolicyConstants.LibraryRole)
  async delete(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('You can only delete libraries you own');
    }
    await this.watcher.stopLibraryWatcher(id);
    await this.libraryRepo.delete({ id });
    await this.signalR.sendMessage(
      MessageFactory.LibraryModified,
      { name: MessageFactory.LibraryModified, body: { libraryId: id, action: 'Delete' } },
      false,
    );
    return { ok: true };
  }

  @Delete('delete-multiple')
  @RequireRoles(PolicyConstants.LibraryRole)
  async deleteMultiple(@Req() req: AuthenticatedRequest, @Query('libraryIds') libraryIds: string | string[]) {
    const arr = (Array.isArray(libraryIds) ? libraryIds : [libraryIds]).map(Number).filter(Number.isInteger);
    for (const id of arr) {
      if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
        throw new ForbiddenException(`You can only delete libraries you own (id=${id})`);
      }
      await this.watcher.stopLibraryWatcher(id);
      await this.libraryRepo.delete({ id });
    }
    return { ok: true };
  }

  @Post('scan')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async scan(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string, @Query('force') force?: string) {
    const id = Number(libraryId);
    if (!Number.isInteger(id)) throw new BadRequestException('Invalid libraryId');
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('You can only scan libraries you own');
    }
    const job = await this.scanner.enqueueLibraryScan(id, force === 'true');
    return { ok: true, jobId: job.id };
  }

  @Post('scan-all')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async scanAll(@Query('force') force?: string) {
    const job = await this.scanner.enqueueAllLibrariesScan(force === 'true');
    return { ok: true, jobId: job.id };
  }

  @Post('scan-multiple')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async scanMultiple(@Req() req: AuthenticatedRequest, @Body() body: { ids: number[]; force?: boolean }) {
    for (const id of body.ids ?? []) {
      if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
        throw new ForbiddenException(`You can only scan libraries you own (id=${id})`);
      }
      await this.scanner.enqueueLibraryScan(id, Boolean(body.force));
    }
    return { ok: true };
  }

  private async warnIfOverlappingFolders(libraryId: number, libraryName: string, folders: string[]): Promise<void> {
    if (folders.length === 0) return;
    const otherFolders = await this.folderRepo.find({ relations: { library: true } });
    for (const own of folders) {
      for (const other of otherFolders) {
        if (other.libraryId === libraryId || !other.path) continue;
        if (areFoldersOverlapping(own, other.path)) {
          this.logger.warn(
            `Library #${libraryId} ("${libraryName}") folder "${own}" overlaps with library #${other.libraryId} ` +
              `("${other.library?.name ?? other.libraryId}") folder "${other.path}". ` +
              `Allowed, and MangaFile records stay isolated per library.`,
          );
        }
      }
    }
  }

  @Post('scan-folder')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async scanFolder(@Body() body: { folderPath: string; abortOnNoSeriesMatch?: boolean }) {
    const norm = normalizePath(body.folderPath ?? '');
    if (!norm) throw new BadRequestException('folderPath is required');
    const libs = await this.libraryRepo.find({ relations: { folders: true } });

    let matchLib: Library | null = null;
    let bestRoot = '';
    let bestLen = -1;
    for (const l of libs) {
      const candidateRoot = findBestMatchingRoot(
        norm,
        (l.folders ?? []).map((f) => f.path).filter(Boolean),
      );
      if (!candidateRoot) continue;
      const len = normalizePathForCompare(candidateRoot).length;
      if (len > bestLen) {
        bestLen = len;
        bestRoot = candidateRoot;
        matchLib = l;
      }
    }

    if (!matchLib) throw new BadRequestException('Folder does not belong to any library');
    return this.scanner.enqueueFolderScan(
      matchLib.id,
      norm,
      bestRoot,
      Boolean(body.abortOnNoSeriesMatch),
    );
  }

  @Post('refresh-metadata')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async refreshMetadata(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string, @Query('force') force?: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('You can only refresh libraries you own');
    }
    await this.scanner.enqueueRefreshCovers(id, force === 'true');
    return { ok: true };
  }

  @Post('refresh-metadata-multiple')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async refreshMetadataMultiple(@Req() req: AuthenticatedRequest, @Body() body: { ids: number[]; force?: boolean }) {
    for (const id of body.ids ?? []) {
      if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
        throw new ForbiddenException(`You can only refresh libraries you own (id=${id})`);
      }
      await this.scanner.enqueueRefreshCovers(id, Boolean(body.force));
    }
    return { ok: true };
  }

  @Post('folder-watch/retry')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async retryFolderWatch(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('Access denied');
    }
    const lib = await this.libraryRepo.findOne({ where: { id }, relations: { folders: true } });
    if (!lib) throw new NotFoundException('Library not found');
    lib.folderWatchMode = FolderWatchMode.Automatic;
    await this.libraryRepo.save(lib);
    await this.watcher.startOrRestartWatcher(lib);
    return this.watcher.getStatus(lib.id);
  }

  @Get('watch-status')
  @RequireRoles(PolicyConstants.LibraryRole)
  async getWatchStatus(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId?: string) {
    if (libraryId) {
      const id = Number(libraryId);
      if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
        throw new ForbiddenException('Access denied');
      }
      return this.watcher.getStatus(id);
    }
    if (!req.user!.isAdmin) {
      throw new ForbiddenException('Admin role required');
    }
    const libs = await this.libraryRepo.find();
    return libs.map((l) => this.watcher.getStatus(l.id));
  }

  private isSeriesInUserAddableScope(ownerUserId: number | null, userId: number, isAdmin: boolean): boolean {
    if (isAdmin) {
      return ownerUserId === null || ownerUserId === userId;
    }
    return ownerUserId === userId;
  }

  @Get(':libraryId/addable-series')
  @RequireRoles(PolicyConstants.LibraryRole)
  async getAddableSeries(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('libraryId', ParseIntPipe) libraryId: number,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '10',
    @Query('query') query = '',
    @Query('seed') seed = '',
  ) {
    const userId = req.user!.userId;
    const isAdmin = req.user!.isAdmin;
    const targetLib = await this.libraryRepo.findOne({ where: { id: libraryId }, select: { id: true, ownerUserId: true, isShared: true } });
    if (!targetLib) throw new NotFoundException('Library not found');
    if (!(await this.accessControl.canManageLibrary(userId, libraryId, isAdmin))) {
      throw new ForbiddenException('You do not have permission to add comics to this library');
    }

    const page = Math.max(1, Math.trunc(Number(pageNumber) || 1));
    const size = Math.max(1, Math.min(50, Math.trunc(Number(pageSize) || 10)));
    const q = String(query ?? '').trim().toLowerCase();
    const seedHash = hashSeedToUint32(String(seed || 'default'));

    // Source scope (identical for default list and search):
    // - Regular user: only series whose home library has ownerUserId = userId
    // - Admin: only system libraries (ownerUserId IS NULL) or Admin-owned libraries
    const sourceLibs = isAdmin
      ? await this.libraryRepo.find({
          where: [{ ownerUserId: IsNull() }, { ownerUserId: userId }],
          select: { id: true, name: true, ownerUserId: true },
        })
      : await this.libraryRepo.find({
          where: { ownerUserId: userId },
          select: { id: true, name: true, ownerUserId: true },
        });
    if (sourceLibs.length === 0) {
      setPaginationHeader(res, page, size, 0);
      return [];
    }

    const sourceLibIds = sourceLibs.map((l) => l.id);
    const libNameMap = new Map(sourceLibs.map((l) => [l.id, l.name]));

    const [allSeries, existingLinks] = await Promise.all([
      this.seriesRepo.find({
        where: { libraryId: In(sourceLibIds) },
        relations: { metadata: true },
      }),
      this.librarySeriesRepo.find({
        where: { libraryId },
        select: { seriesId: true },
      }),
    ]);

    const existingSet = new Set(existingLinks.map((l) => l.seriesId));

    const filtered = allSeries.filter((s) => {
      if (!isAdmin) {
        const rating = s.metadata?.ageRating ?? AgeRating.Unknown;
        if (!this.accessControl.isAgeRatingAllowed(rating, req.user!.ageRestriction, req.user!.ageRestrictionIncludeUnknowns)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.localizedName ?? '').toLowerCase().includes(q) ||
        (s.originalName ?? '').toLowerCase().includes(q) ||
        (s.sortName ?? '').toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      setPaginationHeader(res, page, size, 0);
      return [];
    }

    const totalsRows = await this.metricTotalsRepo.find({
      where: { seriesId: In(filtered.map((s) => s.id)) },
    });
    const totalsMap = new Map(totalsRows.map((t) => [t.seriesId, t]));

    const ranked = filtered
      .map((s) => {
        const t = totalsMap.get(s.id);
        return {
          seriesId: s.id,
          name: s.name,
          localizedName: s.localizedName ?? '',
          originalName: s.originalName ?? '',
          format: s.format,
          pages: s.pages,
          libraryId: s.libraryId,
          libraryName: libNameMap.get(s.libraryId) ?? '',
          totalViews: t?.totalViews ?? 0,
          wantToReadCount: t?.wantToReadCount ?? 0,
          searchClicks: t?.searchClicks ?? 0,
          alreadyInLibrary: existingSet.has(s.id),
          isHomeLibrary: s.libraryId === libraryId,
          _tieBreak: seededRankScore(s.id, seedHash),
        };
      })
      .sort((a, b) => {
        if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
        if (b.wantToReadCount !== a.wantToReadCount) return b.wantToReadCount - a.wantToReadCount;
        if (b.searchClicks !== a.searchClicks) return b.searchClicks - a.searchClicks;
        if (a._tieBreak !== b._tieBreak) return a._tieBreak - b._tieBreak;
        return a.seriesId - b.seriesId;
      });

    const total = ranked.length;
    const paged = ranked.slice((page - 1) * size, page * size).map(({ _tieBreak, ...dto }) => dto);
    setPaginationHeader(res, page, size, total);
    return paged;
  }

  @Post(':libraryId/series')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async addSeriesToLibrary(
    @Req() req: AuthenticatedRequest,
    @Param('libraryId', ParseIntPipe) libraryId: number,
    @Body() body: { seriesId?: number },
  ) {
    const userId = req.user!.userId;
    const isAdmin = req.user!.isAdmin;
    const seriesId = Number(body?.seriesId);
    if (!Number.isInteger(seriesId) || seriesId <= 0) {
      throw new BadRequestException('Valid seriesId is required');
    }

    const targetLib = await this.libraryRepo.findOne({ where: { id: libraryId }, select: { id: true, ownerUserId: true } });
    if (!targetLib) throw new NotFoundException('Library not found');
    if (!(await this.accessControl.canManageLibrary(userId, libraryId, isAdmin))) {
      throw new ForbiddenException('You do not have permission to add comics to this library');
    }

    const series = await this.seriesRepo.findOne({
      where: { id: seriesId },
      relations: { library: true, metadata: true },
    });
    if (!series) throw new NotFoundException('Series not found');

    const sourceOwnerId = series.library?.ownerUserId ?? null;
    if (!this.isSeriesInUserAddableScope(sourceOwnerId, userId, isAdmin)) {
      throw new ForbiddenException(
        isAdmin
          ? 'Admin can only add comics from system libraries'
          : 'You can only add comics from your own libraries',
      );
    }
    if (!isAdmin) {
      const rating = series.metadata?.ageRating ?? AgeRating.Unknown;
      if (!this.accessControl.isAgeRatingAllowed(rating, req.user!.ageRestriction, req.user!.ageRestrictionIncludeUnknowns)) {
        throw new ForbiddenException('Series is restricted by age rating');
      }
    }

    const existing = await this.librarySeriesRepo.findOne({ where: { libraryId, seriesId } });
    if (existing) {
      return { ok: true, alreadyExists: true, libraryId, seriesId };
    }

    await this.librarySeriesRepo.save(
      this.librarySeriesRepo.create({
        libraryId,
        seriesId,
        addedByUserId: userId,
        addedUtc: new Date().toISOString(),
      }),
    );

    await this.signalR.sendMessage(
      MessageFactory.SeriesAdded,
      { name: MessageFactory.SeriesAdded, body: { libraryId, seriesId, seriesName: series.name } },
      false,
    );

    return { ok: true, alreadyExists: false, libraryId, seriesId };
  }

  @Delete(':libraryId/series/:seriesId')
  @RequireRoles(PolicyConstants.LibraryRole)
  async removeSeriesFromLibrary(
    @Req() req: AuthenticatedRequest,
    @Param('libraryId', ParseIntPipe) libraryId: number,
    @Param('seriesId', ParseIntPipe) seriesId: number,
  ) {
    const userId = req.user!.userId;
    const isAdmin = req.user!.isAdmin;

    const targetLib = await this.libraryRepo.findOne({ where: { id: libraryId }, select: { id: true } });
    if (!targetLib) throw new NotFoundException('Library not found');
    if (!(await this.accessControl.canManageLibrary(userId, libraryId, isAdmin))) {
      throw new ForbiddenException('You do not have permission to manage comics in this library');
    }

    const series = await this.seriesRepo.findOne({ where: { id: seriesId }, select: { id: true, libraryId: true } });
    if (!series) throw new NotFoundException('Series not found');
    if (series.libraryId === libraryId) {
      throw new BadRequestException('Cannot unlink a comic from its primary library');
    }

    const res = await this.librarySeriesRepo.delete({ libraryId, seriesId });
    const removed = (res.affected ?? 0) > 0;
    if (removed) {
      await this.signalR.sendMessage(
        MessageFactory.SeriesRemoved,
        { name: MessageFactory.SeriesRemoved, body: { libraryId, seriesId } },
        false,
      );
    }

    return { ok: true, removed, libraryId, seriesId };
  }
}
