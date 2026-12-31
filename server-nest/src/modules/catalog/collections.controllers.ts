import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';
import { Headers, PolicyConstants } from '../../common/constants';
import { paginateArray } from '../../common/pagination';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppUserCollection,
  AppUserWantToRead,
  Chapter,
  ReadingList,
  ReadingListItem,
  ReadingListRemapRule,
  Series,
} from '../../infrastructure/database/entities';
import { AccessControlService, AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';

@ApiTags('Collection')
@Controller('api/Collection')
export class CollectionController {
  constructor(
    @InjectRepository(AppUserCollection) private readonly colRepo: Repository<AppUserCollection>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Get()
  async getAll(@Req() req: AuthenticatedRequest, @Query('ownedOnly') ownedOnly?: string) {
    const where = ownedOnly === 'true' ? { appUserId: req.user!.userId } : [{ appUserId: req.user!.userId }, { promoted: true }];
    return this.colRepo.find({ where, order: { title: 'ASC' } });
  }

  @Get('single')
  async getSingle(@Req() req: AuthenticatedRequest, @Query('collectionId') id: string) {
    const colId = Number(id);
    if (!Number.isSafeInteger(colId) || colId <= 0) {
      throw new NotFoundException('Collection not found');
    }
    const col = await this.colRepo.findOne({ where: { id: colId }, relations: { items: true } });
    if (!col || (!col.promoted && col.appUserId !== req.user!.userId && !req.user!.isAdmin)) {
      throw new NotFoundException('Collection not found');
    }
    return col;
  }

  @Get('all-series')
  async allSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const sId = Number(seriesId);
    const cols = await this.colRepo.find({
      where: [{ appUserId: req.user!.userId }, { promoted: true }],
      relations: { items: true },
    });
    return cols.filter((c) => (c.items ?? []).some((s) => s.id === sId));
  }

  @Get('name-exists')
  async nameExists(@Req() req: AuthenticatedRequest, @Query('name') name: string) {
    const norm = normalizeSeriesName(name ?? '');
    const count = await this.colRepo.count({ where: { appUserId: req.user!.userId, normalizedTitle: norm } });
    return count > 0;
  }

  @Post('update')
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: { id?: number; title: string; summary?: string; promoted?: boolean; coverImageLocked?: boolean }) {
    let col = body.id ? await this.colRepo.findOne({ where: { id: body.id } }) : null;
    if (col && col.appUserId !== req.user!.userId && !req.user!.isAdmin) throw new ForbiddenException();
    if (!col) {
      col = this.colRepo.create({
        appUserId: req.user!.userId,
        title: body.title.trim(),
        normalizedTitle: normalizeSeriesName(body.title),
        summary: body.summary ?? '',
        promoted: req.user!.isAdmin ? Boolean(body.promoted) : false,
      });
    } else {
      col.title = body.title.trim();
      col.normalizedTitle = normalizeSeriesName(body.title);
      if (typeof body.summary === 'string') col.summary = body.summary;
      if (typeof body.promoted === 'boolean' && req.user!.isAdmin) col.promoted = body.promoted;
      if (typeof body.coverImageLocked === 'boolean') col.coverImageLocked = body.coverImageLocked;
    }
    return this.colRepo.save(col);
  }

  @Post('update-series')
  @HttpCode(200)
  async updateSeries(@Req() req: AuthenticatedRequest, @Body() body: { tag: { id?: number; title: string }; seriesIdsToAdd?: number[]; seriesIdsToRemove?: number[] }) {
    let col = body.tag.id ? await this.colRepo.findOne({ where: { id: body.tag.id }, relations: { items: true } }) : null;
    if (!col) {
      col = await this.colRepo.save(
        this.colRepo.create({
          appUserId: req.user!.userId,
          title: body.tag.title.trim(),
          normalizedTitle: normalizeSeriesName(body.tag.title),
          items: [],
        }),
      );
    } else if (col.appUserId !== req.user!.userId && !req.user!.isAdmin) {
      throw new ForbiddenException();
    }
    const existingIds = new Set((col.items ?? []).map((s) => s.id));
    for (const sId of body.seriesIdsToAdd ?? []) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user)) existingIds.add(sId);
    }
    for (const sId of body.seriesIdsToRemove ?? []) existingIds.delete(sId);
    col.items = existingIds.size ? await this.seriesRepo.find({ where: { id: In([...existingIds]) } }) : [];
    return this.colRepo.save(col);
  }

  @Post('update-for-series')
  @HttpCode(200)
  async updateForSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; tags: Array<{ id?: number; title: string }> }) {
    const s = await this.seriesRepo.findOne({ where: { id: body.seriesId } });
    if (!s || !(await this.accessControl.hasAccessToSeries(req.user!.userId, s.id, req.user))) throw new ForbiddenException();
    for (const t of body.tags ?? []) {
      await this.updateSeries(req, { tag: t, seriesIdsToAdd: [s.id] });
    }
    return { ok: true };
  }

  @Post('promote-multiple')
  @RequireRoles(PolicyConstants.AdminRole, PolicyConstants.PromoteRole)
  @HttpCode(200)
  async promoteMultiple(@Body() body: { collectionIds: number[]; promoted: boolean }) {
    if (body.collectionIds?.length) await this.colRepo.update({ id: In(body.collectionIds) }, { promoted: Boolean(body.promoted) });
    return { ok: true };
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('collectionId') id: string) {
    const col = await this.colRepo.findOne({ where: { id: Number(id) } });
    if (!col) return { ok: true };
    if (col.appUserId !== req.user!.userId && !req.user!.isAdmin) throw new ForbiddenException();
    await this.colRepo.delete({ id: col.id });
    return { ok: true };
  }

  @Post('delete-multiple')
  @HttpCode(200)
  async deleteMultiple(@Req() req: AuthenticatedRequest, @Body() body: { collectionIds: number[] }) {
    for (const id of body.collectionIds ?? []) await this.remove(req, String(id));
    return { ok: true };
  }

  @Get('mal-stacks') malStacks() { return []; }
  @Post('import-stack') @HttpCode(200) importStack() { return { ok: false, message: 'External provider not configured' }; }
}

@ApiTags('ReadingList')
@Controller('api/ReadingList')
export class ReadingListController {
  constructor(
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    @InjectRepository(ReadingListItem) private readonly itemRepo: Repository<ReadingListItem>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    private readonly accessControl: AccessControlService,
  ) {}

  private toReadingListDto(rl: ReadingList) {
    return {
      ...rl,
      ownedUserName: '',
      tags: (rl as any).tags ?? [],
      items: (rl as any).items ?? [],
      writers: [],
      coverArtists: [],
      publishers: [],
      characters: [],
      pencillers: [],
      inkers: [],
      imprints: [],
      colorists: [],
      letterers: [],
      editors: [],
      translators: [],
      teams: [],
      locations: [],
      itemCount: (rl as any).items?.length ?? 0,
      coverImage: rl.coverImageFileId ? `readinglist-${rl.id}` : null,
    };
  }

  @Post('lists')
  @HttpCode(200)
  async getLists(@Req() req: AuthenticatedRequest, @Query('includePromoted') includePromoted = 'true') {
    const where = includePromoted === 'true' ? [{ appUserId: req.user!.userId }, { promoted: true }] : { appUserId: req.user!.userId };
    const rows = await this.rlRepo.find({ where, order: { title: 'ASC' } });
    return rows.map((r) => this.toReadingListDto(r));
  }

  @Post('all')
  @HttpCode(200)
  async getAll(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.getLists(req, 'true');
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Get()
  async getOne(@Req() req: AuthenticatedRequest, @Query('readingListId') id: string) {
    const rlId = Number(id);
    if (!Number.isSafeInteger(rlId) || rlId <= 0) throw new NotFoundException();
    const rl = await this.rlRepo.findOne({ where: { id: rlId } });
    if (!rl || (!rl.promoted && rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new NotFoundException();
    return this.toReadingListDto(rl);
  }

  @Get('info') async info(@Req() req: AuthenticatedRequest, @Query('readingListId') id: string) { return this.getOne(req, id); }
  @Get('name-exists')
  async nameExists(@Req() req: AuthenticatedRequest, @Query('name') name: string) {
    return (await this.rlRepo.count({ where: { appUserId: req.user!.userId, normalizedTitle: normalizeSeriesName(name ?? '') } })) > 0;
  }

  @Get('items')
  async getItems(@Req() req: AuthenticatedRequest, @Query('readingListId') id: string) {
    const rl = await this.getOne(req, id);
    const items = await this.itemRepo.find({
      where: { readingListId: rl.id },
      relations: { chapter: { volume: { series: { library: true } } } },
      order: { order: 'ASC' },
    });
    const allowedItems = [];
    for (const item of items) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, item.seriesId, req.user)) {
        allowedItems.push(item);
      }
    }
    const itemSeries = allowedItems.map((i) => i.chapter?.volume?.series).filter((s): s is Series => Boolean(s));
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, itemSeries, { isAdmin: req.user!.isAdmin });
    const allowed = allowedItems.map((item) => {
      const ch = item.chapter;
      const vol = ch?.volume;
      const ser = vol?.series;
      const eff = ser ? effMap.get(ser.id) : undefined;
      return {
        id: item.id,
        order: item.order,
        chapterId: item.chapterId,
        volumeId: item.volumeId,
        seriesId: item.seriesId,
        seriesName: ser?.name ?? '',
        seriesSortName: ser?.sortName ?? ser?.name ?? '',
        seriesFormat: ser?.format ?? 0,
        libraryId: eff?.libraryId ?? 0,
        libraryType: eff?.libraryType ?? 0,
        libraryName: eff?.libraryName ?? '',
        chapterNumber: ch?.range ?? '',
        volumeNumber: vol?.name ?? '',
        title: ch?.titleName || ch?.range || '',
        summary: ch?.summary ?? '',
        releaseDate: ch?.releaseDate ?? '',
        pages: ch?.pages ?? 0,
        pagesTotal: ch?.pages ?? 0,
        pagesRead: 0,
        chapter: ch
          ? {
              id: ch.id,
              range: ch.range,
              titleName: ch.titleName ?? '',
              minNumber: ch.minNumber,
              maxNumber: ch.maxNumber,
              sortOrder: ch.sortOrder,
              pages: ch.pages,
              isSpecial: ch.isSpecial,
              releaseDate: ch.releaseDate,
              summary: ch.summary ?? '',
            }
          : null,
        volume: vol
          ? {
              id: vol.id,
              name: vol.name,
              minNumber: vol.minNumber,
              maxNumber: vol.maxNumber,
              seriesId: vol.seriesId,
            }
          : null,
      };
    });
    return allowed;
  }

  @Post('create')
  async create(@Req() req: AuthenticatedRequest, @Body() body: { title: string; summary?: string }) {
    return this.rlRepo.save(
      this.rlRepo.create({
        appUserId: req.user!.userId,
        title: body.title.trim(),
        normalizedTitle: normalizeSeriesName(body.title),
        summary: body.summary ?? '',
      }),
    );
  }

  @Post('update')
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; title?: string; summary?: string; promoted?: boolean }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    if (body.title) {
      rl.title = body.title.trim();
      rl.normalizedTitle = normalizeSeriesName(body.title);
    }
    if (typeof body.summary === 'string') rl.summary = body.summary;
    if (typeof body.promoted === 'boolean' && req.user!.isAdmin) rl.promoted = body.promoted;
    return this.rlRepo.save(rl);
  }

  @Post('update-by-chapter')
  @HttpCode(200)
  async addByChapter(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; chapterId: number }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    const ch = await this.chapterRepo.findOne({ where: { id: Number(body.chapterId) }, relations: { volume: true } });
    if (!ch || !(await this.accessControl.hasAccessToChapter(req.user!.userId, ch.id, req.user))) throw new ForbiddenException();
    const maxOrder = await this.itemRepo.count({ where: { readingListId: rl.id } });
    return this.itemRepo.save(
      this.itemRepo.create({
        readingListId: rl.id,
        chapterId: ch.id,
        volumeId: ch.volumeId,
        seriesId: ch.volume.seriesId,
        order: maxOrder,
      }),
    );
  }

  @Post('update-by-volume')
  @HttpCode(200)
  async updateByVolume(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; volumeId: number }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    const chapters = await this.chapterRepo.find({ where: { volumeId: Number(body.volumeId) }, relations: { volume: true } });
    for (const ch of chapters) {
      if (await this.accessControl.hasAccessToChapter(req.user!.userId, ch.id, req.user)) {
        const order = await this.itemRepo.count({ where: { readingListId: rl.id } });
        await this.itemRepo.save(this.itemRepo.create({ readingListId: rl.id, chapterId: ch.id, volumeId: ch.volumeId, seriesId: ch.volume.seriesId, order }));
      }
    }
    return { ok: true };
  }

  @Post('update-by-series')
  @HttpCode(200)
  async updateBySeries(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; seriesId: number }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, Number(body.seriesId), req.user))) throw new ForbiddenException();
    const chapters = await this.chapterRepo.find({ where: { volume: { seriesId: Number(body.seriesId) } }, relations: { volume: true } });
    for (const ch of chapters) {
      const order = await this.itemRepo.count({ where: { readingListId: rl.id } });
      await this.itemRepo.save(this.itemRepo.create({ readingListId: rl.id, chapterId: ch.id, volumeId: ch.volumeId, seriesId: ch.volume.seriesId, order }));
    }
    return { ok: true };
  }

  @Post('update-by-multiple')
  @HttpCode(200)
  async updateByMultiple(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; seriesId?: number; volumeIds?: number[]; chapterIds?: number[] }) {
    for (const vid of body.volumeIds ?? []) await this.updateByVolume(req, { readingListId: body.readingListId, volumeId: vid });
    for (const cid of body.chapterIds ?? []) await this.addByChapter(req, { readingListId: body.readingListId, chapterId: cid });
    return { ok: true };
  }

  @Post('update-by-multiple-series')
  @HttpCode(200)
  async updateByMultipleSeries(@Req() req: AuthenticatedRequest, @Body() body: { readingListId: number; seriesIds: number[] }) {
    for (const sId of body.seriesIds ?? []) await this.updateBySeries(req, { readingListId: body.readingListId, seriesId: sId });
    return { ok: true };
  }

  @Post('update-position')
  @HttpCode(200)
  async updatePosition(@Req() req: AuthenticatedRequest, @Body() body: { readingListItemId: number; readingListId: number; toPosition: number }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    await this.itemRepo.update({ id: Number(body.readingListItemId), readingListId: rl.id }, { order: Number(body.toPosition) });
    return { ok: true };
  }

  @Post('delete-item')
  @HttpCode(200)
  async deleteItem(@Req() req: AuthenticatedRequest, @Body() body: { readingListItemId: number; readingListId: number }) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(body.readingListId) } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    await this.itemRepo.delete({ id: Number(body.readingListItemId), readingListId: rl.id });
    return { ok: true };
  }

  @Post('promote-multiple')
  @RequireRoles(PolicyConstants.AdminRole, PolicyConstants.PromoteRole)
  @HttpCode(200)
  async promoteMultiple(@Body() body: { readingListIds: number[]; promoted: boolean }) {
    if (body.readingListIds?.length) await this.rlRepo.update({ id: In(body.readingListIds) }, { promoted: Boolean(body.promoted) });
    return { ok: true };
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('readingListId') id: string) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(id) } });
    if (!rl) return { ok: true };
    if (rl.appUserId !== req.user!.userId && !req.user!.isAdmin) throw new ForbiddenException();
    await this.rlRepo.delete({ id: rl.id });
    return { ok: true };
  }

  @Post('delete-multiple')
  @HttpCode(200)
  async deleteMultiple(@Req() req: AuthenticatedRequest, @Body() body: { readingListIds: number[] }) {
    for (const id of body.readingListIds ?? []) await this.remove(req, String(id));
    return { ok: true };
  }

  @Get('lists-for-series')
  async listsForSeries(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('seriesId') seriesId: string,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const sId = Number(seriesId);
    const items = await this.itemRepo.find({ where: { seriesId: sId }, relations: { readingList: true } });
    const seen = new Set<number>();
    const rows = items
      .filter((i) => i.readingList && (i.readingList.promoted || i.readingList.appUserId === req.user!.userId || req.user!.isAdmin))
      .filter((i) => (seen.has(i.readingListId) ? false : (seen.add(i.readingListId), true)))
      .map((i) => this.toReadingListDto(i.readingList));
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Get('lists-for-chapter')
  async listsForChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const cId = Number(chapterId);
    const items = await this.itemRepo.find({ where: { chapterId: cId }, relations: { readingList: true } });
    const seen = new Set<number>();
    return items
      .filter((i) => i.readingList && (i.readingList.promoted || i.readingList.appUserId === req.user!.userId || req.user!.isAdmin))
      .filter((i) => (seen.has(i.readingListId) ? false : (seen.add(i.readingListId), true)))
      .map((i) => i.readingList);
  }

  @Get('next-chapter')
  async nextChapter(@Req() req: AuthenticatedRequest, @Query('currentChapterId') chId: string, @Query('readingListId') rlId: string) {
    await this.getOne(req, rlId);
    const items = await this.itemRepo.find({ where: { readingListId: Number(rlId) }, order: { order: 'ASC' } });
    const idx = items.findIndex((i) => i.chapterId === Number(chId));
    return idx >= 0 && idx + 1 < items.length ? items[idx + 1].chapterId : -1;
  }

  @Get('prev-chapter')
  async prevChapter(@Req() req: AuthenticatedRequest, @Query('currentChapterId') chId: string, @Query('readingListId') rlId: string) {
    await this.getOne(req, rlId);
    const items = await this.itemRepo.find({ where: { readingListId: Number(rlId) }, order: { order: 'ASC' } });
    const idx = items.findIndex((i) => i.chapterId === Number(chId));
    return idx > 0 ? items[idx - 1].chapterId : -1;
  }

  @Get('people') async people() { return []; }
  @Get('all-people')
  async allPeople() {
    return {
      writers: [],
      coverArtists: [],
      publishers: [],
      characters: [],
      pencillers: [],
      inkers: [],
      imprints: [],
      colorists: [],
      letterers: [],
      editors: [],
      translators: [],
      teams: [],
      locations: [],
      writerLocked: false,
      coverArtistLocked: false,
      publisherLocked: false,
      characterLocked: false,
      pencillerLocked: false,
      inkerLocked: false,
      imprintLocked: false,
      coloristLocked: false,
      lettererLocked: false,
      editorLocked: false,
      translatorLocked: false,
      teamLocked: false,
      locationLocked: false,
    };
  }
  @Post('remove-read') @HttpCode(200) removeRead() { return { ok: true }; }
  @Post('regenerate-cover') @HttpCode(200) regenerateCover() { return { ok: true }; }
  @Post('export-as-cbl')
  @HttpCode(200)
  async exportCbl(@Req() req: AuthenticatedRequest, @Query('readingListId') rlId: string) {
    const rl = await this.getOne(req, rlId);
    const items = await this.getItems(req, rlId);
    const books = items
      .map((it) => `    <Book Series="${String(it.seriesName).replace(/"/g, '&quot;')}" Number="${String(it.chapterNumber).replace(/"/g, '&quot;')}" Volume="${String(it.volumeNumber).replace(/"/g, '&quot;')}" />`)
      .join('\n');
    return `<?xml version="1.0" encoding="utf-8"?>\n<ReadingList>\n  <Name>${String(rl.title).replace(/</g, '&lt;')}</Name>\n  <Books>\n${books}\n  </Books>\n</ReadingList>`;
  }
}

@ApiTags('WantToRead')
@Controller('api/want-to-read')
export class WantToReadController {
  constructor(
    @InjectRepository(AppUserWantToRead) private readonly wtrRepo: Repository<AppUserWantToRead>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly accessControl: AccessControlService,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  @Get()
  async exists(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return (await this.wtrRepo.count({ where: { appUserId: req.user!.userId, seriesId: Number(seriesId) } })) > 0;
  }

  @Post('v2')
  @HttpCode(200)
  async getAll(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const page = Math.max(1, Number(pageNumber) || 1);
    const size = Math.max(1, Number(pageSize) || 20);
    const rows = await this.wtrRepo.find({ where: { appUserId: req.user!.userId }, relations: { series: true } });
    const allowed = [];
    for (const r of rows) {
      if (r.series && (await this.accessControl.hasAccessToSeries(req.user!.userId, r.seriesId, req.user))) {
        allowed.push(r.series);
      }
    }
    const totalPages = Math.max(1, Math.ceil(allowed.length / size));
    res.setHeader(
      Headers.Pagination,
      JSON.stringify({ currentPage: page, itemsPerPage: size, totalItems: allowed.length, totalPages }),
    );
    res.setHeader('Access-Control-Expose-Headers', `${Headers.Pagination}, ${Headers.ContentDisposition}`);
    return allowed.slice((page - 1) * size, page * size);
  }

  @Post('add-series')
  @HttpCode(200)
  async addSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    for (const sId of body.seriesIds ?? []) {
      const id = Number(sId);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) continue;
      const exists = await this.wtrRepo.findOne({ where: { appUserId: req.user!.userId, seriesId: id } });
      if (!exists) {
        await this.wtrRepo.save(
          this.wtrRepo.create({
            appUserId: req.user!.userId,
            seriesId: id,
            createdUtc: new Date().toISOString(),
          }),
        );
        const s = await this.seriesRepo.findOne({ where: { id }, select: { id: true, libraryId: true } });
        if (s) this.analytics.trackWantToReadDelta(s.id, s.libraryId, 1);
      }
    }
    return { ok: true };
  }

  @Post('remove-series')
  @HttpCode(200)
  async removeSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    const ids = (body.seriesIds ?? []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    if (ids.length) {
      const existing = await this.wtrRepo.find({
        where: { appUserId: req.user!.userId, seriesId: In(ids) },
        relations: { series: true },
      });
      await this.wtrRepo.delete({ appUserId: req.user!.userId, seriesId: In(ids) });
      for (const row of existing) {
        if (row.series) {
          this.analytics.trackWantToReadDelta(row.seriesId, row.series.libraryId, -1);
        }
      }
    }
    return { ok: true };
  }
}

@ApiTags('Cbl')
@Controller('api/Cbl')
export class CblController {
  constructor(
    @InjectRepository(ReadingListRemapRule) private readonly ruleRepo: Repository<ReadingListRemapRule>,
  ) {}

  @Get('remap-rules')
  async getRules(@Req() req: AuthenticatedRequest) {
    return this.ruleRepo.find({ where: [{ appUserId: req.user!.userId }, { isGlobal: true }] });
  }

  @Get('remap-rules/all')
  @RequireRoles(PolicyConstants.AdminRole)
  async getAllRules() {
    return this.ruleRepo.find();
  }

  @Post('remap-rules')
  async createRule(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.ruleRepo.save(
      this.ruleRepo.create({
        appUserId: req.user!.userId,
        cblSeriesName: body.cblSeriesName,
        normalizedCblSeriesName: normalizeSeriesName(body.cblSeriesName ?? ''),
        seriesId: Number(body.seriesId),
        volumeId: body.volumeId ?? null,
        chapterId: body.chapterId ?? null,
        isGlobal: req.user!.isAdmin ? Boolean(body.isGlobal) : false,
      }),
    );
  }

  @Post('remap-rules/:id')
  @HttpCode(200)
  async updateRule(@Param('id', ParseIntPipe) id: number, @Body() body: Record<string, any>) {
    await this.ruleRepo.update({ id }, { seriesId: body.seriesId, volumeId: body.volumeId ?? null, chapterId: body.chapterId ?? null });
    return { ok: true };
  }

  @Delete('remap-rules/:id')
  async deleteRule(@Param('id', ParseIntPipe) id: number) {
    await this.ruleRepo.delete({ id });
    return { ok: true };
  }

  @Post('remap-rules/:id/promote') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) async promote(@Param('id', ParseIntPipe) id: number) {
    await this.ruleRepo.update({ id }, { isGlobal: true });
    return { ok: true };
  }
  @Post('remap-rules/:id/demote') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) async demote(@Param('id', ParseIntPipe) id: number) {
    await this.ruleRepo.update({ id }, { isGlobal: false });
    return { ok: true };
  }
  @Get('browse') browse() { return []; }
  @Post('upload-cbl-file') @HttpCode(200) upload() { return { success: 0, results: [] }; }
  @Post('file-import') @HttpCode(200) fileImport() { return { success: 0, results: [] }; }
  @Post('repo-import') @HttpCode(200) repoImport() { return { success: 0, results: [] }; }
  @Post('finalize-import') @HttpCode(200) finalize() { return { success: 0, results: [] }; }
  @Post('re-validate') @HttpCode(200) revalidate() { return { success: 0, results: [] }; }
  @Post('sync') @HttpCode(200) sync() { return { ok: true }; }
}
