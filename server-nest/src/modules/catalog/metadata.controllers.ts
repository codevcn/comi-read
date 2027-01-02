import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';
import { PolicyConstants } from '../../common/constants';
import { paginateArray } from '../../common/pagination';
import { AgeRating, PersonRole, PublicationStatus, RatingAuthority, ScrobbleProvider } from '../../common/enums';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppUserChapterRating,
  AppUserProgress,
  AppUserRating,
  Chapter,
  ChapterPeople,
  Genre,
  Person,
  PersonAlias,
  ReadingListTag,
  Series,
  SeriesMetadata,
  SeriesMetadataPeople,
  Tag,
} from '../../infrastructure/database/entities';
import { AccessControlService, AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';
import { toChapterDto } from './catalog.controllers';

@ApiTags('Metadata')
@Controller('api/Metadata')
export class MetadataController {
  constructor(
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(ReadingListTag) private readonly rlTagRepo: Repository<ReadingListTag>,
    @InjectRepository(SeriesMetadata) private readonly metaRepo: Repository<SeriesMetadata>,
  ) {}

  @Get('genres')
  async getGenres() {
    return this.genreRepo.find({ order: { title: 'ASC' } });
  }

  @Post('genres-with-counts')
  @HttpCode(200)
  async getGenresWithCounts(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const genres = await this.genreRepo.find({ relations: { seriesMetadatas: true }, order: { title: 'ASC' } });
    const rows = genres.map((g) => ({ id: g.id, title: g.title, seriesCount: (g.seriesMetadatas ?? []).length }));
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Get('tags')
  async getTags() {
    return this.tagRepo.find({ order: { title: 'ASC' } });
  }

  @Post('tags-with-counts')
  @HttpCode(200)
  async getTagsWithCounts(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const tags = await this.tagRepo.find({ relations: { seriesMetadatas: true }, order: { title: 'ASC' } });
    const rows = tags.map((t) => ({ id: t.id, title: t.title, seriesCount: (t.seriesMetadatas ?? []).length }));
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Get('readinglist-tags')
  async getReadingListTags() {
    return this.rlTagRepo.find({ order: { title: 'ASC' } });
  }

  @Get('age-ratings')
  getAgeRatings() {
    return Object.entries(AgeRating)
      .filter(([, v]) => typeof v === 'number')
      .map(([title, value]) => ({ title, value }));
  }

  @Get('publication-status')
  getPublicationStatus() {
    return Object.entries(PublicationStatus)
      .filter(([, v]) => typeof v === 'number')
      .map(([title, value]) => ({ title, value }));
  }

  @Get('people')
  async getPeople() {
    return this.personRepo.find({ order: { name: 'ASC' } });
  }

  @Get('people-by-role')
  async getPeopleByRole(@Query('role') _role?: string) {
    return this.personRepo.find({ order: { name: 'ASC' } });
  }

  @Get('languages')
  async getLanguages() {
    const metas = await this.metaRepo.find({ select: { language: true } });
    const uniq = [...new Set(metas.map((m) => m.language).filter(Boolean))].sort();
    return uniq.map((isoCode) => ({ isoCode, title: isoCode }));
  }

  @Get('all-languages')
  getAllLanguages() {
    return [
      { isoCode: 'en', title: 'English' },
      { isoCode: 'vi', title: 'Vietnamese' },
      { isoCode: 'ja', title: 'Japanese' },
      { isoCode: 'ko', title: 'Korean' },
      { isoCode: 'zh', title: 'Chinese' },
      { isoCode: 'fr', title: 'French' },
      { isoCode: 'de', title: 'German' },
      { isoCode: 'es', title: 'Spanish' },
    ];
  }

  @Get('all-bcp47-languages')
  getAllBcp47() {
    return this.getAllLanguages();
  }

  @Get('language-title')
  getLanguageTitle(@Query('code') code = 'en') {
    const found = this.getAllLanguages().find((l) => l.isoCode === code);
    return found?.title ?? code;
  }

  @Get('series-detail-plus')
  seriesDetailPlus() {
    return { reviews: [], ratings: [], recommendations: { ownedSeries: [], externalSeries: [] }, series: null };
  }
}

function safeDecodeQuery(value?: string): string {
  const raw = (value ?? '').trim();
  if (!raw) return '';
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw;
  }
}

function parsePositiveId(raw?: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function splitWebLinks(raw?: string | string[] | null): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

@ApiTags('Person')
@Controller('api/Person')
export class PersonController {
  constructor(
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(PersonAlias) private readonly aliasRepo: Repository<PersonAlias>,
    @InjectRepository(SeriesMetadataPeople) private readonly smpRepo: Repository<SeriesMetadataPeople>,
    @InjectRepository(ChapterPeople) private readonly cpRepo: Repository<ChapterPeople>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    private readonly accessControl: AccessControlService,
  ) {}

  private toPersonDto(p: Person, roles?: PersonRole[]) {
    return {
      id: p.id,
      name: p.name,
      description: p.description ?? '',
      aliases: (p.aliases ?? []).map((a) => (typeof a === 'string' ? a : a.alias)).filter(Boolean),
      hasCoverImage: Boolean(p.coverImageFileId),
      coverImageLocked: Boolean(p.coverImageLocked),
      asin: p.asin ?? null,
      aniListId: p.aniListId ?? null,
      malId: p.malId ?? null,
      hardcoverId: p.hardcoverId ?? null,
      webLinks: splitWebLinks(p.webLinks),
      ...(roles !== undefined ? { roles } : {}),
    };
  }

  private async getAuthorizedSeriesIdsForUser(req: AuthenticatedRequest): Promise<Set<number>> {
    const allowedLibs = await this.accessControl.getAccessibleLibraryIds(req.user!.userId, req.user!.isAdmin);
    if (allowedLibs.length === 0) return new Set();
    const seriesIds = await this.accessControl.getSeriesIdsInLibraries(allowedLibs);
    if (seriesIds.length === 0) return new Set();
    const rows = await this.seriesRepo.find({
      where: { id: In(seriesIds) },
      relations: { metadata: true },
    });
    const out = new Set<number>();
    for (const s of rows) {
      if (
        req.user!.isAdmin ||
        this.accessControl.isAgeRatingAllowed(
          s.metadata?.ageRating ?? AgeRating.Unknown,
          req.user!.ageRestriction,
          req.user!.ageRestrictionIncludeUnknowns,
        )
      ) {
        out.add(s.id);
      }
    }
    return out;
  }

  private async getRolesForPerson(personId: number, allowedSeriesIds: Set<number>): Promise<PersonRole[]> {
    if (allowedSeriesIds.size === 0) return [];
    const roleSet = new Set<PersonRole>();
    const [smpRows, cpRows] = await Promise.all([
      this.smpRepo.find({
        where: { personId },
        relations: { seriesMetadata: true },
      }),
      this.cpRepo.find({
        where: { personId },
        relations: { chapter: { volume: true } },
      }),
    ]);
    for (const r of smpRows) {
      if (r.seriesMetadata && allowedSeriesIds.has(r.seriesMetadata.seriesId)) {
        roleSet.add(r.role);
      }
    }
    for (const r of cpRows) {
      const seriesId = r.chapter?.volume?.seriesId;
      if (seriesId && allowedSeriesIds.has(seriesId)) {
        roleSet.add(r.role);
      }
    }
    return [...roleSet].sort((a, b) => a - b);
  }

  private async findPersonByAnyName(rawName: string): Promise<Person | null> {
    const decoded = safeDecodeQuery(rawName);
    if (!decoded) return null;
    const norm = normalizeSeriesName(decoded);

    if (norm) {
      const exact = await this.personRepo.findOne({ where: { normalizedName: norm }, relations: { aliases: true } });
      if (exact) return exact;
    }

    const lowered = decoded.toLowerCase();
    const byLowerName = await this.personRepo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.aliases', 'a')
      .where('LOWER(TRIM(p.name)) = :lowered', { lowered })
      .getOne();
    if (byLowerName) return byLowerName;

    if (norm) {
      const byAliasExact = await this.aliasRepo.findOne({ where: { normalizedAlias: norm } });
      if (byAliasExact) {
        return this.personRepo.findOne({ where: { id: byAliasExact.personId }, relations: { aliases: true } });
      }
    }

    // Resilient fallback for legacy normalizedName values (spaces, unicode variants, etc.)
    const allPeople = await this.personRepo.find({ relations: { aliases: true } });
    return (
      allPeople.find(
        (p) =>
          p.name.trim().toLowerCase() === lowered ||
          (norm !== '' && (normalizeSeriesName(p.name) === norm || normalizeSeriesName(p.normalizedName) === norm)) ||
          (p.aliases ?? []).some(
            (a) =>
              a.alias.trim().toLowerCase() === lowered ||
              (norm !== '' && (normalizeSeriesName(a.alias) === norm || normalizeSeriesName(a.normalizedAlias) === norm)),
          ),
      ) ?? null
    );
  }

  @Get()
  async getByName(@Req() req: AuthenticatedRequest, @Query('name') name: string) {
    const p = await this.findPersonByAnyName(name ?? '');
    if (!p) return null;
    const allowedSeriesIds = await this.getAuthorizedSeriesIdsForUser(req);
    const roles = await this.getRolesForPerson(p.id, allowedSeriesIds);
    return this.toPersonDto(p, roles);
  }

  @Post('all')
  @HttpCode(200)
  async getAll(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.personRepo.find({ relations: { aliases: true }, order: { name: 'ASC' } });
    return paginateArray(
      res,
      rows.map((p) => this.toPersonDto(p)),
      pageNumber,
      pageSize,
    );
  }

  @Get('search')
  async search(@Query('queryString') queryString?: string, @Query('query') query?: string) {
    const raw = (queryString ?? query ?? '').trim();
    const q = raw.toLowerCase();
    const norm = normalizeSeriesName(raw);
    const rows = await this.personRepo.find({ relations: { aliases: true }, order: { name: 'ASC' } });
    return rows
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          (norm !== '' && normalizeSeriesName(p.name).includes(norm)) ||
          (p.aliases ?? []).some((a) => a.alias.toLowerCase().includes(q)),
      )
      .map((p) => this.toPersonDto(p));
  }

  @Get('roles')
  async getRoles(@Req() req: AuthenticatedRequest, @Query('personId') personId?: string) {
    const id = parsePositiveId(personId);
    if (id !== null) {
      const allowedSeriesIds = await this.getAuthorizedSeriesIdsForUser(req);
      return this.getRolesForPerson(id, allowedSeriesIds);
    }
    return Object.entries(PersonRole)
      .filter(([, v]) => typeof v === 'number')
      .map(([name, role]) => ({ name, role }));
  }

  @Get('series-known-for')
  async knownFor(@Req() req: AuthenticatedRequest, @Query('personId') personId: string) {
    const id = parsePositiveId(personId);
    if (id === null) return [];
    const allowedSeriesIds = await this.getAuthorizedSeriesIdsForUser(req);
    if (allowedSeriesIds.size === 0) return [];

    const [smpRows, cpRows] = await Promise.all([
      this.smpRepo.find({ where: { personId: id }, relations: { seriesMetadata: true } }),
      this.cpRepo.find({ where: { personId: id }, relations: { chapter: { volume: true } } }),
    ]);

    const seriesIdSet = new Set<number>();
    for (const r of smpRows) {
      const sid = r.seriesMetadata?.seriesId;
      if (sid && allowedSeriesIds.has(sid)) seriesIdSet.add(sid);
    }
    for (const r of cpRows) {
      const sid = r.chapter?.volume?.seriesId;
      if (sid && allowedSeriesIds.has(sid)) seriesIdSet.add(sid);
    }
    const targetIds = [...seriesIdSet].slice(0, 20);
    if (targetIds.length === 0) return [];

    const [seriesRows, progs] = await Promise.all([
      this.seriesRepo.find({
        where: { id: In(targetIds) },
        relations: { library: true },
        order: { sortName: 'ASC', id: 'ASC' },
      }),
      this.progressRepo.find({ where: { appUserId: req.user!.userId, seriesId: In(targetIds) } }),
    ]);
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, seriesRows, { isAdmin: req.user!.isAdmin });
    const progMap = new Map<number, number>();
    for (const p of progs) {
      progMap.set(p.seriesId, (progMap.get(p.seriesId) ?? 0) + p.pagesRead);
    }
    return seriesRows.map((s) => {
      const eff = effMap.get(s.id);
      return {
        id: s.id,
        name: s.name,
        originalName: s.originalName,
        localizedName: s.localizedName,
        sortName: s.sortName,
        pages: s.pages,
        pagesRead: progMap.get(s.id) ?? 0,
        userRating: 0,
        hasUserRated: false,
        format: s.format,
        created: s.created,
        sortNameLocked: s.sortNameLocked,
        localizedNameLocked: s.localizedNameLocked,
        nameLocked: s.nameLocked,
        coverImageLocked: s.coverImageLocked,
        wordCount: s.wordCount,
        libraryId: eff?.libraryId ?? s.libraryId,
        libraryName: eff?.libraryName ?? s.library?.name ?? '',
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
      };
    });
  }

  @Get('chapters-by-role')
  async chaptersByRole(
    @Req() req: AuthenticatedRequest,
    @Query('personId') personId: string,
    @Query('role') roleRaw: string,
  ) {
    const id = parsePositiveId(personId);
    const role = Number(roleRaw);
    if (id === null || !Number.isInteger(role)) return [];
    const allowedSeriesIds = await this.getAuthorizedSeriesIdsForUser(req);
    if (allowedSeriesIds.size === 0) return [];

    const cpRows = await this.cpRepo.find({
      where: { personId: id, role },
      relations: { chapter: { volume: { series: { library: true } } } },
    });
    const chapterIds = [
      ...new Set(
        cpRows
          .filter((r) => r.chapter?.volume && allowedSeriesIds.has(r.chapter.volume.seriesId))
          .map((r) => r.chapterId),
      ),
    ].slice(0, 20);
    if (chapterIds.length === 0) return [];

    const [chapters, progs] = await Promise.all([
      this.chapterRepo.find({
        where: { id: In(chapterIds) },
        relations: {
          files: true,
          genres: true,
          tags: true,
          people: { person: true },
          volume: { series: { library: true } },
        },
        order: { sortOrder: 'ASC', id: 'ASC' },
      }),
      this.progressRepo.find({ where: { appUserId: req.user!.userId, chapterId: In(chapterIds) } }),
    ]);
    const progMap = new Map(progs.map((p) => [p.chapterId, p.pagesRead]));
    const chSeries = chapters.map((ch) => ch.volume?.series).filter((s): s is Series => Boolean(s));
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, chSeries, { isAdmin: req.user!.isAdmin });
    return chapters.map((ch) => {
      const ser = ch.volume?.series;
      const eff = ser ? effMap.get(ser.id) : undefined;
      return {
        ...toChapterDto(ch, progMap.get(ch.id) ?? 0),
        seriesId: ch.volume?.seriesId ?? 0,
        libraryId: eff?.libraryId ?? 0,
        libraryType: eff?.libraryType ?? 0,
        volumeTitle: ch.volume?.name ?? '',
        seriesName: ser?.name ?? '',
      };
    });
  }

  @Get('coversdb-image') coversDbImage() { return null; }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async update(@Body() body: { id: number; name?: string; description?: string; coverImageLocked?: boolean }) {
    const p = await this.personRepo.findOne({ where: { id: Number(body.id) }, relations: { aliases: true } });
    if (!p) throw new NotFoundException('Person not found');
    if (body.name) {
      p.name = body.name.trim();
      p.normalizedName = normalizeSeriesName(p.name);
    }
    if (typeof body.description === 'string') p.description = body.description;
    if (typeof body.coverImageLocked === 'boolean') p.coverImageLocked = body.coverImageLocked;
    const saved = await this.personRepo.save(p);
    return this.toPersonDto(saved);
  }

  @Post('merge')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async merge() { return { ok: true }; }

  @Post('valid-alias')
  @HttpCode(200)
  validAlias() { return true; }
}

@ApiTags('Rating')
@Controller('api/Rating')
export class RatingController {
  constructor(
    @InjectRepository(AppUserRating) private readonly seriesRatingRepo: Repository<AppUserRating>,
    @InjectRepository(AppUserChapterRating) private readonly chapterRatingRepo: Repository<AppUserChapterRating>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  @Post('series')
  @HttpCode(200)
  async rateSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; userRating: number }) {
    const seriesId = Number(body.seriesId);
    const nextRating = Number(body.userRating);
    let r = await this.seriesRatingRepo.findOne({ where: { appUserId: req.user!.userId, seriesId } });
    const prevHasBeenRated = Boolean(r?.hasBeenRated);
    const prevRating = prevHasBeenRated ? Number(r?.rating ?? 0) : 0;
    const nowIso = new Date().toISOString();
    if (!r) {
      r = this.seriesRatingRepo.create({
        appUserId: req.user!.userId,
        seriesId,
        createdUtc: nowIso,
      });
    }
    r.rating = nextRating;
    r.hasBeenRated = true;
    r.lastModifiedUtc = nowIso;
    await this.seriesRatingRepo.save(r);

    if (Number.isSafeInteger(seriesId) && seriesId > 0 && Number.isFinite(nextRating)) {
      const series = await this.seriesRepo.findOne({ where: { id: seriesId }, select: { id: true, libraryId: true } });
      if (series) {
        this.analytics.trackRatingDelta(series.id, series.libraryId, prevHasBeenRated ? 0 : 1, nextRating - prevRating);
      }
    }
    return { ok: true };
  }

  @Post('chapter')
  @HttpCode(200)
  async rateChapter(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; chapterId: number; userRating: number }) {
    let r = await this.chapterRatingRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: body.chapterId } });
    if (!r) r = this.chapterRatingRepo.create({ appUserId: req.user!.userId, seriesId: body.seriesId, chapterId: body.chapterId });
    r.rating = body.userRating;
    r.hasBeenRated = true;
    await this.chapterRatingRepo.save(r);
    return { ok: true };
  }

  @Get('overall-series')
  async overallSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return {
        averageScore: 0,
        provider: ScrobbleProvider.Kavita,
        authority: RatingAuthority.User,
        providerUrl: null,
      };
    }
    const rows = await this.seriesRatingRepo.find({ where: { seriesId: id, hasBeenRated: true } });
    const otherRows = rows.filter((r) => r.appUserId !== req.user?.userId && Number(r.rating) > 0);
    const averageScore = otherRows.length
      ? Math.round((otherRows.reduce((s, r) => s + Number(r.rating), 0) / otherRows.length) * 20)
      : 0;
    return {
      averageScore,
      provider: ScrobbleProvider.Kavita,
      authority: RatingAuthority.User,
      providerUrl: null,
    };
  }

  @Get('overall-chapter')
  async overallChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const id = Number(chapterId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return {
        averageScore: 0,
        provider: ScrobbleProvider.Kavita,
        authority: RatingAuthority.User,
        providerUrl: null,
      };
    }
    const rows = await this.chapterRatingRepo.find({ where: { chapterId: id, hasBeenRated: true } });
    const otherRows = rows.filter((r) => r.appUserId !== req.user?.userId && Number(r.rating) > 0);
    const averageScore = otherRows.length
      ? Math.round((otherRows.reduce((s, r) => s + Number(r.rating), 0) / otherRows.length) * 20)
      : 0;
    return {
      averageScore,
      provider: ScrobbleProvider.Kavita,
      authority: RatingAuthority.User,
      providerUrl: null,
    };
  }
}

@ApiTags('Review')
@Controller('api/Review')
export class ReviewController {
  constructor(
    @InjectRepository(AppUserRating) private readonly seriesRatingRepo: Repository<AppUserRating>,
    @InjectRepository(AppUserChapterRating) private readonly chapterRatingRepo: Repository<AppUserChapterRating>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Post('series')
  @HttpCode(200)
  async upsertSeriesReview(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; body: string }) {
    let r = await this.seriesRatingRepo.findOne({ where: { appUserId: req.user!.userId, seriesId: body.seriesId } });
    if (!r) r = this.seriesRatingRepo.create({ appUserId: req.user!.userId, seriesId: body.seriesId, createdUtc: new Date().toISOString() });
    r.review = body.body;
    r.lastModifiedUtc = new Date().toISOString();
    await this.seriesRatingRepo.save(r);
    return r;
  }

  @Delete('series')
  async deleteSeriesReview(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    await this.seriesRatingRepo.update({ appUserId: req.user!.userId, seriesId: Number(seriesId) }, { review: null });
    return { ok: true };
  }

  @Post('chapter')
  @HttpCode(200)
  async upsertChapterReview(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; chapterId: number; body: string }) {
    let r = await this.chapterRatingRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: body.chapterId } });
    if (!r) r = this.chapterRatingRepo.create({ appUserId: req.user!.userId, seriesId: body.seriesId, chapterId: body.chapterId });
    r.review = body.body;
    await this.chapterRatingRepo.save(r);
    return r;
  }

  @Delete('chapter')
  async deleteChapterReview(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    await this.chapterRatingRepo.update({ appUserId: req.user!.userId, chapterId: Number(chapterId) }, { review: null });
    return { ok: true };
  }

  @Get('all')
  async all(
    @Req() req: AuthenticatedRequest,
    @Query('seriesId') seriesId?: string,
    @Query('userId') userId?: string,
    @Query('filterQuery') filterQuery?: string,
    @Query('rating') rating?: string,
  ) {
    const parsedUserId = userId ? Number(userId) : NaN;
    const where: Record<string, any> = seriesId
      ? { seriesId: Number(seriesId) }
      : { appUserId: Number.isInteger(parsedUserId) && parsedUserId > 0 ? parsedUserId : req.user!.userId };
    const rows = await this.seriesRatingRepo.find({
      where,
      relations: { appUser: true, series: { library: true } },
    });
    const q = (filterQuery ?? '').trim().toLowerCase();
    const minRating = rating !== undefined ? Number(rating) : 0;
    const filtered = rows
      .filter((r) => Boolean(r.review))
      .filter((r) => !q || (r.review ?? '').toLowerCase().includes(q) || (r.series?.name ?? '').toLowerCase().includes(q))
      .filter((r) => !Number.isFinite(minRating) || minRating <= 0 || r.rating >= minRating);
    const reviewSeries = filtered.map((r) => r.series).filter((s): s is Series => Boolean(s));
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, reviewSeries, { isAdmin: req.user!.isAdmin });
    return filtered.map((r) => {
      const eff = r.series ? effMap.get(r.series.id) : undefined;
      return {
        id: r.id,
        seriesId: r.seriesId,
        chapterId: null,
        libraryId: eff?.libraryId ?? 0,
        username: r.appUser?.userName ?? '',
        body: r.review ?? '',
        rating: r.rating,
        score: r.rating,
        series: r.series ? { ...r.series, libraryId: eff?.libraryId ?? 0 } : r.series,
        createdUtc: r.createdUtc
          ? (r.createdUtc.includes('T') ? r.createdUtc : `${r.createdUtc.replace(' ', 'T')}Z`)
          : new Date().toISOString(),
        writers: [],
        isExternal: false,
      };
    });
  }

  @Get('my-series')
  async mySeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return this.seriesRatingRepo.findOne({ where: { appUserId: req.user!.userId, seriesId: Number(seriesId) } });
  }
}
