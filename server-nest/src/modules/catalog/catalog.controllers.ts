import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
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
import { In, Repository } from 'typeorm';
import { Headers, ParserConstants, PolicyConstants } from '../../common/constants';
import { AgeRating, DashboardStreamType, PersonRole, RelationKind, SideNavStreamType } from '../../common/enums';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppUserAnnotation,
  AppUserCollection,
  AppUserDashboardStream,
  AppUserExternalSource,
  AppUserOnDeckRemoval,
  AppUserProgress,
  AppUserSideNavStream,
  AppUserSmartFilter,
  Chapter,
  Genre,
  Library,
  MangaFile,
  Person,
  ReadingList,
  Series,
  SeriesMetadata,
  SeriesMetadataPeople,
  SeriesRelation,
  Tag,
  Volume,
} from '../../infrastructure/database/entities';
import { AccessControlService, AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';
import { ScannerService } from '../scanner/scanner.service';
import { CatalogDeletionService } from './catalog-deletion.service';
import { filterSeriesPage, scopeSeriesPage } from './series-page-query';

function parseOptionalNonNegInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

function externalMetadataIdsOf(entity: {
  aniListId?: number | null;
  malId?: number | null;
  hardcoverId?: number | null;
  metronId?: number | null;
  comicVineId?: string | null;
  mangaBakaId?: number | null;
  cbrId?: number | null;
}) {
  return {
    aniListId: Number(entity.aniListId) || 0,
    malId: Number(entity.malId) || 0,
    hardcoverId: Number(entity.hardcoverId) || 0,
    metronId: Number(entity.metronId) || 0,
    comicVineId: entity.comicVineId ?? '',
    mangaBakaId: Number(entity.mangaBakaId) || 0,
    cbrId: Number(entity.cbrId) || 0,
  };
}

function applyExternalMetadataIds(entity: Record<string, any>, body: Record<string, any>): void {
  const numericFields = ['aniListId', 'malId', 'hardcoverId', 'metronId', 'mangaBakaId'] as const;
  for (const field of numericFields) {
    if (body[field] === undefined) continue;
    const parsed = parseOptionalNonNegInt(body[field]);
    if (parsed !== null) entity[field] = parsed;
  }
  if (body.comicVineId !== undefined) {
    entity.comicVineId = body.comicVineId === null ? '' : String(body.comicVineId).trim();
  }
}

export function toVolumeDto(v: Volume, chapters: ReturnType<typeof toChapterDto>[] = []) {
  return {
    id: v.id,
    name: v.name,
    lookupName: v.lookupName ?? '',
    minNumber: v.minNumber,
    maxNumber: v.maxNumber,
    pages: v.pages,
    pagesRead: chapters.reduce((acc, c) => acc + c.pagesRead, 0),
    seriesId: v.seriesId,
    chapters,
    coverImage: v.coverImageFileId ? `volume-${v.id}` : null,
    coverImageLocked: Boolean(v.coverImageLocked),
    created: v.created,
    lastModified: v.lastModified,
    createdUtc: v.createdUtc,
    lastModifiedUtc: v.lastModifiedUtc,
    wordCount: v.wordCount ?? 0,
    minHoursToRead: v.minHoursToRead ?? 0,
    maxHoursToRead: v.maxHoursToRead ?? 0,
    avgHoursToRead: v.avgHoursToRead ?? 0,
    ...externalMetadataIdsOf(v),
  };
}

export function toChapterDto(c: Chapter, pagesRead = 0) {
  const people = c.people ?? [];
  const byRole = (role: PersonRole) =>
    people
      .filter((p) => p.role === role && p.person)
      .map((p) => ({ id: p.person.id, name: p.person.name }));
  return {
    id: c.id,
    range: c.range,
    minNumber: c.minNumber,
    maxNumber: c.maxNumber,
    sortOrder: c.sortOrder,
    sortOrderLocked: c.sortOrderLocked,
    pages: c.pages,
    pagesRead,
    isSpecial: c.isSpecial,
    title: c.title ?? c.range,
    titleName: c.titleName ?? '',
    summary: c.summary ?? '',
    ageRating: c.ageRating ?? AgeRating.Unknown,
    releaseDate: c.releaseDate,
    language: c.language ?? '',
    isbn: c.isbn ?? '',
    webLinks: c.webLinks ?? '',
    volumeId: c.volumeId,
    files: c.files ?? [],
    genres: c.genres ?? [],
    tags: c.tags ?? [],
    writers: byRole(PersonRole.Writer),
    coverArtists: byRole(PersonRole.CoverArtist),
    publishers: byRole(PersonRole.Publisher),
    characters: byRole(PersonRole.Character),
    pencillers: byRole(PersonRole.Penciller),
    inkers: byRole(PersonRole.Inker),
    imprints: byRole(PersonRole.Imprint),
    colorists: byRole(PersonRole.Colorist),
    letterers: byRole(PersonRole.Letterer),
    editors: byRole(PersonRole.Editor),
    translators: byRole(PersonRole.Translator),
    teams: byRole(PersonRole.Team),
    locations: byRole(PersonRole.Location),
    coverImage: c.coverImageFileId ? `chapter-${c.id}` : null,
    coverImageLocked: c.coverImageLocked,
    created: c.created,
    lastModified: c.lastModified,
    createdUtc: c.createdUtc,
    lastModifiedUtc: c.lastModifiedUtc,
    wordCount: c.wordCount ?? 0,
    minHoursToRead: c.minHoursToRead ?? 0,
    maxHoursToRead: c.maxHoursToRead ?? 0,
    avgHoursToRead: c.avgHoursToRead ?? 0,
    count: c.count ?? 0,
    totalCount: c.totalCount ?? 0,
    ...externalMetadataIdsOf(c),
    ageRatingLocked: Boolean(c.ageRatingLocked),
    titleNameLocked: Boolean(c.titleNameLocked),
    genresLocked: Boolean(c.genresLocked),
    tagsLocked: Boolean(c.tagsLocked),
    writerLocked: Boolean(c.writerLocked),
    characterLocked: Boolean(c.characterLocked),
    coloristLocked: Boolean(c.coloristLocked),
    editorLocked: Boolean(c.editorLocked),
    inkerLocked: Boolean(c.inkerLocked),
    imprintLocked: Boolean(c.imprintLocked),
    lettererLocked: Boolean(c.lettererLocked),
    pencillerLocked: Boolean(c.pencillerLocked),
    publisherLocked: Boolean(c.publisherLocked),
    translatorLocked: Boolean(c.translatorLocked),
    teamLocked: Boolean(c.teamLocked),
    locationLocked: Boolean(c.locationLocked),
    coverArtistLocked: Boolean(c.coverArtistLocked),
    languageLocked: Boolean(c.languageLocked),
    summaryLocked: Boolean(c.summaryLocked),
    isbnLocked: Boolean(c.isbnLocked),
    releaseDateLocked: Boolean(c.releaseDateLocked),
  };
}

export function setPaginationHeader(res: Response, currentPage: number, itemsPerPage: number, totalItems: number): void {
  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, itemsPerPage)));
  res.setHeader(
    Headers.Pagination,
    JSON.stringify({ currentPage, itemsPerPage, totalItems, totalPages }),
  );
  res.setHeader('Access-Control-Expose-Headers', `${Headers.Pagination}, ${Headers.ContentDisposition}`);
}

@ApiTags('Series')
@Controller('api/Series')
export class SeriesController {
  constructor(
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly catalogDeletion: CatalogDeletionService,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(SeriesMetadata) private readonly metaRepo: Repository<SeriesMetadata>,
    @InjectRepository(SeriesMetadataPeople) private readonly smpRepo: Repository<SeriesMetadataPeople>,
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(SeriesRelation) private readonly relationRepo: Repository<SeriesRelation>,
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    @InjectRepository(AppUserOnDeckRemoval) private readonly onDeckRemovalRepo: Repository<AppUserOnDeckRemoval>,
    @InjectRepository(AppUserCollection) private readonly colRepo: Repository<AppUserCollection>,
    @InjectRepository(AppUserAnnotation) private readonly annotationRepo: Repository<AppUserAnnotation>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    private readonly accessControl: AccessControlService,
    private readonly scanner: ScannerService,
  ) {}

  private toSeriesDto(
    s: Series,
    pagesRead = 0,
    libraryName = '',
    effectiveLibraryId?: number,
    isVirtualLink = false,
  ) {
    return {
      id: s.id,
      name: s.name,
      originalName: s.originalName,
      localizedName: s.localizedName,
      sortName: s.sortName,
      pages: s.pages,
      pagesRead,
      userRating: 0,
      hasUserRated: false,
      format: s.format,
      created: s.created,
      sortNameLocked: s.sortNameLocked,
      localizedNameLocked: s.localizedNameLocked,
      nameLocked: s.nameLocked,
      coverImageLocked: s.coverImageLocked,
      wordCount: s.wordCount,
      libraryId: effectiveLibraryId ?? s.libraryId,
      libraryName,
      isVirtualLink,
      minHoursToRead: s.minHoursToRead,
      maxHoursToRead: s.maxHoursToRead,
      avgHoursToRead: s.avgHoursToRead,
      folderPath: s.folderPath,
      lowestFolderPath: s.lowestFolderPath,
      lastChapterAdded: s.lastChapterAdded,
      lastChapterAddedUtc: s.lastChapterAddedUtc,
      coverImage: s.coverImageFileId ? `series-${s.id}` : null,
      dontMatch: s.dontMatch,
      isBlacklisted: s.isBlacklisted,
      isStandAlone: Boolean(s.isStandAlone),
      mangaBakaEditionId: s.mangaBakaEditionId ?? '',
      metadataProviderOverride: s.metadataProviderOverride ?? null,
      ...externalMetadataIdsOf(s),
    };
  }

  private async getAuthorizedSeriesWithMembership(
    req: AuthenticatedRequest,
    libraryIdFilter?: number,
  ): Promise<{ series: Series[]; membership: Map<number, Set<number>> }> {
    const allowedLibs = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    const targetLibs = libraryIdFilter ? allowedLibs.filter((id) => id === libraryIdFilter) : allowedLibs;
    if (targetLibs.length === 0) return { series: [], membership: new Map() };

    const membership = await this.accessControl.getSeriesMembershipMap(targetLibs);
    const seriesIds = [...membership.keys()];
    if (seriesIds.length === 0) return { series: [], membership };

    const all = await this.seriesRepo.find({
      where: { id: In(seriesIds) },
      relations: { metadata: { genres: true, tags: true }, library: true },
      order: { sortName: 'ASC', id: 'ASC' },
    });
    const series = req.user!.isAdmin
      ? all
      : all.filter((s) =>
          this.accessControl.isAgeRatingAllowed(
            s.metadata?.ageRating ?? AgeRating.Unknown,
            req.user!.ageRestriction,
            req.user!.ageRestrictionIncludeUnknowns,
          ),
        );
    return { series, membership };
  }

  private async getAuthorizedSeries(req: AuthenticatedRequest, libraryIdFilter?: number): Promise<Series[]> {
    const { series } = await this.getAuthorizedSeriesWithMembership(req, libraryIdFilter);
    return series;
  }

  private async getProgressMap(userId: number, seriesIds: number[]): Promise<Map<number, number>> {
    const map = new Map<number, number>();
    if (seriesIds.length === 0) return map;
    const progs = await this.progressRepo.find({ where: { appUserId: userId, seriesId: In(seriesIds) } });
    for (const p of progs) {
      map.set(p.seriesId, (map.get(p.seriesId) ?? 0) + p.pagesRead);
    }
    return map;
  }

  private async createSeriesPage(req: AuthenticatedRequest) {
    const principal = req.user!;
    const allowedLibraryIds = await this.accessControl.getAccessibleLibraryIds(principal.userId, principal.isAdmin);
    const query = this.seriesRepo.createQueryBuilder('s')
      .leftJoin('s.metadata', 'm')
      .leftJoinAndSelect('s.library', 'library');
    scopeSeriesPage(query, allowedLibraryIds, principal);
    return { query, allowedLibraryIds };
  }

  private async getPageDtos(
    req: AuthenticatedRequest, paged: Series[], allowedLibraryIds: number[], preferredLibraryIds: number[] = [],
  ) {
    const principal = req.user!;
    const [progress, libraries] = await Promise.all([
      this.getProgressMap(principal.userId, paged.map(s => s.id)),
      this.accessControl.resolveEffectiveLibraryMap(principal.userId, paged, {
        isAdmin: principal.isAdmin, allowedLibraryIds, preferredLibraryIds,
      }),
    ]);
    return paged.map(s => {
      const library = libraries.get(s.id);
      return this.toSeriesDto(s, progress.get(s.id) ?? 0, library?.libraryName ?? s.library?.name ?? '',
        library?.libraryId, library?.isVirtualLink ?? false);
    });
  }

  @Post('all-v2')
  @HttpCode(200)
  async getAllV2(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
    @Body() body?: Record<string, any>,
  ) {
    const page = Math.max(1, Math.trunc(Number(pageNumber)) || 1);
    const size = Math.max(1, Math.min(200, Math.trunc(Number(pageSize)) || 20));
    const { query, allowedLibraryIds } = await this.createSeriesPage(req);
    const preferredLibraryIds = filterSeriesPage(query, Array.isArray(body?.statements) ? body.statements : [], allowedLibraryIds);
    const [paged, total] = await query.orderBy('s.sortName', 'ASC').addOrderBy('s.id', 'ASC')
      .limit(size).offset((page - 1) * size).getManyAndCount();
    setPaginationHeader(res, page, size, total);
    return this.getPageDtos(req, paged, allowedLibraryIds, preferredLibraryIds);
  }

  @Post('v2')
  @HttpCode(200)
  async getByLibraryV2(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
    @Body() body?: Record<string, any>,
  ) {
    return this.getAllV2(req, res, pageNumber, pageSize, body);
  }

  @Post('recently-added-v2')
  @HttpCode(200)
  async recentlyAdded(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const page = Math.max(1, Math.trunc(Number(pageNumber)) || 1);
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize)) || 20));
    const { query, allowedLibraryIds } = await this.createSeriesPage(req);
    const [paged, total] = await query.andWhere('COALESCE(library.includeInDashboard, 1) <> 0')
      .orderBy('s.createdUtc', 'DESC').addOrderBy('s.sortName', 'ASC').addOrderBy('s.id', 'ASC')
      .limit(size).offset((page - 1) * size).getManyAndCount();
    setPaginationHeader(res, page, size, total);
    return this.getPageDtos(req, paged, allowedLibraryIds);
  }

  @Post('recently-updated-series')
  @HttpCode(200)
  async recentlyUpdated(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const page = Math.max(1, Math.trunc(Number(pageNumber)) || 1);
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize)) || 20));
    const { query, allowedLibraryIds } = await this.createSeriesPage(req);
    const [paged, total] = await query.andWhere('COALESCE(library.includeInDashboard, 1) <> 0')
      .orderBy('s.lastChapterAddedUtc', 'DESC').addOrderBy('s.sortName', 'ASC').addOrderBy('s.id', 'ASC')
      .limit(size).offset((page - 1) * size).getManyAndCount();
    setPaginationHeader(res, page, size, total);
    if (!paged.length) return [];

    const [libraries, latest] = await Promise.all([
      this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, paged, { isAdmin: req.user!.isAdmin, allowedLibraryIds }),
      this.volumeRepo.createQueryBuilder('v')
        .leftJoin(Chapter, 'c', 'c.id = (SELECT MIN(firstChapter.id) FROM Chapter firstChapter WHERE firstChapter.volumeId = v.id)')
        .select('v.seriesId', 'seriesId')
        .addSelect('v.id', 'volumeId')
        .addSelect('c.id', 'chapterId')
        .addSelect('c.titleName', 'titleName')
        .addSelect('c.range', 'range')
        .addSelect('(SELECT COUNT(*) FROM Chapter chapterCount WHERE chapterCount.volumeId = v.id)', 'count')
        .where('v.seriesId IN (:...seriesIds)', { seriesIds: paged.map(s => s.id) })
        .andWhere('v.id = (SELECT candidate.id FROM Volume candidate WHERE candidate.seriesId = v.seriesId ORDER BY candidate.minNumber DESC, candidate.id ASC LIMIT 1)')
        .getRawMany<{ seriesId: number; volumeId: number; chapterId: number | null; titleName: string | null; range: string | null; count: number }>(),
    ]);
    const latestBySeries = new Map(latest.map(item => [item.seriesId, item]));
    return paged.map(s => {
      const library = libraries.get(s.id);
      const item = latestBySeries.get(s.id);
      return {
        id: s.id,
        seriesId: s.id,
        seriesName: s.name,
        localizedSeriesName: s.localizedName || s.name,
        created: s.lastChapterAddedUtc || s.created,
        title: item?.titleName || item?.range || s.name,
        libraryId: library?.libraryId ?? s.libraryId,
        libraryType: library?.libraryType ?? s.library?.type ?? 0,
        volumeId: item?.volumeId ?? 0,
        chapterId: item?.chapterId ?? 0,
        format: s.format,
        count: item?.count ?? 1,
        coverImage: s.coverImageFileId ? `series-${s.id}` : null,
      };
    });
  }

  @Post('on-deck')
  @HttpCode(200)
  async onDeck(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const page = Math.max(1, Math.trunc(Number(pageNumber)) || 1);
    const size = Math.max(1, Math.min(100, Math.trunc(Number(pageSize)) || 20));
    const { query, allowedLibraryIds } = await this.createSeriesPage(req);
    const [paged, total] = await query
      .innerJoin(q => q.select('p.seriesId', 'seriesId').addSelect('SUM(p.pagesRead)', 'pagesRead')
        .from(AppUserProgress, 'p').where('p.appUserId = :progressUserId').groupBy('p.seriesId'),
      'progress', 'progress.seriesId = s.id AND progress.pagesRead > 0 AND progress.pagesRead < s.pages')
      .andWhere('NOT EXISTS (SELECT 1 FROM AppUserOnDeckRemoval removal WHERE removal.seriesId = s.id AND removal.appUserId = :progressUserId)')
      .setParameter('progressUserId', req.user!.userId)
      .orderBy('s.sortName', 'ASC').addOrderBy('s.id', 'ASC')
      .limit(size).offset((page - 1) * size).getManyAndCount();
    setPaginationHeader(res, page, size, total);
    return this.getPageDtos(req, paged, allowedLibraryIds);
  }

  @Post('remove-from-on-deck')
  @HttpCode(200)
  async removeFromOnDeck(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    await this.onDeckRemovalRepo.save(
      this.onDeckRemovalRepo.create({ appUserId: req.user!.userId, seriesId: Number(seriesId) }),
    );
    return { ok: true };
  }

  @Get('currently-reading')
  async currentlyReading(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('userId') userId?: string,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const targetId = req.user!.isAdmin && userId ? Number(userId) : req.user!.userId;
    const list = await this.getAuthorizedSeries(req);
    const progMap = await this.getProgressMap(targetId, list.map((s) => s.id));
    const matched = list.filter((s) => {
      const read = progMap.get(s.id) ?? 0;
      return read > 0 && read < s.pages;
    });
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, matched, { isAdmin: req.user!.isAdmin });
    const rows = matched.map((s) => {
      const eff = effMap.get(s.id);
      return this.toSeriesDto(s, progMap.get(s.id) ?? 0, eff?.libraryName ?? s.library?.name ?? '', eff?.libraryId, eff?.isVirtualLink ?? false);
    });
    const page = Math.max(1, Number(pageNumber) || 1);
    const size = Math.max(1, Number(pageSize) || 20);
    setPaginationHeader(res, page, size, rows.length);
    return rows.slice((page - 1) * size, page * size);
  }

  @Post('series-by-ids')
  @HttpCode(200)
  async seriesByIds(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    const requested = new Set(body.seriesIds ?? []);
    const allowed = (await this.getAuthorizedSeries(req)).filter((s) => requested.has(s.id));
    const [progMap, effMap] = await Promise.all([
      this.getProgressMap(req.user!.userId, allowed.map((s) => s.id)),
      this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, allowed, { isAdmin: req.user!.isAdmin }),
    ]);
    return allowed.map((s) => {
      const eff = effMap.get(s.id);
      return this.toSeriesDto(s, progMap.get(s.id) ?? 0, eff?.libraryName ?? s.library?.name ?? '', eff?.libraryId, eff?.isVirtualLink ?? false);
    });
  }

  @Get('volumes')
  async getVolumes(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const volumes = await this.volumeRepo.find({
      where: { seriesId: id },
      relations: { chapters: { files: true, genres: true, tags: true, people: { person: true } } },
    });
    const progs = await this.progressRepo.find({ where: { appUserId: req.user!.userId, seriesId: id } });
    const byCh = new Map(progs.map((p) => [p.chapterId, p.pagesRead]));
    return volumes
      .sort((a, b) => a.minNumber - b.minNumber)
      .map((v) => {
        const chs = [...(v.chapters ?? [])]
          .sort((a, b) => a.sortOrder - b.sortOrder || a.minNumber - b.minNumber)
          .map((c) => toChapterDto(c, byCh.get(c.id) ?? 0));
        return toVolumeDto(v, chs);
      });
  }

  @Get('volume')
  async getVolume(@Req() req: AuthenticatedRequest, @Query('volumeId') volumeId: string) {
    const id = Number(volumeId);
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const v = await this.volumeRepo.findOne({
      where: { id },
      relations: { chapters: { files: true, genres: true, tags: true, people: { person: true } } },
    });
    if (!v) throw new NotFoundException('Volume not found');
    const progs = await this.progressRepo.find({ where: { appUserId: req.user!.userId, seriesId: v.seriesId } });
    const byCh = new Map(progs.map((p) => [p.chapterId, p.pagesRead]));
    const chapters = (v.chapters ?? []).map((c) => toChapterDto(c, byCh.get(c.id) ?? 0));
    return toVolumeDto(v, chapters);
  }

  @Get('chapter')
  async getChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const id = Number(chapterId);
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const c = await this.chapterRepo.findOne({
      where: { id },
      relations: { files: true, genres: true, tags: true, people: { person: true } },
    });
    if (!c) throw new NotFoundException('Chapter not found');
    const p = await this.progressRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: id } });
    return toChapterDto(c, p?.pagesRead ?? 0);
  }

  @Get('metadata')
  async getMetadata(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const meta = await this.metaRepo.findOne({
      where: { seriesId: id },
      relations: { genres: true, tags: true, people: { person: true } },
    });
    if (!meta) throw new NotFoundException('Metadata not found');

    const byRole = (role: PersonRole) =>
      (meta.people ?? [])
        .filter((smp) => smp.role === role)
        .sort((a, b) => a.orderWeight - b.orderWeight)
        .map((smp) => ({ id: smp.person.id, name: smp.person.name }));

    return {
      id: meta.id,
      seriesId: meta.seriesId,
      summary: meta.summary,
      genres: meta.genres ?? [],
      tags: meta.tags ?? [],
      writers: byRole(PersonRole.Writer),
      coverArtists: byRole(PersonRole.CoverArtist),
      publishers: byRole(PersonRole.Publisher),
      characters: byRole(PersonRole.Character),
      pencillers: byRole(PersonRole.Penciller),
      inkers: byRole(PersonRole.Inker),
      imprints: byRole(PersonRole.Imprint),
      colorists: byRole(PersonRole.Colorist),
      letterers: byRole(PersonRole.Letterer),
      editors: byRole(PersonRole.Editor),
      translators: byRole(PersonRole.Translator),
      teams: byRole(PersonRole.Team),
      locations: byRole(PersonRole.Location),
      ageRating: meta.ageRating,
      releaseYear: meta.releaseYear,
      language: meta.language,
      maxCount: meta.maxCount,
      totalCount: meta.totalCount,
      publicationStatus: meta.publicationStatus,
      webLinks: meta.webLinks,
      summaryLocked: meta.summaryLocked,
      genresLocked: meta.genresLocked,
      tagsLocked: meta.tagsLocked,
      writerLocked: Boolean(meta.writerLocked),
      characterLocked: Boolean(meta.characterLocked),
      coloristLocked: Boolean(meta.coloristLocked),
      editorLocked: Boolean(meta.editorLocked),
      inkerLocked: Boolean(meta.inkerLocked),
      imprintLocked: Boolean(meta.imprintLocked),
      lettererLocked: Boolean(meta.lettererLocked),
      pencillerLocked: Boolean(meta.pencillerLocked),
      publisherLocked: Boolean(meta.publisherLocked),
      translatorLocked: Boolean(meta.translatorLocked),
      teamLocked: Boolean(meta.teamLocked),
      locationLocked: Boolean(meta.locationLocked),
      coverArtistLocked: Boolean(meta.coverArtistLocked),
      ageRatingLocked: meta.ageRatingLocked,
      publicationStatusLocked: meta.publicationStatusLocked,
      languageLocked: meta.languageLocked,
      releaseYearLocked: meta.releaseYearLocked,
    };
  }

  @Post('metadata')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateMetadata(@Body() body: Record<string, any>) {
    const seriesMetaDto = body.seriesMetadata ?? body;
    const seriesId = Number(seriesMetaDto.seriesId ?? body.seriesId);
    const meta = await this.metaRepo.findOne({ where: { seriesId }, relations: { genres: true, tags: true } });
    if (!meta) throw new NotFoundException('Series metadata not found');

    const scalarFields = [
      'summary', 'ageRating', 'releaseYear', 'language', 'publicationStatus', 'webLinks',
      'summaryLocked', 'genresLocked', 'tagsLocked', 'writerLocked', 'characterLocked',
      'coloristLocked', 'editorLocked', 'inkerLocked', 'imprintLocked', 'lettererLocked',
      'pencillerLocked', 'publisherLocked', 'translatorLocked', 'teamLocked', 'locationLocked',
      'coverArtistLocked', 'ageRatingLocked', 'publicationStatusLocked', 'languageLocked', 'releaseYearLocked',
    ] as const;
    for (const f of scalarFields) {
      if (seriesMetaDto[f] !== undefined) (meta as any)[f] = seriesMetaDto[f];
    }

    if (Array.isArray(seriesMetaDto.genres)) {
      const genres: Genre[] = [];
      for (const g of seriesMetaDto.genres) {
        const title = String(g.title ?? g).trim();
        if (!title) continue;
        const norm = normalizeSeriesName(title);
        let row = await this.genreRepo.findOne({ where: { normalizedTitle: norm } });
        if (!row) row = await this.genreRepo.save(this.genreRepo.create({ title, normalizedTitle: norm }));
        genres.push(row);
      }
      meta.genres = genres;
    }

    if (Array.isArray(seriesMetaDto.tags)) {
      const tags: Tag[] = [];
      for (const t of seriesMetaDto.tags) {
        const title = String(t.title ?? t).trim();
        if (!title) continue;
        const norm = normalizeSeriesName(title);
        let row = await this.tagRepo.findOne({ where: { normalizedTitle: norm } });
        if (!row) row = await this.tagRepo.save(this.tagRepo.create({ title, normalizedTitle: norm }));
        tags.push(row);
      }
      meta.tags = tags;
    }

    await this.metaRepo.save(meta);

    const roleFields: ReadonlyArray<[string, PersonRole]> = [
      ['writers', PersonRole.Writer],
      ['coverArtists', PersonRole.CoverArtist],
      ['publishers', PersonRole.Publisher],
      ['characters', PersonRole.Character],
      ['pencillers', PersonRole.Penciller],
      ['inkers', PersonRole.Inker],
      ['imprints', PersonRole.Imprint],
      ['colorists', PersonRole.Colorist],
      ['letterers', PersonRole.Letterer],
      ['editors', PersonRole.Editor],
      ['translators', PersonRole.Translator],
      ['teams', PersonRole.Team],
      ['locations', PersonRole.Location],
    ];

    for (const [field, role] of roleFields) {
      const incoming = seriesMetaDto[field];
      if (!Array.isArray(incoming)) continue;

      await this.smpRepo.delete({ seriesMetadataId: meta.id, role });
      const seenPersonIds = new Set<number>();
      let orderWeight = 0;

      for (const item of incoming) {
        let person: Person | null = null;
        const candidateId = Number(item?.id);
        if (Number.isSafeInteger(candidateId) && candidateId > 0) {
          person = await this.personRepo.findOne({ where: { id: candidateId } });
        }
        if (!person) {
          const cleanName = String(item?.name ?? (typeof item === 'string' ? item : '')).trim();
          if (!cleanName) continue;
          const norm = normalizeSeriesName(cleanName);
          person = await this.personRepo.findOne({ where: { normalizedName: norm } });
          if (!person) {
            person = await this.personRepo
              .createQueryBuilder('p')
              .where('LOWER(TRIM(p.name)) = :lower', { lower: cleanName.toLowerCase() })
              .getOne();
          }
          if (!person) {
            person = await this.personRepo.save(
              this.personRepo.create({ name: cleanName, normalizedName: norm }),
            );
          }
        }
        if (seenPersonIds.has(person.id)) continue;
        seenPersonIds.add(person.id);
        await this.smpRepo.save(
          this.smpRepo.create({
            seriesMetadataId: meta.id,
            personId: person.id,
            role,
            orderWeight: orderWeight++,
          }),
        );
      }
    }

    return { ok: true };
  }

  @Get('series-detail')
  async getSeriesDetail(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const s = await this.seriesRepo.findOne({ where: { id }, relations: { library: true } });
    const allVolumes = await this.getVolumes(req, seriesId);
    const isLooseLeaf = (v: { minNumber: number; name: string }) =>
      v.minNumber === ParserConstants.LooseLeafVolumeNumber || v.name === ParserConstants.LooseLeafVolume;
    const isSpecialVol = (v: { minNumber: number; name: string }) =>
      v.minNumber === ParserConstants.SpecialVolumeNumber || v.name === ParserConstants.SpecialVolume;

    // Exclude internal sentinel volumes (-100000 loose-leaf, 100000 specials) from visible Volumes list
    const volumes = allVolumes.filter((v) => !isLooseLeaf(v) && !isSpecialVol(v));
    const specials = allVolumes.flatMap((v) => v.chapters.filter((c) => c.isSpecial || isSpecialVol(v)));
    const chapters = allVolumes
      .filter((v) => !isSpecialVol(v))
      .flatMap((v) => v.chapters.filter((c) => !c.isSpecial));
    // Storyline mixes real numbered volumes with loose-leaf chapters so chapters inside a volume aren't duplicated
    const storylineChapters = allVolumes
      .filter((v) => isLooseLeaf(v))
      .flatMap((v) => v.chapters.filter((c) => !c.isSpecial));
    const allChapters = [...chapters, ...specials];
    const unreadCount = allChapters.filter((c) => (c.pagesRead ?? 0) < (c.pages ?? 0)).length;
    return {
      specials,
      chapters,
      volumes,
      storylineChapters,
      libraryType: s?.library?.type ?? 0,
      unreadCount,
      totalCount: allChapters.length,
    };
  }

  @Get('related')
  async getRelated(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const rels = await this.relationRepo.find({ where: { seriesId: id }, relations: { targetSeries: { library: true } } });
    const allowedSeries: Series[] = [];
    for (const r of rels) {
      if (r.targetSeries && (await this.accessControl.hasAccessToSeries(req.user!.userId, r.targetSeriesId, req.user))) {
        allowedSeries.push(r.targetSeries);
      }
    }
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, allowedSeries, { isAdmin: req.user!.isAdmin });
    const allowedTargets = new Map<number, any>();
    for (const ts of allowedSeries) {
      const eff = effMap.get(ts.id);
      allowedTargets.set(ts.id, this.toSeriesDto(ts, 0, eff?.libraryName ?? ts.library?.name ?? '', eff?.libraryId, eff?.isVirtualLink ?? false));
    }
    const pick = (kind: RelationKind) =>
      rels.filter((r) => r.relationKind === kind && allowedTargets.has(r.targetSeriesId)).map((r) => allowedTargets.get(r.targetSeriesId));
    return {
      sourceSeriesId: id,
      sequels: pick(RelationKind.Sequel),
      prequels: pick(RelationKind.Prequel),
      spinOffs: pick(RelationKind.SpinOff),
      adaptations: pick(RelationKind.Adaptation),
      sideStories: pick(RelationKind.SideStory),
      characters: pick(RelationKind.Character),
      contains: pick(RelationKind.Contains),
      others: pick(RelationKind.Other),
      alternativeSettings: pick(RelationKind.AlternativeSetting),
      alternativeVersions: pick(RelationKind.AlternativeVersion),
      doujinshis: pick(RelationKind.Doujinshi),
      parent: pick(RelationKind.Parent),
      editions: pick(RelationKind.Edition),
      annuals: pick(RelationKind.Annual),
      cameos: pick(RelationKind.Cameo),
    };
  }

  @Get('all-related')
  async getAllRelated(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return this.getRelated(req, seriesId);
  }

  @Post('update-related')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateRelated(@Body() body: { seriesId: number; [k: string]: any }) {
    const id = Number(body.seriesId);
    if (!Number.isInteger(id)) throw new BadRequestException('Invalid seriesId');
    await this.relationRepo.delete({ seriesId: id });
    const map: Array<[string, RelationKind]> = [
      ['sequels', RelationKind.Sequel], ['prequels', RelationKind.Prequel], ['spinOffs', RelationKind.SpinOff],
      ['adaptations', RelationKind.Adaptation], ['sideStories', RelationKind.SideStory], ['characters', RelationKind.Character],
      ['contains', RelationKind.Contains], ['others', RelationKind.Other], ['alternativeSettings', RelationKind.AlternativeSetting],
      ['alternativeVersions', RelationKind.AlternativeVersion], ['doujinshis', RelationKind.Doujinshi],
      ['parent', RelationKind.Parent], ['editions', RelationKind.Edition], ['annuals', RelationKind.Annual],
      ['cameos', RelationKind.Cameo],
    ];
    for (const [field, kind] of map) {
      const list = body[field];
      if (!Array.isArray(list)) continue;
      for (const targetId of list) {
        const tId = Number(targetId?.id ?? targetId);
        if (Number.isInteger(tId) && tId > 0 && tId !== id) {
          await this.relationRepo.save(this.relationRepo.create({ seriesId: id, targetSeriesId: tId, relationKind: kind }));
        }
      }
    }
    return { ok: true };
  }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateSeries(@Body() body: Record<string, any>) {
    const s = await this.seriesRepo.findOne({ where: { id: Number(body.id) }, relations: { library: true } });
    if (!s) throw new NotFoundException('Series not found');
    for (const k of ['name', 'sortName', 'localizedName', 'nameLocked', 'sortNameLocked', 'localizedNameLocked', 'coverImageLocked', 'dontMatch'] as const) {
      if (body[k] !== undefined) (s as any)[k] = body[k];
    }
    if (body.metadataProviderOverride !== undefined) {
      if (body.metadataProviderOverride === null || body.metadataProviderOverride === '') {
        s.metadataProviderOverride = null;
      } else {
        const provider = Number(body.metadataProviderOverride);
        if (Number.isInteger(provider) && provider >= 0) {
          s.metadataProviderOverride = provider;
        }
      }
    }
    applyExternalMetadataIds(s, body);
    s.normalizedName = normalizeSeriesName(s.name);
    s.normalizedLocalizedName = normalizeSeriesName(s.localizedName);
    s.lastModifiedUtc = new Date().toISOString();
    await this.seriesRepo.save(s);
    return this.toSeriesDto(s, 0, s.library?.name ?? '');
  }

  @Post('scan')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async scanSeries(@Body() body: { seriesId: number; forceUpdate?: boolean }) {
    const job = await this.scanner.enqueueSeriesScan(Number(body.seriesId), Boolean(body.forceUpdate));
    return { ok: true, jobId: job.id };
  }

  @Post('refresh-metadata')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async refreshSeriesMetadata(@Body() body: { seriesId: number; forceUpdate?: boolean }) {
    const s = await this.seriesRepo.findOne({ where: { id: Number(body.seriesId) } });
    if (!s) throw new NotFoundException('Series not found');
    await this.scanner.recalculateSeriesTotalsAndCovers(s.id, undefined, undefined, Boolean(body.forceUpdate));
    return { ok: true };
  }

  @Post('analyze')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async analyzeSeries(@Body() body: { seriesId: number }) {
    const job = await this.scanner.enqueueSeriesScan(Number(body.seriesId), true);
    return { ok: true, jobId: job.id };
  }

  @Post('delete-multiple')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async deleteMultiple(@Body() body: { seriesIds: number[] }) {
    return this.catalogDeletion.deleteSeries(body.seriesIds);
  }

  @Get('age-rating')
  async getAgeRating(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const s = await this.seriesRepo.findOne({ where: { id: Number(seriesId) }, relations: { metadata: true } });
    if (!s || !(await this.accessControl.hasAccessToSeries(req.user!.userId, s.id, req.user))) {
      throw new NotFoundException('Series not found');
    }
    return s.metadata?.ageRating ?? AgeRating.Unknown;
  }

  @Get('series-by-collection')
  async seriesByCollection(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('collectionId') collectionId: string,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const page = Math.max(1, Number(pageNumber) || 1);
    const size = Math.max(1, Number(pageSize) || 20);
    const col = await this.colRepo.findOne({ where: { id: Number(collectionId) }, relations: { items: { library: true } } });
    if (!col || (!col.promoted && col.appUserId !== req.user!.userId && !req.user!.isAdmin)) {
      setPaginationHeader(res, page, size, 0);
      return [];
    }
    const allowedItems: Series[] = [];
    for (const s of col.items ?? []) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, s.id, req.user)) {
        allowedItems.push(s);
      }
    }
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, allowedItems, { isAdmin: req.user!.isAdmin });
    const visible = allowedItems.map((s) => {
      const eff = effMap.get(s.id);
      return this.toSeriesDto(s, 0, eff?.libraryName ?? s.library?.name ?? '', eff?.libraryId, eff?.isVirtualLink ?? false);
    });
    setPaginationHeader(res, page, size, visible.length);
    return visible.slice((page - 1) * size, page * size);
  }

  @Get('series-with-annotations')
  async seriesWithAnnotations(@Req() req: AuthenticatedRequest) {
    const anns = await this.annotationRepo.find({ where: { appUserId: req.user!.userId }, select: { seriesId: true } });
    const ids = [...new Set(anns.map((a) => a.seriesId))];
    if (ids.length === 0) return [];
    const allowed = (await this.getAuthorizedSeries(req)).filter((s) => ids.includes(s.id));
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, allowed, { isAdmin: req.user!.isAdmin });
    return allowed.map((s) => {
      const eff = effMap.get(s.id);
      return this.toSeriesDto(s, 0, eff?.libraryName ?? s.library?.name ?? '', eff?.libraryId, eff?.isVirtualLink ?? false);
    });
  }

  @Get('next-expected')
  async nextExpected() {
    return { title: '', expectedDate: null };
  }

  @Post('dont-match')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async dontMatch(@Body() body: { seriesId: number; dontMatch: boolean }) {
    await this.seriesRepo.update({ id: Number(body.seriesId) }, { dontMatch: Boolean(body.dontMatch) });
    return { ok: true };
  }

  @Post('clear-external-ids')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async clearExternalIds(@Query('seriesId') seriesId: string) {
    await this.seriesRepo.update(
      { id: Number(seriesId) },
      { aniListId: 0, malId: 0, hardcoverId: 0, metronId: 0, comicVineId: '', mangaBakaId: 0, cbrId: 0 },
    );
    return { ok: true };
  }

  @Get('external-series-detail')
  async externalSeriesDetail() {
    return null;
  }

  @Get('match-info')
  async matchInfo() {
    return [];
  }

  @Post('match')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async matchSeries() {
    throw new BadRequestException('External metadata provider is not configured');
  }

  @Post('update-match')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateMatch() {
    throw new BadRequestException('External metadata provider is not configured');
  }

  @Get(':seriesId')
  async getSeries(@Req() req: AuthenticatedRequest, @Param('seriesId', ParseIntPipe) seriesId: number) {
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, seriesId, req.user))) {
      throw new NotFoundException('Series not found');
    }
    const s = await this.seriesRepo.findOne({ where: { id: seriesId }, relations: { library: true } });
    if (!s) throw new NotFoundException('Series not found');
    const [progMap, eff] = await Promise.all([
      this.getProgressMap(req.user!.userId, [s.id]),
      this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, s, req.user),
    ]);
    return this.toSeriesDto(s, progMap.get(s.id) ?? 0, eff.libraryName || (s.library?.name ?? ''), eff.libraryId, eff.isVirtualLink);
  }

  @Delete(':seriesId')
  @RequireRoles(PolicyConstants.AdminRole)
  async deleteSeries(@Param('seriesId', ParseIntPipe) seriesId: number) {
    return this.catalogDeletion.deleteSeries([seriesId], true);
  }
}

@ApiTags('Volume')
@Controller('api/Volume')
export class VolumeController {
  constructor(
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    private readonly accessControl: AccessControlService,
    private readonly catalogDeletion: CatalogDeletionService,
  ) {}

  @Get()
  async getVolume(@Req() req: AuthenticatedRequest, @Query('volumeId') volumeId: string) {
    const id = Number(volumeId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new NotFoundException('Volume not found');
    }
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const v = await this.volumeRepo.findOne({
      where: { id },
      relations: { chapters: { files: true, genres: true, tags: true, people: { person: true } } },
    });
    if (!v) return null;
    return toVolumeDto(v, (v.chapters ?? []).map((c) => toChapterDto(c)));
  }

  @Post('multiple')
  @HttpCode(200)
  async getMultiple(@Req() req: AuthenticatedRequest, @Body() ids: number[]) {
    const out = [];
    for (const id of ids ?? []) {
      if (await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user)) {
        const v = await this.volumeRepo.findOne({ where: { id } });
        if (v) out.push(toVolumeDto(v));
      }
    }
    return out;
  }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async update(@Body() body: Record<string, any>) {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new NotFoundException('Volume not found');
    }
    const v = await this.volumeRepo.findOne({
      where: { id },
      relations: { chapters: { files: true, genres: true, tags: true, people: { person: true } } },
    });
    if (!v) throw new NotFoundException('Volume not found');
    if (body.coverImageLocked !== undefined) v.coverImageLocked = Boolean(body.coverImageLocked);
    applyExternalMetadataIds(v, body);
    v.lastModifiedUtc = new Date().toISOString();
    await this.volumeRepo.save(v);
    return toVolumeDto(v, (v.chapters ?? []).map((c) => toChapterDto(c)));
  }

  @Delete()
  @RequireRoles(PolicyConstants.AdminRole)
  async delete(@Query('volumeId') volumeId: string) {
    return this.catalogDeletion.deleteParts([], [Number(volumeId)], undefined, true);
  }

  @Post('delete-multiple')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async deleteMultiple(@Body() body: { volumeIds: number[] }, @Query('seriesId') seriesId?: string) {
    return this.catalogDeletion.deleteParts([], body.volumeIds, seriesId === undefined ? undefined : Number(seriesId));
  }
}

@ApiTags('Chapter')
@Controller('api/Chapter')
export class ChapterController {
  constructor(
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    private readonly accessControl: AccessControlService,
    private readonly catalogDeletion: CatalogDeletionService,
  ) {}

  @Get()
  async getChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const id = Number(chapterId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new NotFoundException('Chapter not found');
    }
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const c = await this.chapterRepo.findOne({
      where: { id },
      relations: { files: true, genres: true, tags: true, people: { person: true } },
    });
    return c ? toChapterDto(c) : null;
  }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async update(@Body() body: Record<string, any>) {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new NotFoundException('Chapter not found');
    }
    const ch = await this.chapterRepo.findOne({
      where: { id },
      relations: { files: true, genres: true, tags: true, people: { person: true } },
    });
    if (!ch) throw new NotFoundException('Chapter not found');
    for (const k of [
      'titleName', 'summary', 'ageRating', 'isbn', 'language', 'releaseDate', 'webLinks', 'sortOrder', 'sortOrderLocked',
      'coverImageLocked', 'titleNameLocked', 'summaryLocked', 'ageRatingLocked', 'languageLocked', 'isbnLocked', 'releaseDateLocked',
    ] as const) {
      if (body[k] !== undefined) (ch as any)[k] = body[k];
    }
    applyExternalMetadataIds(ch, body);
    ch.lastModifiedUtc = new Date().toISOString();
    await this.chapterRepo.save(ch);
    return toChapterDto(ch);
  }

  @Delete()
  @RequireRoles(PolicyConstants.AdminRole)
  async delete(@Query('chapterId') chapterId: string) {
    return this.catalogDeletion.deleteParts([Number(chapterId)], [], undefined, true);
  }

  @Post('delete-multiple')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async deleteMultiple(
    @Query('seriesId') seriesId: string,
    @Body() body: { chapterIds: number[]; volumeIds?: number[] },
  ) {
    return this.catalogDeletion.deleteParts(body.chapterIds, body.volumeIds === undefined ? [] : body.volumeIds, Number(seriesId));
  }

  @Get('chapter-detail-plus')
  async chapterDetailPlus() {
    return { rating: 0, hasBeenRated: false, reviews: [], ratings: [] };
  }

  @Get('restore-info')
  async restoreInfo() {
    return [];
  }
}

@ApiTags('Search')
@Controller('api/Search')
export class SearchController {
  constructor(
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Get('search')
  async search(@Req() req: AuthenticatedRequest, @Query('queryString') queryString = '') {
    const q = queryString.trim().toLowerCase();
    const allowedLibs = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    if (allowedLibs.length === 0 || !q) {
      return { libraries: [], series: [], collections: [], readingLists: [], persons: [], genres: [], tags: [], files: [], chapters: [], bookmarks: [], annotations: [] };
    }

    const libs = (await this.libraryRepo.find({ where: { id: In(allowedLibs) } }))
      .filter((l) => l.includeInSearch && l.name.toLowerCase().includes(q));

    const allowedSeriesIds = await this.accessControl.getSeriesIdsInLibraries(allowedLibs);
    const allSeries = allowedSeriesIds.length
      ? await this.seriesRepo.find({
          where: { id: In(allowedSeriesIds) },
          relations: { metadata: true, library: true },
        })
      : [];
    const series = allSeries.filter((s) => {
      if (s.library?.includeInSearch === false) return false;
      if (!req.user!.isAdmin && !this.accessControl.isAgeRatingAllowed(s.metadata?.ageRating ?? AgeRating.Unknown, req.user!.ageRestriction, req.user!.ageRestrictionIncludeUnknowns)) {
        return false;
      }
      return s.name.toLowerCase().includes(q) || s.localizedName.toLowerCase().includes(q) || s.sortName.toLowerCase().includes(q);
    });

    const genres = (await this.genreRepo.find()).filter((g) => g.title.toLowerCase().includes(q));
    const tags = (await this.tagRepo.find()).filter((t) => t.title.toLowerCase().includes(q));
    const persons = (await this.personRepo.find()).filter((p) => p.name.toLowerCase().includes(q));
    const readingLists = (await this.rlRepo.find({ where: [{ appUserId: req.user!.userId }, { promoted: true }] }))
      .filter((r) => r.title.toLowerCase().includes(q));

    const topSeries = series.slice(0, 50);
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, topSeries, {
      isAdmin: req.user!.isAdmin,
      allowedLibraryIds: allowedLibs,
    });
    return {
      libraries: libs.map((l) => ({ id: l.id, name: l.name, type: l.type })),
      series: topSeries.map((s) => {
        const eff = effMap.get(s.id);
        return {
          seriesId: s.id,
          name: s.name,
          originalName: s.originalName,
          localizedName: s.localizedName,
          sortName: s.sortName,
          format: s.format,
          libraryId: eff?.libraryId ?? s.libraryId,
          libraryName: eff?.libraryName ?? s.library?.name ?? '',
        };
      }),
      collections: [],
      readingLists: readingLists.slice(0, 20),
      persons: persons.slice(0, 20),
      genres: genres.slice(0, 20),
      tags: tags.slice(0, 20),
      files: [],
      chapters: [],
      bookmarks: [],
      annotations: [],
    };
  }

  @Get('series-for-chapter')
  async seriesForChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const ch = await this.chapterRepo.findOne({ where: { id: Number(chapterId) }, relations: { volume: { series: { library: true } } } });
    if (!ch || !(await this.accessControl.hasAccessToSeries(req.user!.userId, ch.volume.seriesId, req.user))) {
      throw new NotFoundException();
    }
    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, ch.volume.series, req.user);
    return { ...ch.volume.series, libraryId: eff.libraryId };
  }

  @Get('series-for-mangafile')
  async seriesForMangaFile(@Req() req: AuthenticatedRequest, @Query('mangaFileId') id: string) {
    const mf = await this.fileRepo.findOne({ where: { id: Number(id) }, relations: { chapter: { volume: { series: { library: true } } } } });
    if (!mf || !(await this.accessControl.hasAccessToSeries(req.user!.userId, mf.chapter.volume.seriesId, req.user))) {
      throw new NotFoundException();
    }
    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, mf.chapter.volume.series, req.user);
    return { ...mf.chapter.volume.series, libraryId: eff.libraryId };
  }

  @Get('chapters-by-series')
  async chaptersBySeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) return [];
    const vols = await this.chapterRepo.find({
      where: { volume: { seriesId: id } },
      relations: { volume: true },
    });
    return vols;
  }
}

@ApiTags('Filter')
@Controller('api/Filter')
export class FilterController {
  constructor(
    @InjectRepository(AppUserSmartFilter) private readonly filterRepo: Repository<AppUserSmartFilter>,
  ) {}

  @Get()
  async getAll(@Req() req: AuthenticatedRequest) {
    return this.filterRepo.find({ where: { appUserId: req.user!.userId }, order: { name: 'ASC' } });
  }

  @Post('update/series')
  @HttpCode(200)
  async saveSeriesFilter(@Req() req: AuthenticatedRequest, @Body() body: { name: string; filter?: string; [k: string]: any }) {
    const filterStr = body.filter ?? JSON.stringify(body);
    let existing = await this.filterRepo.findOne({ where: { appUserId: req.user!.userId, name: body.name } });
    if (!existing) existing = this.filterRepo.create({ appUserId: req.user!.userId, name: body.name, filter: filterStr, entityType: 0 });
    else existing.filter = filterStr;
    return this.filterRepo.save(existing);
  }

  @Post('update/person')
  @HttpCode(200)
  async savePersonFilter(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.saveSeriesFilter(req, { name: String(body.name ?? 'Person Filter'), filter: JSON.stringify(body) });
  }

  @Post('update/annotation')
  @HttpCode(200)
  async saveAnnotationFilter(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.saveSeriesFilter(req, { name: String(body.name ?? 'Annotation Filter'), filter: JSON.stringify(body) });
  }

  @Post('update/reading-list')
  @HttpCode(200)
  async saveRlFilter(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.saveSeriesFilter(req, { name: String(body.name ?? 'Reading List Filter'), filter: JSON.stringify(body) });
  }

  private encodeFilterPayload(body: any): string {
    return `v2.${Buffer.from(JSON.stringify(body ?? {}), 'utf8').toString('base64url')}`;
  }

  private normalizeDecodedFilter(parsed: any) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        name: '',
        entityType: 0,
        combination: 0,
        statements: [],
        limitTo: 0,
        sortOptions: { sortField: 1, isAscending: true },
      };
    }
    return {
      ...parsed,
      statements: Array.isArray(parsed.statements) ? parsed.statements : [],
      combination: typeof parsed.combination === 'number' ? parsed.combination : 0,
      entityType: typeof parsed.entityType === 'number' ? parsed.entityType : 0,
      limitTo: typeof parsed.limitTo === 'number' ? parsed.limitTo : 0,
    };
  }

  @Post('encode/series') @HttpCode(200) encodeSeries(@Body() body: any) { return this.encodeFilterPayload(body); }
  @Post('encode/person') @HttpCode(200) encodePerson(@Body() body: any) { return this.encodeFilterPayload(body); }
  @Post('encode/annotation') @HttpCode(200) encodeAnnotation(@Body() body: any) { return this.encodeFilterPayload(body); }
  @Post('encode/reading-list') @HttpCode(200) encodeRl(@Body() body: any) { return this.encodeFilterPayload(body); }

  @Post('decode')
  @HttpCode(200)
  decode(@Body() body: { encodedFilter?: string }) {
    const raw = (body?.encodedFilter ?? '').trim();
    if (!raw) return this.normalizeDecodedFilter(null);
    try {
      if (raw.startsWith('v2.')) {
        const json = Buffer.from(raw.slice(3), 'base64url').toString('utf8');
        return this.normalizeDecodedFilter(JSON.parse(json));
      }
      // Support legacy raw JSON and URI-encoded JSON query strings
      const decoded = raw.includes('%') ? decodeURIComponent(raw) : raw;
      return this.normalizeDecodedFilter(JSON.parse(decoded));
    } catch {
      return this.normalizeDecodedFilter(null);
    }
  }

  @Post('rename')
  @HttpCode(200)
  async rename(@Req() req: AuthenticatedRequest, @Query('filterId') filterId: string, @Query('name') name: string) {
    await this.filterRepo.update({ id: Number(filterId), appUserId: req.user!.userId }, { name });
    return { ok: true };
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('filterId') filterId: string) {
    await this.filterRepo.delete({ id: Number(filterId), appUserId: req.user!.userId });
    return { ok: true };
  }
}

@ApiTags('Stream')
@Controller('api/Stream')
export class StreamController {
  constructor(
    @InjectRepository(AppUserDashboardStream) private readonly dashRepo: Repository<AppUserDashboardStream>,
    @InjectRepository(AppUserSideNavStream) private readonly navRepo: Repository<AppUserSideNavStream>,
    @InjectRepository(AppUserExternalSource) private readonly extRepo: Repository<AppUserExternalSource>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Get('dashboard')
  async dashboard(@Req() req: AuthenticatedRequest, @Query('visibleOnly') visibleOnly?: string) {
    const items = await this.dashRepo.find({ where: { appUserId: req.user!.userId }, order: { order: 'ASC' } });
    return visibleOnly === 'true' ? items.filter((i) => i.visible) : items;
  }

  @Get('sidenav')
  async sidenav(@Req() req: AuthenticatedRequest, @Query('visibleOnly') visibleOnly?: string) {
    const items = await this.navRepo.find({ where: { appUserId: req.user!.userId }, order: { order: 'ASC' } });
    const filtered = visibleOnly === 'true' ? items.filter((i) => i.visible) : items;

    const accessibleIds = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    if (accessibleIds.length === 0) return filtered;

    const existingLibIds = new Set(
      items
        .filter((i) => i.streamType === SideNavStreamType.Library && i.libraryId != null)
        .map((i) => i.libraryId as number),
    );
    const libs = await this.libraryRepo.find({
      where: { id: In(accessibleIds) },
      order: { name: 'ASC' },
    });
    const maxOrder = items.reduce((acc, i) => Math.max(acc, i.order), -1);
    const virtualLibs = libs
      .filter((l) => !existingLibIds.has(l.id))
      .map((l, idx) => ({
        id: -l.id,
        name: l.name,
        order: maxOrder + 1 + idx,
        libraryId: l.id,
        isProvided: true,
        streamType: SideNavStreamType.Library,
        visible: true,
        smartFilterId: 0,
        entityType: 0,
        library: {
          id: l.id,
          name: l.name,
          type: l.type,
          ownerUserId: l.ownerUserId ?? null,
          isShared: Boolean(l.isShared),
          coverImage: l.coverImageFileId ? `library-${l.id}` : null,
          lastScanned: l.lastScanned,
        },
      }));
    return [...filtered, ...virtualLibs];
  }

  @Post('add-dashboard-stream')
  async addDashboard(@Req() req: AuthenticatedRequest, @Body() body: { smartFilterId: number }) {
    const count = await this.dashRepo.count({ where: { appUserId: req.user!.userId } });
    return this.dashRepo.save(
      this.dashRepo.create({
        appUserId: req.user!.userId,
        name: `Filter ${body.smartFilterId}`,
        smartFilterId: body.smartFilterId,
        streamType: DashboardStreamType.SmartFilter,
        order: count,
        visible: true,
        isProvided: false,
      }),
    );
  }

  @Post('update-dashboard-stream')
  @HttpCode(200)
  async updateDashboard(@Req() req: AuthenticatedRequest, @Body() body: { id: number; visible?: boolean; order?: number }) {
    await this.dashRepo.update({ id: body.id, appUserId: req.user!.userId }, { visible: body.visible, order: body.order });
    return { ok: true };
  }

  @Post('update-dashboard-position')
  @HttpCode(200)
  async updateDashPos(@Req() req: AuthenticatedRequest, @Body() body: { id: number; fromPosition: number; toPosition: number }) {
    await this.dashRepo.update({ id: body.id, appUserId: req.user!.userId }, { order: body.toPosition });
    return { ok: true };
  }

  @Delete('smart-filter-dashboard-stream')
  async deleteDashStream(@Req() req: AuthenticatedRequest, @Query('dashboardStreamId') id: string) {
    await this.dashRepo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('add-sidenav-stream')
  async addSidenav(
    @Req() req: AuthenticatedRequest,
    @Query('smartFilterId') qFilterId?: string,
    @Body() body?: { smartFilterId?: number },
  ) {
    const smartFilterId = Number(qFilterId ?? body?.smartFilterId);
    const count = await this.navRepo.count({ where: { appUserId: req.user!.userId } });
    return this.navRepo.save(
      this.navRepo.create({
        appUserId: req.user!.userId,
        name: `Filter ${smartFilterId}`,
        smartFilterId,
        streamType: SideNavStreamType.SmartFilter,
        order: count,
        visible: true,
        isProvided: false,
      }),
    );
  }

  @Post('add-sidenav-stream-from-external-source')
  async addSidenavExt(
    @Req() req: AuthenticatedRequest,
    @Query('externalSourceId') qExtId?: string,
    @Body() body?: { externalSourceId?: number },
  ) {
    const externalSourceId = Number(qExtId ?? body?.externalSourceId);
    const count = await this.navRepo.count({ where: { appUserId: req.user!.userId } });
    return this.navRepo.save(
      this.navRepo.create({
        appUserId: req.user!.userId,
        name: `External ${externalSourceId}`,
        externalSourceId,
        streamType: SideNavStreamType.ExternalSource,
        order: count,
        visible: true,
        isProvided: false,
      }),
    );
  }

  @Post('update-sidenav-stream')
  @HttpCode(200)
  async updateSidenav(@Req() req: AuthenticatedRequest, @Body() body: { id: number; visible?: boolean; order?: number }) {
    if (Number(body.id) > 0) {
      await this.navRepo.update({ id: body.id, appUserId: req.user!.userId }, { visible: body.visible, order: body.order });
    }
    return { ok: true };
  }

  @Post('bulk-sidenav-stream-visibility')
  @HttpCode(200)
  async bulkSidenavVis(
    @Req() req: AuthenticatedRequest,
    @Body() body: { ids: number[]; visibility?: boolean; targetVisibility?: boolean },
  ) {
    const visible = body.visibility ?? body.targetVisibility;
    const realIds = (body.ids ?? []).filter((id) => Number(id) > 0);
    if (realIds.length && visible !== undefined) {
      await this.navRepo.update({ id: In(realIds), appUserId: req.user!.userId }, { visible });
    }
    return { ok: true };
  }

  @Post('update-sidenav-position')
  @HttpCode(200)
  async updateSidenavPos(@Req() req: AuthenticatedRequest, @Body() body: { id: number; toPosition: number }) {
    if (Number(body.id) > 0) {
      await this.navRepo.update({ id: body.id, appUserId: req.user!.userId }, { order: body.toPosition });
    }
    return { ok: true };
  }

  @Delete('smart-filter-side-nav-stream')
  async deleteSidenavStream(@Req() req: AuthenticatedRequest, @Query('sideNavStreamId') id: string) {
    const numId = Number(id);
    if (numId > 0) {
      await this.navRepo.delete({ id: numId, appUserId: req.user!.userId });
    }
    return { ok: true };
  }

  @Get('external-sources')
  async getExtSources(@Req() req: AuthenticatedRequest) {
    return this.extRepo.find({ where: { appUserId: req.user!.userId } });
  }

  @Post('create-external-source')
  async createExtSource(@Req() req: AuthenticatedRequest, @Body() body: { name: string; host: string; apiKey: string }) {
    return this.extRepo.save(this.extRepo.create({ ...body, appUserId: req.user!.userId }));
  }

  @Post('update-external-source')
  @HttpCode(200)
  async updateExtSource(@Req() req: AuthenticatedRequest, @Body() body: { id: number; name: string; host: string; apiKey: string }) {
    await this.extRepo.update({ id: body.id, appUserId: req.user!.userId }, { name: body.name, host: body.host, apiKey: body.apiKey });
    return { ok: true };
  }

  @Delete('delete-external-source')
  async deleteExtSource(@Req() req: AuthenticatedRequest, @Query('externalSourceId') id: string) {
    await this.extRepo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('external-source-exists')
  @HttpCode(200)
  async extSourceExists(@Req() req: AuthenticatedRequest, @Body() body: { name: string }) {
    const count = await this.extRepo.count({ where: { appUserId: req.user!.userId, name: body.name } });
    return count > 0;
  }
}
