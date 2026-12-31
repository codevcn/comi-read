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
import { PolicyConstants } from '../../common/constants';
import { paginateArray } from '../../common/pagination';
import { MangaFormat } from '../../common/enums';
import { isSafeArchiveEntryName } from '../../common/path-safety';
import {
  AppUserAnnotation,
  Chapter,
  EpubFont,
} from '../../infrastructure/database/entities';
import { ArchiveService } from '../../infrastructure/media/archive.service';
import { AccessControlService, AuthenticatedRequest, RequireRoles } from '../auth/auth.guards';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';

function sanitizeBookHtml(html: string): string {
  // Strip active scripts/event handlers for safe EPUB rendering
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

@ApiTags('Book')
@Controller('api/Book')
export class BookController {
  constructor(
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    private readonly archive: ArchiveService,
    private readonly accessControl: AccessControlService,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  private async resolveEpub(user: AuthenticatedRequest['user'], chapterId: number) {
    if (!(await this.accessControl.hasAccessToChapter(user!.userId, chapterId, user))) {
      throw new ForbiddenException('Access denied');
    }
    const ch = await this.chapterRepo.findOne({ where: { id: chapterId }, relations: { files: true, volume: { series: true } } });
    const file = (ch?.files ?? []).find((f) => f.format === MangaFormat.Epub);
    if (!ch || !file) throw new NotFoundException('EPUB not found');
    return { ch, file };
  }

  private async resolveReadableBook(user: AuthenticatedRequest['user'], chapterId: number) {
    if (!(await this.accessControl.hasAccessToChapter(user!.userId, chapterId, user))) {
      throw new ForbiddenException('Access denied');
    }
    const ch = await this.chapterRepo.findOne({ where: { id: chapterId }, relations: { files: true, volume: { series: true } } });
    const file = (ch?.files ?? []).find((f) => f.format === MangaFormat.Epub || f.format === MangaFormat.Pdf);
    if (!ch || !file) throw new NotFoundException('Book not found');
    return { ch, file };
  }

  @Get(':chapterId/book-info')
  async bookInfo(@Req() req: AuthenticatedRequest, @Param('chapterId', ParseIntPipe) chapterId: number) {
    const { ch, file } = await this.resolveReadableBook(req.user, chapterId);
    let bookTitle = ch.titleName || ch.title || ch.range;
    let pages = Math.max(1, ch.pages);
    if (file.format === MangaFormat.Epub) {
      const meta = await this.archive.parseEpubMetadata(file.filePath);
      bookTitle = meta.title || bookTitle;
      pages = Math.max(1, meta.pageCount);
    }
    this.analytics.trackChapterOpen(req.user!.userId, ch.volume.seriesId, ch.volume.series.libraryId);
    const eff = await this.accessControl.resolveEffectiveLibraryForSeries(req.user!.userId, ch.volume.series, req.user);
    return {
      bookTitle,
      seriesId: ch.volume.seriesId,
      volumeId: ch.volumeId,
      seriesFormat: ch.volume.series.format,
      seriesName: ch.volume.series.name,
      chapterNumber: ch.range,
      volumeNumber: ch.volume.name,
      libraryId: eff.libraryId,
      pages,
      isSpecial: ch.isSpecial,
      subtitle: ch.titleName ?? '',
      title: bookTitle,
    };
  }

  @Get(':chapterId/chapters')
  async chapters(@Req() req: AuthenticatedRequest, @Param('chapterId', ParseIntPipe) chapterId: number) {
    const { file } = await this.resolveReadableBook(req.user, chapterId);
    if (file.format !== MangaFormat.Epub) return [];
    const meta = await this.archive.parseEpubMetadata(file.filePath);
    if (meta.toc.length > 0) {
      return meta.toc.map((t, idx) => ({ title: t.title, part: t.href, page: idx, children: t.children.map((c, ci) => ({ title: c.title, part: c.href, page: ci })) }));
    }
    return meta.spineItems.map((s, idx) => ({ title: `Section ${idx + 1}`, part: s.href, page: idx, children: [] }));
  }

  @Get(':chapterId/book-page')
  async bookPage(
    @Req() req: AuthenticatedRequest,
    @Param('chapterId', ParseIntPipe) chapterId: number,
    @Query('page') page = '0',
  ) {
    const { file } = await this.resolveEpub(req.user, chapterId);
    const meta = await this.archive.parseEpubMetadata(file.filePath);
    const idx = Math.max(0, Math.min(Number(page) || 0, Math.max(0, meta.spineItems.length - 1)));
    const item = meta.spineItems[idx];
    if (!item) throw new NotFoundException('Book page not found');
    const raw = await this.archive.readEntryBuffer(file.filePath, item.href, 4 * 1024 * 1024);
    return sanitizeBookHtml(raw.toString('utf8'));
  }

  @Get(':chapterId/book-resources')
  async bookResources(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('chapterId', ParseIntPipe) chapterId: number,
    @Query('file') fileName: string,
  ) {
    const { file } = await this.resolveEpub(req.user, chapterId);
    if (!fileName || !isSafeArchiveEntryName(fileName)) {
      throw new BadRequestException('Invalid resource path');
    }
    const buf = await this.archive.readEntryBuffer(file.filePath, fileName, 8 * 1024 * 1024);
    const ext = path.extname(fileName).toLowerCase();
    const ctMap: Record<string, string> = {
      '.css': 'text/css',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
      '.otf': 'font/otf',
    };
    res.setHeader('Content-Type', ctMap[ext] ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }
}

@ApiTags('Annotation')
@Controller('api/Annotation')
export class AnnotationController {
  constructor(
    @InjectRepository(AppUserAnnotation) private readonly repo: Repository<AppUserAnnotation>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Get('all')
  async getForChapter(@Req() req: AuthenticatedRequest, @Query('chapterId') chapterId: string) {
    return this.repo.find({ where: { chapterId: Number(chapterId), appUserId: req.user!.userId } });
  }

  @Get('all-for-series')
  async getForSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    return this.repo.find({ where: { seriesId: Number(seriesId), appUserId: req.user!.userId } });
  }

  @Post('all-filtered')
  @HttpCode(200)
  async getAllFiltered(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.repo.find({ where: { appUserId: req.user!.userId }, order: { createdUtc: 'DESC' } });
    return paginateArray(res, rows, pageNumber, pageSize);
  }

  @Post('create')
  async create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, Number(body.chapterId), req.user))) {
      throw new ForbiddenException('Access denied');
    }
    return this.repo.save(
      this.repo.create({
        appUserId: req.user!.userId,
        libraryId: Number(body.libraryId ?? 0),
        seriesId: Number(body.seriesId ?? 0),
        volumeId: Number(body.volumeId ?? 0),
        chapterId: Number(body.chapterId),
        xPath: String(body.xPath ?? ''),
        endingXPath: String(body.endingXPath ?? ''),
        selectedText: String(body.selectedText ?? ''),
        comment: body.comment ?? null,
        commentHtml: body.commentHtml ?? null,
        selectedSlotIndex: Number(body.selectedSlotIndex ?? 0),
        containsSpoiler: Boolean(body.containsSpoiler),
        pageNumber: Number(body.pageNumber ?? 0),
        chapterTitle: String(body.chapterTitle ?? ''),
        likes: [],
      }),
    );
  }

  @Post('update')
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const existing = await this.repo.findOne({ where: { id: Number(body.id), appUserId: req.user!.userId } });
    if (!existing) throw new NotFoundException();
    if (body.comment !== undefined) existing.comment = body.comment;
    if (body.commentHtml !== undefined) existing.commentHtml = body.commentHtml;
    if (body.selectedSlotIndex !== undefined) existing.selectedSlotIndex = Number(body.selectedSlotIndex);
    if (body.containsSpoiler !== undefined) existing.containsSpoiler = Boolean(body.containsSpoiler);
    existing.lastModifiedUtc = new Date().toISOString();
    return this.repo.save(existing);
  }

  @Post('like')
  @HttpCode(200)
  async like(@Req() req: AuthenticatedRequest, @Body() body: { id?: number } | number[]) {
    const id = Array.isArray(body) ? body[0] : Number(body.id);
    const ann = await this.repo.findOne({ where: { id } });
    if (ann && !ann.likes.includes(req.user!.userId)) {
      ann.likes = [...ann.likes, req.user!.userId];
      await this.repo.save(ann);
    }
    return { ok: true };
  }

  @Post('unlike')
  @HttpCode(200)
  async unlike(@Req() req: AuthenticatedRequest, @Body() body: { id?: number } | number[]) {
    const id = Array.isArray(body) ? body[0] : Number(body.id);
    const ann = await this.repo.findOne({ where: { id } });
    if (ann) {
      ann.likes = ann.likes.filter((u) => u !== req.user!.userId);
      await this.repo.save(ann);
    }
    return { ok: true };
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('annotationId') id: string) {
    await this.repo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('bulk-delete')
  @HttpCode(200)
  async bulkDelete(@Req() req: AuthenticatedRequest, @Body() ids: number[]) {
    if (ids?.length) await this.repo.delete({ id: In(ids), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('export') @HttpCode(200) async exportAll(@Req() req: AuthenticatedRequest) {
    return this.repo.find({ where: { appUserId: req.user!.userId } });
  }
  @Post('export-filter') @HttpCode(200) async exportFilter(@Req() req: AuthenticatedRequest) {
    return this.repo.find({ where: { appUserId: req.user!.userId } });
  }

  @Get(':annotationId')
  async getOne(@Req() req: AuthenticatedRequest, @Param('annotationId', ParseIntPipe) id: number) {
    const ann = await this.repo.findOne({ where: { id, appUserId: req.user!.userId } });
    if (!ann) throw new NotFoundException();
    return ann;
  }
}

@ApiTags('Font')
@Controller('api/Font')
export class FontController {
  constructor(@InjectRepository(EpubFont) private readonly fontRepo: Repository<EpubFont>) {}

  @Get('all')
  async getAll() {
    return this.fontRepo.find({ order: { name: 'ASC' } });
  }

  @Get()
  async getOne(@Query('fontId') fontId: string) {
    return this.fontRepo.findOne({ where: { id: Number(fontId) } });
  }

  @Post('upload')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  upload() {
    throw new BadRequestException('Multipart font upload requires file payload');
  }

  @Post('upload-by-url')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  uploadByUrl() {
    throw new BadRequestException('Remote font fetch disabled by default');
  }

  @Delete()
  @RequireRoles(PolicyConstants.AdminRole)
  async remove(@Query('fontId') id: string) {
    await this.fontRepo.delete({ id: Number(id) });
    return { ok: true };
  }
}
