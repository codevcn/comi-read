import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  Body,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import archiver from 'archiver';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { resolveContainedPath, sanitizeFileName } from '../../common/path-safety';
import {
  AppUser,
  AppUserBookmark,
  AppUserCollection,
  Chapter,
  ImageFile,
  Library,
  MangaFile,
  Person,
  ReadingList,
  Series,
  Volume,
} from '../../infrastructure/database/entities';
import { ImageService } from '../../infrastructure/media/image.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AccessControlService, AuthenticatedRequest } from '../auth/auth.guards';

@ApiTags('Image')
@Controller('api/Image')
export class ImageController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(AppUserCollection) private readonly collectionRepo: Repository<AppUserCollection>,
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    @InjectRepository(AppUserBookmark) private readonly bookmarkRepo: Repository<AppUserBookmark>,
    private readonly accessControl: AccessControlService,
    private readonly storage: StorageService,
    private readonly imageService: ImageService,
  ) {}

  private async serveCover(res: Response, imageFileId?: number | null): Promise<void> {
    if (!imageFileId) throw new NotFoundException('Cover not found');
    const img = await this.imageFileRepo.findOne({ where: { id: imageFileId } });
    if (!img) throw new NotFoundException('Cover not found');
    const filePath = this.storage.resolveCoverPath(img.fileName);
    const buf = await fsp.readFile(filePath);
    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(filePath));
    res.setHeader('Cache-Control', 'private, no-cache');
    res.send(buf);
  }

  @Get('series-cover')
  async seriesCover(
    @Req() req: AuthenticatedRequest, @Res() res: Response,
    @Query('seriesId') seriesId: string, @Query('width') width?: string,
  ) {
    const series = await this.accessControl.findAccessibleSeries(req.user!.userId, Number(seriesId), req.user);
    if (!series) throw new ForbiddenException('Access denied');
    const variant = width === '160' ? 160 : width === '320' ? 320 : undefined;
    if (width !== undefined && variant === undefined) throw new BadRequestException('Unsupported cover width');
    if (!series.coverImageFileId) throw new NotFoundException('Cover not found');
    const image = await this.imageFileRepo.findOneBy({ id: series.coverImageFileId });
    if (!image) throw new NotFoundException('Cover not found');
    const source = this.storage.resolveCoverPath(image.fileName);
    const stat = await fsp.stat(source).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') throw new NotFoundException('Cover not found');
      throw err;
    });

    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', `W/"cover-${image.id}-${stat.mtimeMs}-${stat.size}-${variant ?? 'original'}"`);
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    const target = variant
      ? await this.imageService.getSeriesCardThumbnail(image.id, source, stat.mtime, variant)
      : source;
    res.sendFile(target, { cacheControl: false, lastModified: false });
  }

  @Get('volume-cover')
  async volumeCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('volumeId') volumeId: string) {
    const id = Number(volumeId);
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const v = await this.volumeRepo.findOne({ where: { id } });
    await this.serveCover(res, v?.coverImageFileId);
  }

  @Get('chapter-cover')
  async chapterCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('chapterId') chapterId: string) {
    const id = Number(chapterId);
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const c = await this.chapterRepo.findOne({ where: { id } });
    await this.serveCover(res, c?.coverImageFileId);
  }

  @Get('library-cover')
  async libraryCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    if (!(await this.accessControl.hasAccessToLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('Access denied');
    }
    const l = await this.libraryRepo.findOne({ where: { id } });
    await this.serveCover(res, l?.coverImageFileId);
  }

  @Get('collection-cover')
  async collectionCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('collectionTagId') idRaw: string) {
    const col = await this.collectionRepo.findOne({ where: { id: Number(idRaw) } });
    if (!col || (!col.promoted && col.appUserId !== req.user!.userId && !req.user!.isAdmin)) {
      throw new ForbiddenException('Access denied');
    }
    await this.serveCover(res, col.coverImageFileId);
  }

  @Get('readinglist-cover')
  async readingListCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('readingListId') idRaw: string) {
    const rl = await this.rlRepo.findOne({ where: { id: Number(idRaw) } });
    if (!rl || (!rl.promoted && rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) {
      throw new ForbiddenException('Access denied');
    }
    await this.serveCover(res, rl.coverImageFileId);
  }

  @Get('person-cover')
  async personCover(@Res() res: Response, @Query('name') name?: string, @Query('personId') personId?: string) {
    const p = personId
      ? await this.personRepo.findOne({ where: { id: Number(personId) } })
      : await this.personRepo.findOne({ where: { name: name ?? '' } });
    await this.serveCover(res, p?.coverImageFileId);
  }

  @Get('user-cover')
  async userCover(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('userId') userId: string) {
    const parsed = Number(userId);
    const targetId = Number.isInteger(parsed) && parsed > 0 ? parsed : req.user!.userId;
    const u = await this.userRepo.findOne({ where: { id: targetId } });
    await this.serveCover(res, u?.coverImageFileId);
  }

  @Get('bookmark')
  async bookmark(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('chapterId') chId: string, @Query('pageNum') pageNum: string) {
    const bm = await this.bookmarkRepo.findOne({
      where: { appUserId: req.user!.userId, chapterId: Number(chId), page: Number(pageNum) },
    });
    if (!bm?.fileName) throw new NotFoundException('Bookmark not found');
    const fp = this.storage.resolveBookmarkPath(bm.fileName);
    const buf = await fsp.readFile(fp);
    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(fp));
    res.send(buf);
  }

  @Get('cover-upload')
  async coverUpload(@Res() res: Response, @Query('filename') filename: string) {
    const safeName = path.basename(String(filename ?? '').trim());
    if (!safeName || safeName === '.' || safeName === '..') {
      throw new NotFoundException('Missing filename');
    }
    let resolvedPath: string | null = null;
    try {
      const stagedPath = resolveContainedPath(this.config.tempDir, safeName);
      if (fs.existsSync(stagedPath)) resolvedPath = stagedPath;
    } catch {
      resolvedPath = null;
    }
    if (!resolvedPath) {
      const coverPath = this.storage.resolveCoverPath(safeName);
      if (fs.existsSync(coverPath)) resolvedPath = coverPath;
    }
    if (!resolvedPath) {
      throw new NotFoundException('Cover upload not found');
    }
    const buf = await fsp.readFile(resolvedPath);
    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(resolvedPath));
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }

  @Get('web-link')
  webLink(@Res() res: Response) {
    // Serve a neutral link icon instead of 404 (no external favicon proxy / SSRF risk)
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>';
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(svg);
  }

  @Get('publisher')
  publisher(@Res() res: Response) {
    res.status(404).end();
  }

  @Get('external/series')
  extSeries(@Res() res: Response) {
    res.status(404).end();
  }

  @Get('external/volume')
  extVolume(@Res() res: Response) {
    res.status(404).end();
  }

  @Get('external/chapter')
  extChapter(@Res() res: Response) {
    res.status(404).end();
  }
}

@ApiTags('ColorScape')
@Controller('api/ColorScape')
export class ColorScapeController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(AppUserCollection) private readonly collectionRepo: Repository<AppUserCollection>,
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    private readonly accessControl: AccessControlService,
  ) {}

  private parsePositiveId(raw?: string): number | null {
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  private async colorsFor(imageFileId?: number | null) {
    if (!imageFileId) return { primary: '', secondary: '' };
    const img = await this.imageFileRepo.findOne({ where: { id: imageFileId } });
    return { primary: img?.primaryColor ?? '', secondary: img?.secondaryColor ?? '' };
  }

  @Get('series')
  async series(@Req() req: AuthenticatedRequest, @Query('seriesId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const s = await this.seriesRepo.findOne({ where: { id } });
    return this.colorsFor(s?.coverImageFileId);
  }

  @Get('volume')
  async volume(@Req() req: AuthenticatedRequest, @Query('volumeId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const v = await this.volumeRepo.findOne({ where: { id } });
    return this.colorsFor(v?.coverImageFileId);
  }

  @Get('chapter')
  async chapter(@Req() req: AuthenticatedRequest, @Query('chapterId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const c = await this.chapterRepo.findOne({ where: { id } });
    return this.colorsFor(c?.coverImageFileId);
  }

  @Get('person')
  async person(@Query('personId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    const p = await this.personRepo.findOne({ where: { id } });
    return this.colorsFor(p?.coverImageFileId);
  }

  @Get('collection')
  async collection(@Query('collectionId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    const c = await this.collectionRepo.findOne({ where: { id } });
    return this.colorsFor(c?.coverImageFileId);
  }

  @Get('reading-list')
  async readingList(@Query('readingListId') rawId: string) {
    const id = this.parsePositiveId(rawId);
    if (id === null) return { primary: '', secondary: '' };
    const r = await this.rlRepo.findOne({ where: { id } });
    return this.colorsFor(r?.coverImageFileId);
  }
}

@ApiTags('Download')
@Controller('api/Download')
export class DownloadController {
  constructor(
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(AppUserBookmark) private readonly bookmarkRepo: Repository<AppUserBookmark>,
    private readonly accessControl: AccessControlService,
    private readonly storage: StorageService,
  ) {}

  private streamFilesAsZip(res: Response, files: MangaFile[], zipName: string): void {
    const safeName = `${sanitizeFileName(zipName)}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
    const archive = archiver('zip', { store: true });
    archive.on('error', () => res.destroy());
    archive.pipe(res);
    const seen = new Set<string>();
    for (const f of files) {
      let name = path.basename(f.filePath);
      if (seen.has(name)) name = `${f.id}_${name}`;
      seen.add(name);
      archive.file(f.filePath, { name });
    }
    void archive.finalize();
  }

  @Get('chapter')
  async downloadChapter(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('chapterId') chapterId: string) {
    this.accessControl.assertDownloadAllowed(req.user!);
    const id = Number(chapterId);
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const ch = await this.chapterRepo.findOne({ where: { id }, relations: { files: true, volume: { series: true } } });
    if (!ch || !ch.files?.length) throw new NotFoundException('Chapter files not found');
    if (ch.files.length === 1) {
      const f = ch.files[0];
      const safe = sanitizeFileName(path.basename(f.filePath));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`);
      fs.createReadStream(f.filePath).pipe(res);
      return;
    }
    this.streamFilesAsZip(res, ch.files, `${ch.volume.series.name}_Ch_${ch.range}`);
  }

  @Get('volume')
  async downloadVolume(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('volumeId') volumeId: string) {
    this.accessControl.assertDownloadAllowed(req.user!);
    const id = Number(volumeId);
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const vol = await this.volumeRepo.findOne({ where: { id }, relations: { chapters: { files: true }, series: true } });
    if (!vol) throw new NotFoundException('Volume not found');
    const files = (vol.chapters ?? []).flatMap((c) => c.files ?? []);
    this.streamFilesAsZip(res, files, `${vol.series.name}_Vol_${vol.name}`);
  }

  @Get('series')
  async downloadSeries(@Req() req: AuthenticatedRequest, @Res() res: Response, @Query('seriesId') seriesId: string) {
    this.accessControl.assertDownloadAllowed(req.user!);
    const id = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, id, req.user))) {
      throw new ForbiddenException('Access denied');
    }
    const s = await this.seriesRepo.findOne({ where: { id }, relations: { volumes: { chapters: { files: true } } } });
    if (!s) throw new NotFoundException('Series not found');
    const files = (s.volumes ?? []).flatMap((v) => (v.chapters ?? []).flatMap((c) => c.files ?? []));
    this.streamFilesAsZip(res, files, s.name);
  }

  @Get('chapter-size')
  async chapterSize(@Req() req: AuthenticatedRequest, @Query('chapterId') id: string) {
    if (!(await this.accessControl.hasAccessToChapter(req.user!.userId, Number(id), req.user))) return 0;
    const files = await this.fileRepo.find({ where: { chapterId: Number(id) } });
    return files.reduce((s, f) => s + f.bytes, 0);
  }

  @Get('volume-size')
  async volumeSize(@Req() req: AuthenticatedRequest, @Query('volumeId') id: string) {
    if (!(await this.accessControl.hasAccessToVolume(req.user!.userId, Number(id), req.user))) return 0;
    const vol = await this.volumeRepo.findOne({ where: { id: Number(id) }, relations: { chapters: { files: true } } });
    return (vol?.chapters ?? []).flatMap((c) => c.files ?? []).reduce((s, f) => s + f.bytes, 0);
  }

  @Get('series-size')
  async seriesSize(@Req() req: AuthenticatedRequest, @Query('seriesId') id: string) {
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, Number(id), req.user))) return 0;
    const s = await this.seriesRepo.findOne({ where: { id: Number(id) }, relations: { volumes: { chapters: { files: true } } } });
    return (s?.volumes ?? []).flatMap((v) => (v.chapters ?? []).flatMap((c) => c.files ?? [])).reduce((acc, f) => acc + f.bytes, 0);
  }

  @Get('readinglist-size')
  async readingListSize(@Req() req: AuthenticatedRequest, @Query('readingListId') _id: string) {
    return 0;
  }

  @Post('bulk-chapter-size')
  @HttpCode(200)
  async bulkChapterSize(@Req() req: AuthenticatedRequest, @Body() body: number[] | { chapterIds?: number[] }) {
    const ids = Array.isArray(body) ? body : body?.chapterIds ?? [];
    if (!ids.length) return 0;
    const allowed: number[] = [];
    for (const id of ids) {
      if (await this.accessControl.hasAccessToChapter(req.user!.userId, Number(id), req.user)) allowed.push(Number(id));
    }
    if (!allowed.length) return 0;
    const files = await this.fileRepo.find({ where: { chapterId: In(allowed) } });
    return files.reduce((s, f) => s + f.bytes, 0);
  }

  @Post('bulk-volume-size')
  @HttpCode(200)
  async bulkVolumeSize(@Req() req: AuthenticatedRequest, @Body() body: number[] | { volumeIds?: number[] }) {
    const ids = Array.isArray(body) ? body : body?.volumeIds ?? [];
    let total = 0;
    for (const id of ids) {
      if (await this.accessControl.hasAccessToVolume(req.user!.userId, Number(id), req.user)) {
        const vol = await this.volumeRepo.findOne({ where: { id: Number(id) }, relations: { chapters: { files: true } } });
        total += (vol?.chapters ?? []).flatMap((c) => c.files ?? []).reduce((s, f) => s + f.bytes, 0);
      }
    }
    return total;
  }

  @Post('bulk-series-size')
  @HttpCode(200)
  async bulkSeriesSize(@Req() req: AuthenticatedRequest, @Body() body: number[] | { seriesIds?: number[] }) {
    const ids = Array.isArray(body) ? body : body?.seriesIds ?? [];
    let total = 0;
    for (const id of ids) {
      if (await this.accessControl.hasAccessToSeries(req.user!.userId, Number(id), req.user)) {
        const s = await this.seriesRepo.findOne({ where: { id: Number(id) }, relations: { volumes: { chapters: { files: true } } } });
        total += (s?.volumes ?? []).flatMap((v) => (v.chapters ?? []).flatMap((c) => c.files ?? [])).reduce((acc, f) => acc + f.bytes, 0);
      }
    }
    return total;
  }

  @Post('bulk-readinglist-size')
  @HttpCode(200)
  async bulkReadingListSize() {
    return 0;
  }

  @Post('bookmarks')
  async downloadBookmarks(@Req() req: AuthenticatedRequest, @Res() res: Response, @Body() body: { seriesIds?: number[] }) {
    this.accessControl.assertDownloadAllowed(req.user!);
    const bms = await this.bookmarkRepo.find({
      where: body.seriesIds?.length
        ? { appUserId: req.user!.userId, seriesId: In(body.seriesIds) }
        : { appUserId: req.user!.userId },
    });
    const safeName = 'bookmarks.zip';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    const archive = archiver('zip', { store: true });
    archive.pipe(res);
    for (const bm of bms) {
      if (bm.fileName) {
        try {
          const p = this.storage.resolveBookmarkPath(bm.fileName);
          archive.file(p, { name: bm.fileName });
        } catch {
          // skip invalid
        }
      }
    }
    await archive.finalize();
  }
}
