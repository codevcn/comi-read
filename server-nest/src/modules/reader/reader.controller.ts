import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import { In, Repository } from 'typeorm';
import { MessageFactory } from '../../common/constants';
import { ImageKind, ImageOrigin, MangaFormat } from '../../common/enums';
import { naturalCompare } from '../../common/path-safety';
import {
  AppUserBookmark,
  AppUserProgress,
  AppUserTableOfContent,
  Chapter,
  ImageFile,
  MangaFile,
  Series,
  Volume,
} from '../../infrastructure/database/entities';
import { ArchiveService } from '../../infrastructure/media/archive.service';
import { ImageService } from '../../infrastructure/media/image.service';
import { SignalRService } from '../../infrastructure/realtime/signalr.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AccessControlService, AuthenticatedRequest } from '../auth/auth.guards';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';

const MAX_DIMENSION_FILES = 500;
const MAX_ARCHIVE_DIMENSIONS = 300;
const MAX_CHAPTER_DIMENSION_CACHE = 50;

interface ReaderPageDimension {
  pageNumber: number;
  width: number;
  height: number;
  fileName: string;
  isWide: boolean;
}
type PageFile = Pick<MangaFile, 'filePath' | 'format' | 'pages'>;

@ApiTags('Reader')
@Controller('api/Reader')
export class ReaderController {
  constructor(
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    @InjectRepository(AppUserBookmark) private readonly bookmarkRepo: Repository<AppUserBookmark>,
    @InjectRepository(AppUserTableOfContent) private readonly ptocRepo: Repository<AppUserTableOfContent>,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    private readonly accessControl: AccessControlService,
    private readonly archive: ArchiveService,
    private readonly imageService: ImageService,
    private readonly storage: StorageService,
    private readonly signalR: SignalRService,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  private readonly chapterDimCache = new Map<number, {
    version: string;
    dimensions: Promise<ReaderPageDimension[]>;
  }>();

  private async assertChapterAccess(user: AuthenticatedRequest['user'], chapterId: number) {
    if (!(await this.accessControl.hasAccessToChapter(user!.userId, chapterId, user))) {
      throw new ForbiddenException('Access denied');
    }
  }

  private async resolveChapterWithFiles(user: AuthenticatedRequest['user'], chapterId: number) {
    await this.assertChapterAccess(user, chapterId);
    const chapter = await this.chapterRepo.findOne({
      where: { id: chapterId },
      relations: { volume: { series: true }, files: true },
    });
    if (!chapter) throw new NotFoundException('Chapter not found');
    const files = [...(chapter.files ?? [])].sort((a, b) => naturalCompare(a.filePath, b.filePath));
    return { chapter, files };
  }

  private async resolveImagePage(user: AuthenticatedRequest['user'], chapterId: number, pageIndex: number) {
    await this.assertChapterAccess(user, chapterId);
    const files = await this.fileRepo.find({
      where: { chapterId },
      select: { filePath: true, format: true, pages: true },
    });
    files.sort((a, b) => naturalCompare(a.filePath, b.filePath));
    return this.resolvePageFileAndIndex(files, pageIndex);
  }

  private async resolvePageFileAndIndex<T extends PageFile>(
    files: T[],
    pageIndex: number,
  ): Promise<{ file: T; localPage: number } | null> {
    if (pageIndex < 0) return null;
    let cursor = 0;
    for (const f of files) {
      const count = f.format === MangaFormat.Image ? 1 : f.pages || (await this.archive.getNumberOfPages(f.filePath));
      if (pageIndex < cursor + count) {
        return { file: f, localPage: pageIndex - cursor };
      }
      cursor += count;
    }
    return null;
  }

  private computeDoublePairs(dimensions: ReaderPageDimension[]): Record<number, number> {
    const pairs: Record<number, number> = {};
    if (dimensions.length === 0) return pairs;
    let pairStart = true;
    let previousPage = dimensions[0];
    pairs[previousPage.pageNumber] = previousPage.pageNumber;
    for (let i = 1; i < dimensions.length; i++) {
      const dim = dimensions[i];
      if (dim.isWide) {
        pairs[dim.pageNumber] = dim.pageNumber;
        pairStart = true;
      } else if (previousPage.isWide || previousPage.pageNumber === 0 || previousPage.pageNumber + 1 !== dim.pageNumber) {
        pairs[dim.pageNumber] = dim.pageNumber;
        pairStart = true;
      } else {
        pairs[dim.pageNumber] = pairStart ? dim.pageNumber - 1 : dim.pageNumber;
        pairStart = !pairStart;
      }
      previousPage = dim;
    }
    return pairs;
  }

  private async getChapterPageDimensions(chapterId: number, files: MangaFile[]): Promise<ReaderPageDimension[]> {
    const sampled = files.slice(0, MAX_DIMENSION_FILES);
    const version = JSON.stringify(await Promise.all(sampled.map(async file => [
      file.id, file.filePath, file.format, file.pages,
      await this.archive.getReaderFileVersion(file.filePath).catch(() => null),
    ])));
    const cached = this.chapterDimCache.get(chapterId);
    if (cached?.version === version) {
      this.chapterDimCache.delete(chapterId);
      this.chapterDimCache.set(chapterId, cached);
      return cached.dimensions;
    }
    if (!cached && this.chapterDimCache.size >= MAX_CHAPTER_DIMENSION_CACHE) {
      this.chapterDimCache.delete(this.chapterDimCache.keys().next().value!);
    }
    const result = { version, dimensions: this.readChapterPageDimensions(sampled).then(({ dimensions, complete }) => {
      if (!complete && this.chapterDimCache.get(chapterId) === result) this.chapterDimCache.delete(chapterId);
      return dimensions;
    }) };
    this.chapterDimCache.set(chapterId, result);
    return result.dimensions;
  }

  private async readChapterPageDimensions(files: MangaFile[]) {
    const dimensions: ReaderPageDimension[] = [];
    let page = 0;
    let complete = true;
    const append = async (pageNumber: number, fileName: string, image: Buffer | string | null) => {
      const { width, height } = image === null
        ? { width: 0, height: 0 }
        : await this.imageService.getImageDimensions(image).catch(() => ({ width: 0, height: 0 }));
      if (!width || !height) complete = false;
      dimensions.push({ pageNumber, width, height, fileName, isWide: width > height });
    };
    for (const file of files) {
      if (file.format === MangaFormat.Image) {
        await append(page++, file.fileName, file.filePath);
        continue;
      }
      let filePages = file.pages;
      if (file.format === MangaFormat.Archive) {
        try {
          let localPage = 0;
          const limit = Math.min(MAX_ARCHIVE_DIMENSIONS, file.pages || MAX_ARCHIVE_DIMENSIONS);
          const count = await this.archive.inspectReaderArchivePages(file.filePath, limit,
            (entryName, buffer) => append(page + localPage++, entryName, buffer));
          filePages ||= count;
        } catch {
          complete = false;
        }
      }
      // Follow the same file boundaries as resolvePageFileAndIndex, even when only a
      // subset of this archive has dimension data.
      page += filePages;
    }
    return { dimensions, complete };
  }

  @Get('chapter-info')
  async getChapterInfo(
    @Req() req: AuthenticatedRequest,
    @Query('chapterId') chapterId: string,
    @Query('includeDimensions') includeDimensions?: string,
  ) {
    const id = Number(chapterId);
    const { chapter, files } = await this.resolveChapterWithFiles(req.user, id);
    const series = chapter.volume.series;
    const needsDimensions = includeDimensions === 'true' && files.length > 0
      && series.format !== MangaFormat.Epub && series.format !== MangaFormat.Pdf;
    const [progress, pageDimensions, eff] = await Promise.all([
      this.progressRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: chapter.id } }),
      needsDimensions ? this.getChapterPageDimensions(id, files) : [],
      this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, series, req.user),
    ]);

    const doublePairs = this.computeDoublePairs(pageDimensions);
    this.analytics.trackChapterOpen(req.user!.userId, series.id, series.libraryId);

    return {
      chapterNumber: chapter.range,
      volumeNumber: chapter.volume.name,
      volumeId: chapter.volumeId,
      seriesName: series.name,
      seriesFormat: series.format,
      seriesId: series.id,
      libraryId: eff.libraryId,
      libraryType: eff.libraryType,
      chapterTitle: chapter.titleName || chapter.title || chapter.range,
      pages: chapter.pages,
      fileName: files[0]?.fileName ?? '',
      isSpecial: chapter.isSpecial,
      subtitle: chapter.titleName ?? '',
      title: chapter.title ?? chapter.range,
      seriesTotalPages: series.pages ?? chapter.pages,
      seriesTotalPagesRead: progress?.pagesRead ?? 0,
      pagesRead: progress?.pagesRead ?? 0,
      pageDimensions,
      doublePairs,
    };
  }

  @Get('file-dimensions')
  async getFileDimensions(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const { files } = await this.resolveChapterWithFiles(req.user, Number(chapterId));
    const dims: Array<{ pageNumber: number; width: number; height: number; fileName: string; isWide: boolean }> = [];
    let page = 0;
    for (const f of files) {
      if (f.format === MangaFormat.Image) {
        try {
          const buf = await fsp.readFile(f.filePath);
          const d = await this.imageService.getImageDimensions(buf);
          dims.push({ pageNumber: page, width: d.width, height: d.height, fileName: f.fileName, isWide: d.width > d.height });
        } catch {
          dims.push({ pageNumber: page, width: 0, height: 0, fileName: f.fileName, isWide: false });
        }
        page++;
      } else if (f.format === MangaFormat.Archive) {
        const entries = await this.archive.listImagePages(f.filePath);
        for (const e of entries) {
          dims.push({ pageNumber: page, width: 0, height: 0, fileName: e, isWide: false });
          page++;
        }
      }
    }
    return dims;
  }

  @Get('image')
  async getImage(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('chapterId') chapterId: string,
    @Query('page') page: string,
    @Query('extractPdf') _extractPdf?: string,
  ) {
    const id = Number(chapterId);
    const pageIndex = Number(page);
    if (!Number.isInteger(id) || !Number.isInteger(pageIndex) || pageIndex < 0) {
      throw new BadRequestException('Invalid chapterId or page');
    }
    const target = await this.resolveImagePage(req.user, id, pageIndex);
    if (!target) {
      throw new NotFoundException('Page not found');
    }

    const pageData = await this.archive.getPageBuffer(target.file.filePath, target.localPage);
    if (!pageData) {
      throw new NotFoundException('Page image could not be extracted');
    }

    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(pageData.entryName));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(pageData.buffer);
  }

  @Get('thumbnail')
  async getThumbnail(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('chapterId') chapterId: string,
    @Query('page') page: string,
  ) {
    const target = await this.resolveImagePage(req.user, Number(chapterId), Number(page));
    if (!target) throw new NotFoundException('Page not found');
    const pageData = await this.archive.getPageBuffer(target.file.filePath, target.localPage);
    if (!pageData) throw new NotFoundException('Thumbnail unavailable');
    const thumb = await this.imageService.encodeImage(pageData.buffer, 1 /* WEBP */, {
      maxWidth: 320,
      maxHeight: 480,
      quality: 75,
    });
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(thumb);
  }

  @Get('pdf')
  async getPdf(
    @Req() req: Request & AuthenticatedRequest,
    @Res() res: Response,
    @Query('chapterId') chapterId: string,
  ) {
    const { files } = await this.resolveChapterWithFiles(req.user, Number(chapterId));
    const pdfFile = files.find((f) => f.format === MangaFormat.Pdf);
    if (!pdfFile) throw new NotFoundException('PDF file not found');

    const stat = await fsp.stat(pdfFile.filePath);
    const range = req.headers.range;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=600');

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Number(m[2]) : stat.size - 1;
        if (start >= stat.size || end >= stat.size || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(pdfFile.filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(stat.size));
    fs.createReadStream(pdfFile.filePath).pipe(res);
  }

  private async getOrderedChaptersForSeries(seriesId: number): Promise<Chapter[]> {
    const volumes = await this.volumeRepo.find({
      where: { seriesId },
      relations: { chapters: true },
    });
    const ordered: Chapter[] = [];
    for (const v of volumes.sort((a, b) => a.minNumber - b.minNumber)) {
      const chs = [...(v.chapters ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.minNumber - b.minNumber);
      ordered.push(...chs);
    }
    return ordered;
  }

  @Get('next-chapter')
  async getNextChapter(
    @Req() req: AuthenticatedRequest,
    @Query('seriesId') seriesId: string,
    @Query('volumeId') _volumeId: string,
    @Query('currentChapterId') currentChapterId: string,
  ) {
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const chapters = await this.getOrderedChaptersForSeries(sId);
    const idx = chapters.findIndex((c) => c.id === Number(currentChapterId));
    return idx >= 0 && idx + 1 < chapters.length ? chapters[idx + 1].id : -1;
  }

  @Get('prev-chapter')
  async getPrevChapter(
    @Req() req: AuthenticatedRequest,
    @Query('seriesId') seriesId: string,
    @Query('volumeId') _volumeId: string,
    @Query('currentChapterId') currentChapterId: string,
  ) {
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const chapters = await this.getOrderedChaptersForSeries(sId);
    const idx = chapters.findIndex((c) => c.id === Number(currentChapterId));
    return idx > 0 ? chapters[idx - 1].id : -1;
  }

  @Get('continue-point')
  async getContinuePoint(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const chapters = await this.getOrderedChaptersForSeries(sId);
    if (chapters.length === 0) throw new NotFoundException('No chapters');
    const progs = await this.progressRepo.find({
      where: { appUserId: req.user!.userId, seriesId: sId },
    });
    const byCh = new Map(progs.map((p) => [p.chapterId, p]));
    // First partially read or unread chapter
    const next =
      chapters.find((c) => (byCh.get(c.id)?.pagesRead ?? 0) < c.pages) ?? chapters[0];
    return {
      id: next.id,
      range: next.range,
      title: next.title ?? next.range,
      pages: next.pages,
      pagesRead: byCh.get(next.id)?.pagesRead ?? 0,
      volumeId: next.volumeId,
      isSpecial: next.isSpecial,
    };
  }

  @Get('get-progress')
  async getProgress(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    const id = Number(chapterId);
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const p = await this.progressRepo.findOne({
      where: { appUserId: req.user!.userId, chapterId: id },
    });
    if (!p) {
      return {
        volumeId: 0,
        chapterId: id,
        pageNum: 0,
        seriesId: 0,
        libraryId: 0,
        bookScrollId: null,
        lastModifiedUtc: null,
      };
    }
    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(
      req.user!.userId,
      { id: p.seriesId, libraryId: p.libraryId },
      req.user,
    );
    return {
      volumeId: p.volumeId,
      chapterId: p.chapterId,
      pageNum: p.pagesRead,
      seriesId: p.seriesId,
      libraryId: eff.libraryId,
      bookScrollId: p.bookScrollId,
      lastModifiedUtc: p.lastModifiedUtc,
    };
  }

  @Get('has-progress')
  async hasProgress(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const count = await this.progressRepo.count({
      where: { appUserId: req.user!.userId, seriesId: Number(seriesId) },
    });
    return count > 0;
  }

  @Get('first-progress-date')
  async firstProgressDate(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('userId') userId?: string,
  ) {
    const targetId = req.user!.isAdmin && userId ? Number(userId) : req.user!.userId;
    const p = await this.progressRepo.findOne({
      where: { appUserId: targetId },
      order: { createdUtc: 'ASC' },
    });
    res.status(200).type('application/json').send(JSON.stringify(p?.createdUtc ?? null));
  }

  @Post('progress')
  @HttpCode(200)
  async saveProgress(
    @Req() req: AuthenticatedRequest,
    @Body() body: {
      volumeId?: number;
      chapterId: number;
      pageNum: number;
      seriesId?: number;
      libraryId?: number;
      bookScrollId?: string | null;
    },
  ) {
    const chapterId = Number(body.chapterId);
    const { chapter } = await this.resolveChapterWithFiles(req.user, chapterId);
    const clampedPage = Math.max(0, Math.min(Number(body.pageNum ?? 0), Math.max(0, chapter.pages)));
    const nowIso = new Date().toISOString();

    let prog = await this.progressRepo.findOne({
      where: { appUserId: req.user!.userId, chapterId: chapter.id },
    });
    const prevPagesRead = prog?.pagesRead ?? 0;
    const wasCompleted = chapter.pages > 0 && prevPagesRead >= chapter.pages;
    if (!prog) {
      prog = this.progressRepo.create({
        appUserId: req.user!.userId,
        chapterId: chapter.id,
        volumeId: chapter.volumeId,
        seriesId: chapter.volume.seriesId,
        libraryId: chapter.volume.series.libraryId,
        pagesRead: clampedPage,
        bookScrollId: body.bookScrollId ?? null,
        created: nowIso,
        createdUtc: nowIso,
        lastModified: nowIso,
        lastModifiedUtc: nowIso,
      });
    } else {
      prog.pagesRead = clampedPage;
      if (body.bookScrollId !== undefined) prog.bookScrollId = body.bookScrollId;
      prog.lastModified = nowIso;
      prog.lastModifiedUtc = nowIso;
    }
    await this.progressRepo.save(prog);
    const deltaPages = Math.max(0, clampedPage - prevPagesRead);
    const newlyCompleted = chapter.pages > 0 && !wasCompleted && clampedPage >= chapter.pages;
    this.analytics.trackPagesRead(
      req.user!.userId,
      chapter.volume.seriesId,
      chapter.volume.series.libraryId,
      deltaPages,
      newlyCompleted,
    );

    this.signalR.sendMessageToUser(
      MessageFactory.UserProgressUpdate,
      {
        name: MessageFactory.UserProgressUpdate,
        body: {
          userId: req.user!.userId,
          username: req.user!.username,
          seriesId: chapter.volume.seriesId,
          volumeId: chapter.volumeId,
          chapterId: chapter.id,
          pagesRead: clampedPage,
        },
      },
      req.user!.userId,
    );
    return { ok: true };
  }

  private async setChapterReadState(user: AuthenticatedRequest['user'], chapterId: number, read: boolean) {
    const { chapter } = await this.resolveChapterWithFiles(user, chapterId);
    if (!read) {
      await this.progressRepo.delete({ appUserId: user!.userId, chapterId: chapter.id });
      return;
    }
    const nowIso = new Date().toISOString();
    let prog = await this.progressRepo.findOne({ where: { appUserId: user!.userId, chapterId: chapter.id } });
    const prevPagesRead = prog?.pagesRead ?? 0;
    const wasCompleted = chapter.pages > 0 && prevPagesRead >= chapter.pages;
    if (!prog) {
      prog = this.progressRepo.create({
        appUserId: user!.userId,
        chapterId: chapter.id,
        volumeId: chapter.volumeId,
        seriesId: chapter.volume.seriesId,
        libraryId: chapter.volume.series.libraryId,
        pagesRead: chapter.pages,
        created: nowIso,
        createdUtc: nowIso,
        lastModified: nowIso,
        lastModifiedUtc: nowIso,
      });
    } else {
      prog.pagesRead = chapter.pages;
      prog.lastModified = nowIso;
      prog.lastModifiedUtc = nowIso;
    }
    await this.progressRepo.save(prog);
    const deltaPages = Math.max(0, chapter.pages - prevPagesRead);
    const newlyCompleted = chapter.pages > 0 && !wasCompleted;
    this.analytics.trackPagesRead(
      user!.userId,
      chapter.volume.seriesId,
      chapter.volume.series.libraryId,
      deltaPages,
      newlyCompleted,
    );
  }

  @Post('mark-chapter-read')
  @HttpCode(200)
  async markChapterRead(@Req() req: AuthenticatedRequest, @Body() body: { seriesId?: number; chapterId: number }) {
    await this.setChapterReadState(req.user, Number(body.chapterId), true);
    return { ok: true };
  }

  @Post('mark-volume-read')
  @HttpCode(200)
  async markVolumeRead(@Req() req: AuthenticatedRequest, @Body() body: { volumeId: number }) {
    const vol = await this.volumeRepo.findOne({ where: { id: Number(body.volumeId) }, relations: { chapters: true } });
    if (!vol || !(await this.accessControl.hasAccessToSeries(req.user!.userId, vol.seriesId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    for (const ch of vol.chapters ?? []) {
      await this.setChapterReadState(req.user, ch.id, true);
    }
    return { ok: true };
  }

  @Post('mark-volume-unread')
  @HttpCode(200)
  async markVolumeUnread(@Req() req: AuthenticatedRequest, @Body() body: { volumeId: number }) {
    const vol = await this.volumeRepo.findOne({ where: { id: Number(body.volumeId) }, relations: { chapters: true } });
    if (!vol || !(await this.accessControl.hasAccessToSeries(req.user!.userId, vol.seriesId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    for (const ch of vol.chapters ?? []) {
      await this.setChapterReadState(req.user, ch.id, false);
    }
    return { ok: true };
  }

  @Post('mark-read')
  @HttpCode(200)
  async markRead(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number }) {
    const sId = Number(body.seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const chapters = await this.getOrderedChaptersForSeries(sId);
    for (const ch of chapters) await this.setChapterReadState(req.user, ch.id, true);
    return { ok: true };
  }

  @Post('mark-unread')
  @HttpCode(200)
  async markUnread(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number }) {
    const sId = Number(body.seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    await this.progressRepo.delete({ appUserId: req.user!.userId, seriesId: sId });
    return { ok: true };
  }

  @Post('mark-multiple-read')
  @HttpCode(200)
  async markMultipleRead(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; volumeIds?: number[]; chapterIds?: number[] }) {
    for (const cid of body.chapterIds ?? []) await this.setChapterReadState(req.user, cid, true);
    for (const vid of body.volumeIds ?? []) {
      const vol = await this.volumeRepo.findOne({ where: { id: vid }, relations: { chapters: true } });
      if (vol) for (const c of vol.chapters ?? []) await this.setChapterReadState(req.user, c.id, true);
    }
    return { ok: true };
  }

  @Post('mark-multiple-unread')
  @HttpCode(200)
  async markMultipleUnread(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number; volumeIds?: number[]; chapterIds?: number[] }) {
    for (const cid of body.chapterIds ?? []) await this.setChapterReadState(req.user, cid, false);
    for (const vid of body.volumeIds ?? []) {
      const vol = await this.volumeRepo.findOne({ where: { id: vid }, relations: { chapters: true } });
      if (vol) for (const c of vol.chapters ?? []) await this.setChapterReadState(req.user, c.id, false);
    }
    return { ok: true };
  }

  @Post('mark-multiple-series-read')
  @HttpCode(200)
  async markMultipleSeriesRead(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    for (const sId of body.seriesIds ?? []) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user)) {
        const chapters = await this.getOrderedChaptersForSeries(sId);
        for (const ch of chapters) await this.setChapterReadState(req.user, ch.id, true);
      }
    }
    return { ok: true };
  }

  @Post('mark-multiple-series-unread')
  @HttpCode(200)
  async markMultipleSeriesUnread(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    for (const sId of body.seriesIds ?? []) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user)) {
        await this.progressRepo.delete({ appUserId: req.user!.userId, seriesId: sId });
      }
    }
    return { ok: true };
  }

  // Bookmarks
  @Post('bookmark')
  @HttpCode(200)
  async createBookmark(
    @Req() req: AuthenticatedRequest,
    @Body() body: { chapterId: number; volumeId?: number; seriesId?: number; page: number; imageOffset?: number; xPath?: string },
  ) {
    this.accessControl.assertBookmarkAllowed(req.user!);
    const { chapter, files } = await this.resolveChapterWithFiles(req.user, Number(body.chapterId));
    const pageNum = Math.max(0, Number(body.page ?? 0));
    const fileName = `${req.user!.userId}_s${chapter.volume.seriesId}_c${chapter.id}_p${pageNum}.png`;

    let imageFileId: number | null = null;
    try {
      const target = await this.resolvePageFileAndIndex(files, pageNum);
      if (target) {
        const pageData = await this.archive.getPageBuffer(target.file.filePath, target.localPage);
        if (pageData) {
          const outPath = this.storage.resolveBookmarkPath(fileName);
          await this.storage.writeFileAtomic(outPath, pageData.buffer);
          const img = await this.imageFileRepo.save(
            this.imageFileRepo.create({
              fileName,
              kind: ImageKind.Bookmark,
              key: `${req.user!.userId}-${chapter.id}-${pageNum}`,
              origin: ImageOrigin.Scan,
            }),
          );
          imageFileId = img.id;
        }
      }
    } catch {
      // Non-fatal if bookmark snapshot cannot be written
    }

    const existing = await this.bookmarkRepo.findOne({
      where: { appUserId: req.user!.userId, chapterId: chapter.id, page: pageNum },
    });
    if (existing) {
      existing.imageOffset = body.imageOffset ?? 0;
      existing.xPath = body.xPath ?? null;
      existing.fileName = fileName;
      if (imageFileId) existing.imageFileId = imageFileId;
      return this.bookmarkRepo.save(existing);
    }
    return this.bookmarkRepo.save(
      this.bookmarkRepo.create({
        appUserId: req.user!.userId,
        seriesId: chapter.volume.seriesId,
        volumeId: chapter.volumeId,
        chapterId: chapter.id,
        page: pageNum,
        imageOffset: body.imageOffset ?? 0,
        fileName,
        imageFileId,
        xPath: body.xPath ?? null,
      }),
    );
  }

  @Post('unbookmark')
  @HttpCode(200)
  async removeBookmark(@Req() req: AuthenticatedRequest, @Body() body: { chapterId: number; page: number }) {
    const existing = await this.bookmarkRepo.findOne({
      where: { appUserId: req.user!.userId, chapterId: Number(body.chapterId), page: Number(body.page) },
    });
    if (existing) {
      if (existing.fileName) {
        try {
          await this.storage.removeIfExists(this.storage.resolveBookmarkPath(existing.fileName));
        } catch {
          // ignore
        }
      }
      await this.bookmarkRepo.delete({ id: existing.id });
    }
    return { ok: true };
  }

  @Get('chapter-bookmarks')
  async getChapterBookmarks(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    return this.bookmarkRepo.find({ where: { appUserId: req.user!.userId, chapterId: Number(chapterId) } });
  }

  @Get('volume-bookmarks')
  async getVolumeBookmarks(@Req() req: AuthenticatedRequest, @Query('volumeId') volumeId: string) {
    return this.bookmarkRepo.find({ where: { appUserId: req.user!.userId, volumeId: Number(volumeId) } });
  }

  @Get('series-bookmarks')
  async getSeriesBookmarks(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return this.bookmarkRepo.find({ where: { appUserId: req.user!.userId, seriesId: Number(seriesId) } });
  }

  @Post('all-bookmarks')
  @HttpCode(200)
  async allBookmarks(@Req() req: AuthenticatedRequest) {
    const bookmarks = await this.bookmarkRepo.find({
      where: { appUserId: req.user!.userId },
      relations: { series: { library: true } },
      order: { createdUtc: 'DESC' },
    });
    const bmSeries = bookmarks.map((b) => b.series).filter((s): s is Series => Boolean(s));
    const effMap = await this.accessControl.resolveEffectiveLibraryMap(req.user!.userId, bmSeries, { isAdmin: req.user!.isAdmin });
    return bookmarks.map((b) => ({
      ...b,
      seriesName: b.series?.name ?? '',
      libraryId: (b.series ? effMap.get(b.series.id)?.libraryId : undefined) ?? 0,
    }));
  }

  @Post('remove-bookmarks')
  @HttpCode(200)
  async removeBookmarksForSeries(@Req() req: AuthenticatedRequest, @Body() body: { seriesId: number }) {
    await this.bookmarkRepo.delete({ appUserId: req.user!.userId, seriesId: Number(body.seriesId) });
    return { ok: true };
  }

  @Post('bulk-remove-bookmarks')
  @HttpCode(200)
  async bulkRemoveBookmarks(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[] }) {
    if (body.seriesIds?.length) {
      await this.bookmarkRepo.delete({ appUserId: req.user!.userId, seriesId: In(body.seriesIds) });
    }
    return { ok: true };
  }

  @Get('bookmark-image')
  async getBookmarkImage(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('chapterId') chapterId: string,
    @Query('page') page: string,
    @Query('seriesId') seriesId?: string,
  ) {
    const appUserId = req.user!.userId;
    const pageIndex = Number(page);
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) throw new NotFoundException('Bookmark not found');

    let bm: AppUserBookmark | null;
    if (chapterId === undefined && seriesId !== undefined) {
      const id = Number(seriesId);
      if (!Number.isSafeInteger(id) || id < 1 || !(await this.accessControl.hasAccessToSeries(appUserId, id, req.user))) {
        throw new NotFoundException('Bookmark not found');
      }
      const [bookmark] = await this.bookmarkRepo.find({
        where: { appUserId, seriesId: id },
        order: { chapterId: 'ASC', page: 'ASC', id: 'ASC' },
        skip: pageIndex,
        take: 1,
      });
      bm = bookmark ?? null;
    } else {
      bm = await this.bookmarkRepo.findOne({
        where: { appUserId, chapterId: Number(chapterId), page: pageIndex },
      });
    }
    if (!bm || !bm.fileName) throw new NotFoundException('Bookmark not found');
    const p = this.storage.resolveBookmarkPath(bm.fileName);
    const buf = await fsp.readFile(p);
    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(p));
    res.send(buf);
  }

  @Get('bookmark-info')
  async getBookmarkInfo(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const s = await this.seriesRepo.findOne({ where: { id: Number(seriesId) } });
    if (!s || !(await this.accessControl.hasAccessToSeries(req.user!.userId, s.id, req.user))) {
      throw new NotFoundException('Series not found');
    }
    const pages = await this.bookmarkRepo.count({ where: { appUserId: req.user!.userId, seriesId: s.id } });
    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, s, req.user);
    return { seriesName: s.name, seriesFormat: s.format, seriesId: s.id, libraryId: eff.libraryId, libraryType: eff.libraryType, pages, pageDimensions: [], doublePairs: {} };
  }

  // Personal Table of Contents (PTOC)
  @Get('ptoc')
  async getPtoc(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    return this.ptocRepo.find({ where: { appUserId: req.user!.userId, chapterId: Number(chapterId) } });
  }

  @Post('create-ptoc')
  @HttpCode(200)
  async createPtoc(@Req() req: AuthenticatedRequest, @Body() body: { chapterId: number; pageNumber: number; title: string; bookScrollId?: string }) {
    const { chapter } = await this.resolveChapterWithFiles(req.user, Number(body.chapterId));
    return this.ptocRepo.save(
      this.ptocRepo.create({
        appUserId: req.user!.userId,
        chapterId: chapter.id,
        volumeId: chapter.volumeId,
        seriesId: chapter.volume.seriesId,
        libraryId: chapter.volume.series.libraryId,
        pageNumber: body.pageNumber,
        title: body.title,
        bookScrollId: body.bookScrollId ?? null,
      }),
    );
  }

  @Delete('ptoc')
  async deletePtoc(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string, @Query('pageNum') pageNum: string, @Query('title') title: string) {
    await this.ptocRepo.delete({
      appUserId: req.user!.userId,
      chapterId: Number(chapterId),
      pageNumber: Number(pageNum),
      title,
    });
    return { ok: true };
  }

  @Get('time-left')
  async getTimeLeft(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const s = await this.seriesRepo.findOne({ where: { id: Number(seriesId) } });
    if (!s || !(await this.accessControl.hasAccessToSeries(req.user!.userId, s.id, req.user))) {
      throw new NotFoundException('Series not found');
    }
    const progs = await this.progressRepo.find({ where: { appUserId: req.user!.userId, seriesId: s.id } });
    const read = progs.reduce((acc, p) => acc + p.pagesRead, 0);
    const remaining = Math.max(0, s.pages - read);
    const hours = Math.round((remaining * 0.5) / 60 * 10) / 10;
    return { minHours: Math.floor(hours), maxHours: Math.ceil(hours), avgHours: hours };
  }

  @Get('time-left-for-chapter')
  async getTimeLeftForChapter(@Req() req: AuthenticatedRequest, @Query('seriesId') _seriesId: string, @Query('chapterId') chapterId: string) {
    const { chapter } = await this.resolveChapterWithFiles(req.user, Number(chapterId));
    const p = await this.progressRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: chapter.id } });
    const remaining = Math.max(0, chapter.pages - (p?.pagesRead ?? 0));
    const hours = Math.round((remaining * 0.5) / 60 * 10) / 10;
    return { minHours: Math.floor(hours), maxHours: Math.ceil(hours), avgHours: hours };
  }

  private toRereadChapter(libraryId: number, series: Series, chapter: Chapter) {
    return {
      libraryId,
      seriesId: series.id,
      volumeId: chapter.volumeId,
      chapterId: chapter.id,
      label: chapter.titleName || chapter.title || chapter.range,
      format: series.format,
    };
  }

  private async buildRereadPrompt(
    userId: number,
    series: Series,
    chapters: Chapter[],
    fullReread: boolean,
    reqUser?: AuthenticatedRequest['user'],
  ) {
    if (chapters.length === 0) {
      throw new NotFoundException('No chapters found');
    }
    const progs = await this.progressRepo.find({
      where: { appUserId: userId, seriesId: series.id },
    });
    const byCh = new Map(progs.map((p) => [p.chapterId, p]));
    const firstChapter = chapters[0];
    const continueChapter =
      chapters.find((c) => (byCh.get(c.id)?.pagesRead ?? 0) < c.pages) ?? firstChapter;
    const allRead = chapters.every((c) => c.pages > 0 && (byCh.get(c.id)?.pagesRead ?? 0) >= c.pages);

    let latestMs = 0;
    for (const c of chapters) {
      const p = byCh.get(c.id);
      if (p?.lastModifiedUtc) {
        const ms = Date.parse(p.lastModifiedUtc);
        if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
      }
    }
    const daysSinceLastRead = latestMs > 0 ? Math.max(0, Math.floor((Date.now() - latestMs) / 86_400_000)) : 0;

    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(userId, series, reqUser);
    return {
      shouldPrompt: allRead,
      timePrompt: false,
      fullReread,
      daysSinceLastRead,
      chapterOnContinue: this.toRereadChapter(eff.libraryId, series, continueChapter),
      chapterOnReread: this.toRereadChapter(eff.libraryId, series, firstChapter),
    };
  }

  @Get('prompt-reread/series')
  async promptRereadSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const series = await this.seriesRepo.findOne({ where: { id: sId }, relations: { library: true } });
    if (!series) throw new NotFoundException('Series not found');
    const chapters = await this.getOrderedChaptersForSeries(sId);
    return this.buildRereadPrompt(req.user!.userId, series, chapters, true, req.user);
  }

  @Get('prompt-reread/volume')
  async promptRereadVolume(
    @Req() req: AuthenticatedRequest,
    @Query('seriesId') seriesId: string,
    @Query('volumeId') volumeId: string,
  ) {
    const vId = Number(volumeId);
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, vId, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const vol = await this.volumeRepo.findOne({
      where: { id: vId },
      relations: { series: { library: true }, chapters: true },
    });
    if (!vol || !vol.series) throw new NotFoundException('Volume not found');
    if (seriesId && vol.seriesId !== Number(seriesId)) {
      throw new NotFoundException('Volume does not belong to series');
    }
    const chapters = [...(vol.chapters ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.minNumber - b.minNumber);
    return this.buildRereadPrompt(req.user!.userId, vol.series, chapters, true, req.user);
  }

  @Get('prompt-reread/chapter')
  async promptRereadChapter(
    @Req() req: AuthenticatedRequest,
    @Query('chapterId') chapterId: string,
  ) {
    const { chapter } = await this.resolveChapterWithFiles(req.user, Number(chapterId));
    return this.buildRereadPrompt(req.user!.userId, chapter.volume.series, [chapter], false, req.user);
  }
}
