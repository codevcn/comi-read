import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { PolicyConstants } from '../../common/constants';
import { paginateArray } from '../../common/pagination';
import { AgeRating, PersonRole, PublicationStatus } from '../../common/enums';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppUserChapterRating,
  AppUserRating,
  Genre,
  Person,
  ReadingListTag,
  SeriesMetadata,
  Tag,
} from '../../infrastructure/database/entities';
import { AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';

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

@ApiTags('Person')
@Controller('api/Person')
export class PersonController {
  constructor(@InjectRepository(Person) private readonly personRepo: Repository<Person>) {}

  @Get()
  async getByName(@Query('name') name: string) {
    const norm = normalizeSeriesName(name ?? '');
    const p = await this.personRepo.findOne({ where: { normalizedName: norm }, relations: { aliases: true } });
    if (!p) throw new NotFoundException('Person not found');
    return p;
  }

  @Post('all')
  @HttpCode(200)
  async getAll(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.personRepo.find({ order: { name: 'ASC' } });
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Get('search')
  async search(@Query('query') query = '') {
    const q = query.trim().toLowerCase();
    return (await this.personRepo.find()).filter((p) => p.name.toLowerCase().includes(q));
  }

  @Get('roles')
  getRoles() {
    return Object.entries(PersonRole)
      .filter(([, v]) => typeof v === 'number')
      .map(([name, role]) => ({ name, role }));
  }

  @Get('series-known-for') async knownFor() { return []; }
  @Get('chapters-by-role') async chaptersByRole() { return []; }
  @Get('coversdb-image') coversDbImage() { return null; }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async update(@Body() body: { id: number; name?: string; description?: string; coverImageLocked?: boolean }) {
    const p = await this.personRepo.findOne({ where: { id: Number(body.id) } });
    if (!p) throw new NotFoundException('Person not found');
    if (body.name) {
      p.name = body.name.trim();
      p.normalizedName = normalizeSeriesName(p.name);
    }
    if (typeof body.description === 'string') p.description = body.description;
    if (typeof body.coverImageLocked === 'boolean') p.coverImageLocked = body.coverImageLocked;
    return this.personRepo.save(p);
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
  ) {}

  @Post('series')
  @HttpCode(200)
  async rateSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; userRating: number }) {
    let r = await this.seriesRatingRepo.findOne({ where: { appUserId: req.user!.userId, seriesId: body.seriesId } });
    if (!r) r = this.seriesRatingRepo.create({ appUserId: req.user!.userId, seriesId: body.seriesId });
    r.rating = body.userRating;
    r.hasBeenRated = true;
    await this.seriesRatingRepo.save(r);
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
  async overallSeries(@Query('seriesId') seriesId: string) {
    const rows = await this.seriesRatingRepo.find({ where: { seriesId: Number(seriesId), hasBeenRated: true } });
    const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : 0;
    return { averageRating: avg, count: rows.length };
  }

  @Get('overall-chapter')
  async overallChapter(@Query('chapterId') chapterId: string) {
    const rows = await this.chapterRatingRepo.find({ where: { chapterId: Number(chapterId), hasBeenRated: true } });
    const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : 0;
    return { averageRating: avg, count: rows.length };
  }
}

@ApiTags('Review')
@Controller('api/Review')
export class ReviewController {
  constructor(
    @InjectRepository(AppUserRating) private readonly seriesRatingRepo: Repository<AppUserRating>,
    @InjectRepository(AppUserChapterRating) private readonly chapterRatingRepo: Repository<AppUserChapterRating>,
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
      relations: { appUser: true, series: true },
    });
    const q = (filterQuery ?? '').trim().toLowerCase();
    const minRating = rating !== undefined ? Number(rating) : 0;
    return rows
      .filter((r) => Boolean(r.review))
      .filter((r) => !q || (r.review ?? '').toLowerCase().includes(q) || (r.series?.name ?? '').toLowerCase().includes(q))
      .filter((r) => !Number.isFinite(minRating) || minRating <= 0 || r.rating >= minRating)
      .map((r) => ({
        id: r.id,
        seriesId: r.seriesId,
        chapterId: null,
        libraryId: r.series?.libraryId ?? 0,
        username: r.appUser?.userName ?? '',
        body: r.review ?? '',
        rating: r.rating,
        score: r.rating,
        series: r.series,
        createdUtc: r.createdUtc
          ? (r.createdUtc.includes('T') ? r.createdUtc : `${r.createdUtc.replace(' ', 'T')}Z`)
          : new Date().toISOString(),
        writers: [],
        isExternal: false,
      }));
  }

  @Get('my-series')
  async mySeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return this.seriesRatingRepo.findOne({ where: { appUserId: req.user!.userId, seriesId: Number(seriesId) } });
  }
}
