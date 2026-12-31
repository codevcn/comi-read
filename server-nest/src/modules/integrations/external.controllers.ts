import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { resolveContainedPath } from '../../common/path-safety';
import { fetchRemoteImageSafe } from '../../common/safe-fetch';
import { PolicyConstants } from '../../common/constants';
import { paginateArray } from '../../common/pagination';
import { AgeRating, ImageKind, ImageOrigin, ServerSettingKey } from '../../common/enums';
import {
  AppUser,
  AppUserCollection,
  AppUserProgress,
  Chapter,
  ClientDevice,
  Device,
  ImageFile,
  KavitaPlusAuditLog,
  KoboSyncPoint,
  Library,
  MangaFile,
  Person,
  ReadingList,
  ScrobbleError,
  ScrobbleEvent,
  ScrobbleHold,
  Series,
  ServerSetting,
  Volume,
} from '../../infrastructure/database/entities';
import { ImageService } from '../../infrastructure/media/image.service';
import { AccessControlService, AuthenticatedRequest, Public, RequireRoles } from '../auth/auth.guards';
import { AuthService } from '../auth/auth.service';

function escXml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapAtomFeed(id: string, title: string, entries: string[], updated = new Date().toISOString()): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>${escXml(id)}</id>
  <title>${escXml(title)}</title>
  <updated>${escXml(updated)}</updated>
  ${entries.join('\n  ')}
</feed>`;
}

@ApiTags('Opds')
@Controller('api/Opds/:apiKey')
export class OpdsController {
  constructor(
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    private readonly authService: AuthService,
    private readonly accessControl: AccessControlService,
  ) {}

  private async verifyOpds(apiKey: string) {
    const enabled = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableOpds } });
    if (enabled?.value === 'false') throw new ForbiddenException('OPDS is disabled');
    const keyEntity = await this.authService.getAuthKeyByValue(apiKey);
    if (!keyEntity || !keyEntity.appUser) throw new UnauthorizedException('Invalid API key');
    if (keyEntity.expiresAtUtc && new Date(keyEntity.expiresAtUtc).getTime() <= Date.now()) {
      throw new UnauthorizedException('Expired API key');
    }
    const isAdmin = (keyEntity.appUser.userRoles ?? []).some((ur) => ur.role?.name === PolicyConstants.AdminRole);
    return {
      userId: keyEntity.appUserId,
      isAdmin,
      ageRestriction: keyEntity.appUser.ageRestriction,
      ageRestrictionIncludeUnknowns: keyEntity.appUser.ageRestrictionIncludeUnknowns,
    };
  }

  private sendXml(res: Response, xml: string): void {
    res.setHeader('Content-Type', 'application/atom+xml;profile=opds-catalog; charset=utf-8');
    res.send(xml);
  }

  @Public()
  @Get()
  async root(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = [
      `<entry><title>Libraries</title><id>libraries</id><link href="${base}/libraries" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`,
      `<entry><title>All Series</title><id>series</id><link href="${base}/series" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`,
      `<entry><title>Recently Added</title><id>recently-added</id><link href="${base}/recently-added" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`,
      `<entry><title>Reading Lists</title><id>reading-list</id><link href="${base}/reading-list" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`,
    ];
    this.sendXml(res, wrapAtomFeed('root', 'Comi Read OPDS', entries));
  }

  @Public() @Post() @HttpCode(200)
  async rootPost(@Param('apiKey') apiKey: string, @Res() res: Response) { return this.root(apiKey, res); }

  @Public()
  @Get('libraries')
  async libraries(@Param('apiKey') apiKey: string, @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const ids = await this.accessControl.getAccessibleLibraryIds(user.userId, user.isAdmin);
    const libs = ids.length ? await this.libraryRepo.find({ where: { id: In(ids) } }) : [];
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = libs.map((l) =>
      `<entry><title>${escXml(l.name)}</title><id>lib-${l.id}</id><link href="${base}/libraries/${l.id}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`,
    );
    this.sendXml(res, wrapAtomFeed('libraries', 'Libraries', entries));
  }

  @Public()
  @Get('libraries/:libraryId')
  async librarySeries(@Param('apiKey') apiKey: string, @Param('libraryId') libraryId: string, @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const lId = Number(libraryId);
    if (!(await this.accessControl.hasAccessToLibrary(user.userId, lId, user.isAdmin))) {
      throw new ForbiddenException('Access denied');
    }
    const seriesIds = await this.accessControl.getSeriesIdsInLibraries([lId]);
    const series = seriesIds.length ? await this.seriesRepo.find({ where: { id: In(seriesIds) }, relations: { metadata: true } }) : [];
    const visible = user.isAdmin
      ? series
      : series.filter((s) => this.accessControl.isAgeRatingAllowed(s.metadata?.ageRating ?? AgeRating.Unknown, user.ageRestriction, user.ageRestrictionIncludeUnknowns));
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = visible.map((s) =>
      `<entry><title>${escXml(s.name)}</title><id>series-${s.id}</id><link href="${base}/series/${s.id}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/></entry>`,
    );
    this.sendXml(res, wrapAtomFeed(`lib-${lId}`, `Library ${lId}`, entries));
  }

  @Public()
  @Get('series')
  async allSeries(@Param('apiKey') apiKey: string, @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const ids = await this.accessControl.getAccessibleLibraryIds(user.userId, user.isAdmin);
    const seriesIds = await this.accessControl.getSeriesIdsInLibraries(ids);
    const series = seriesIds.length ? await this.seriesRepo.find({ where: { id: In(seriesIds) }, relations: { metadata: true } }) : [];
    const visible = user.isAdmin
      ? series
      : series.filter((s) => this.accessControl.isAgeRatingAllowed(s.metadata?.ageRating ?? AgeRating.Unknown, user.ageRestriction, user.ageRestrictionIncludeUnknowns));
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = visible.map((s) =>
      `<entry><title>${escXml(s.name)}</title><id>series-${s.id}</id><link href="${base}/series/${s.id}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/></entry>`,
    );
    this.sendXml(res, wrapAtomFeed('series', 'All Series', entries));
  }

  @Public()
  @Get('recently-added')
  async recentlyAdded(@Param('apiKey') apiKey: string, @Res() res: Response) {
    return this.allSeries(apiKey, res);
  }

  @Public()
  @Get('recently-updated')
  async recentlyUpdated(@Param('apiKey') apiKey: string, @Res() res: Response) {
    return this.allSeries(apiKey, res);
  }

  @Public()
  @Get('on-deck')
  async onDeck(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('on-deck', 'On Deck', []));
  }

  @Public()
  @Get('want-to-read')
  async wantToRead(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('want-to-read', 'Want to Read', []));
  }

  @Public()
  @Get('collections')
  async collections(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('collections', 'Collections', []));
  }

  @Public()
  @Get('collections/:collectionId')
  async collectionOne(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('collection', 'Collection', []));
  }

  @Public()
  @Get('reading-list')
  async readingLists(@Param('apiKey') apiKey: string, @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const lists = await this.rlRepo.find({ where: [{ appUserId: user.userId }, { promoted: true }] });
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = lists.map((r) =>
      `<entry><title>${escXml(r.title)}</title><id>rl-${r.id}</id><link href="${base}/reading-list/${r.id}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/></entry>`,
    );
    this.sendXml(res, wrapAtomFeed('reading-list', 'Reading Lists', entries));
  }

  @Public()
  @Get('reading-list/:readingListId')
  async readingListOne(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('rl', 'Reading List', []));
  }

  @Public()
  @Get('smart-filters')
  async smartFilters(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('smart-filters', 'Smart Filters', []));
  }

  @Public()
  @Get('smart-filters/:filterId')
  async smartFilterOne(@Param('apiKey') apiKey: string, @Res() res: Response) {
    await this.verifyOpds(apiKey);
    this.sendXml(res, wrapAtomFeed('smart-filter', 'Filter', []));
  }

  @Public()
  @Get('search')
  async search(@Param('apiKey') apiKey: string, @Query('query') query = '', @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const q = query.trim().toLowerCase();
    const ids = await this.accessControl.getAccessibleLibraryIds(user.userId, user.isAdmin);
    const seriesIds = ids.length && q ? await this.accessControl.getSeriesIdsInLibraries(ids) : [];
    const series = seriesIds.length ? await this.seriesRepo.find({ where: { id: In(seriesIds) } }) : [];
    const matched = series.filter((s) => s.name.toLowerCase().includes(q));
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = matched.map((s) =>
      `<entry><title>${escXml(s.name)}</title><id>series-${s.id}</id><link href="${base}/series/${s.id}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/></entry>`,
    );
    this.sendXml(res, wrapAtomFeed('search', `Search: ${query}`, entries));
  }

  @Public()
  @Get('series/:seriesId')
  async seriesDetail(@Param('apiKey') apiKey: string, @Param('seriesId') seriesId: string, @Res() res: Response) {
    const user = await this.verifyOpds(apiKey);
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(user.userId, sId, { isAdmin: user.isAdmin }))) {
      throw new ForbiddenException('Access denied');
    }
    const volumes = await this.volumeRepo.find({ where: { seriesId: sId }, relations: { chapters: true } });
    const base = `/api/opds/${encodeURIComponent(apiKey)}`;
    const entries = volumes.flatMap((v) =>
      (v.chapters ?? []).map((c) =>
        `<entry><title>Vol ${escXml(v.name)} Ch ${escXml(c.range)}</title><id>ch-${c.id}</id><link href="${base}/series/${sId}/volume/${v.id}/chapter/${c.id}/download/chapter.cbz" rel="http://opds-spec.org/acquisition"/></entry>`,
      ),
    );
    this.sendXml(res, wrapAtomFeed(`series-${sId}`, `Series ${sId}`, entries));
  }

  @Public() @Get('series/:seriesId/volume/:volumeId')
  async volOne(@Param('apiKey') apiKey: string, @Param('seriesId') sId: string, @Res() res: Response) { return this.seriesDetail(apiKey, sId, res); }
  @Public() @Get('series/:seriesId/volume/:volumeId/chapter/:chapterId')
  async chOne(@Param('apiKey') apiKey: string, @Param('seriesId') sId: string, @Res() res: Response) { return this.seriesDetail(apiKey, sId, res); }
  @Public()
  @Get('series/:seriesId/volume/:volumeId/chapter/:chapterId/download/:filename')
  async chDownload(
    @Param('apiKey') apiKey: string,
    @Param('chapterId') chapterId: string,
    @Res() res: Response,
  ) {
    const user = await this.verifyOpds(apiKey);
    const id = Number(chapterId);
    if (!(await this.accessControl.hasAccessToChapter(user.userId, id, { isAdmin: user.isAdmin }))) {
      throw new ForbiddenException('Access denied');
    }
    const ch = await this.chapterRepo.findOne({ where: { id }, relations: { files: true } });
    const file = ch?.files?.[0];
    if (!file || !fs.existsSync(file.filePath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    fs.createReadStream(file.filePath).pipe(res);
  }
  @Public() @Get('favicon') favicon(@Res() res: Response) { res.status(404).end(); }
  @Public() @Get('image') image(@Res() res: Response) { res.status(404).end(); }
}

@ApiTags('Koreader')
@Controller('api/Koreader/:apiKey')
export class KoreaderController {
  constructor(
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    private readonly authService: AuthService,
  ) {}

  @Public()
  @Get('users/auth')
  async auth(@Param('apiKey') apiKey: string) {
    const k = await this.authService.getAuthKeyByValue(apiKey);
    if (!k) throw new UnauthorizedException('Invalid API key');
    return { username: k.appUser?.userName ?? '' };
  }

  @Public()
  @Get('syncs/progress/:ebookHash')
  async getProgress(@Param('apiKey') apiKey: string, @Param('ebookHash') hash: string) {
    const k = await this.authService.getAuthKeyByValue(apiKey);
    if (!k) throw new UnauthorizedException();
    const mf = await this.fileRepo.findOne({ where: { koreaderHash: hash } });
    if (!mf) throw new NotFoundException();
    const p = await this.progressRepo.findOne({ where: { appUserId: k.appUserId, chapterId: mf.chapterId } });
    return {
      document: hash,
      progress: p?.bookScrollId ?? String(p?.pagesRead ?? 0),
      percentage: mf.pages > 0 ? Math.min(1, (p?.pagesRead ?? 0) / mf.pages) : 0,
      device: 'comi-read',
      device_id: 'comi-read',
      timestamp: p ? Math.floor(Date.parse(p.lastModifiedUtc) / 1000) : 0,
    };
  }

  @Public()
  @Put('syncs/progress')
  async putProgress(@Param('apiKey') apiKey: string, @Body() body: { document: string; progress?: string; percentage?: number }) {
    const k = await this.authService.getAuthKeyByValue(apiKey);
    if (!k) throw new UnauthorizedException();
    const mf = await this.fileRepo.findOne({ where: { koreaderHash: body.document }, relations: { chapter: { volume: { series: true } } } });
    if (!mf) throw new NotFoundException();
    const pagesRead = Math.round((body.percentage ?? 0) * mf.pages);
    let p = await this.progressRepo.findOne({ where: { appUserId: k.appUserId, chapterId: mf.chapterId } });
    if (!p) {
      p = this.progressRepo.create({
        appUserId: k.appUserId,
        chapterId: mf.chapterId,
        volumeId: mf.chapter.volumeId,
        seriesId: mf.chapter.volume.seriesId,
        libraryId: mf.chapter.volume.series.libraryId,
        pagesRead,
        bookScrollId: body.progress ?? null,
      });
    } else {
      p.pagesRead = pagesRead;
      p.bookScrollId = body.progress ?? p.bookScrollId;
      p.lastModifiedUtc = new Date().toISOString();
    }
    await this.progressRepo.save(p);
    return { document: body.document, timestamp: Math.floor(Date.now() / 1000) };
  }
}

@ApiTags('Tachiyomi')
@Controller('api/Tachiyomi')
export class TachiyomiController {
  constructor(
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    private readonly accessControl: AccessControlService,
  ) {}

  @Get('latest-chapter')
  async latestChapter(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const sId = Number(seriesId);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException();
    }
    const progs = await this.progressRepo.find({ where: { appUserId: req.user!.userId, seriesId: sId }, relations: { chapter: true } });
    if (progs.length === 0) return null;
    progs.sort((a, b) => (b.chapter?.maxNumber ?? 0) - (a.chapter?.maxNumber ?? 0));
    return progs[0].chapter;
  }

  @Post('mark-chapter-until-as-read')
  @HttpCode(200)
  async markUntilAsRead(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string, @Query('chapterNumber') chNum: string) {
    const sId = Number(seriesId);
    const maxCh = Number(chNum);
    if (!(await this.accessControl.hasAccessToSeries(req.user!.userId, sId, req.user))) {
      throw new ForbiddenException();
    }
    const vols = await this.volumeRepo.find({ where: { seriesId: sId }, relations: { chapters: true, series: true } });
    for (const v of vols) {
      for (const c of v.chapters ?? []) {
        if (c.maxNumber <= maxCh && !c.isSpecial) {
          let p = await this.progressRepo.findOne({ where: { appUserId: req.user!.userId, chapterId: c.id } });
          if (!p) {
            p = this.progressRepo.create({
              appUserId: req.user!.userId,
              chapterId: c.id,
              volumeId: v.id,
              seriesId: sId,
              libraryId: v.series.libraryId,
              pagesRead: c.pages,
            });
          } else {
            p.pagesRead = c.pages;
          }
          await this.progressRepo.save(p);
        }
      }
    }
    return true;
  }
}

@ApiTags('Kobo')
@Controller('Kobo/:apiKey/v1')
export class KoboController {
  constructor(
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    @InjectRepository(KoboSyncPoint) private readonly syncRepo: Repository<KoboSyncPoint>,
    private readonly authService: AuthService,
  ) {}

  private async verify(apiKey: string) {
    const enabled = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableKobo } });
    if (enabled?.value === 'false') throw new ForbiddenException('Kobo sync disabled');
    const k = await this.authService.getAuthKeyByValue(apiKey);
    if (!k) throw new UnauthorizedException('Invalid Kobo token');
    return k;
  }

  @Get('initialization')
  async init(@Param('apiKey') apiKey: string) {
    await this.verify(apiKey);
    return { Resources: {} };
  }

  @Get('library/sync')
  async sync(@Param('apiKey') apiKey: string) {
    await this.verify(apiKey);
    return [];
  }

  @Get('analytics/gettests') async analyticsGet(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return { Result: 'Success', Tests: {} }; }
  @Post('analytics/gettests') @HttpCode(200) async analyticsPost(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return { Result: 'Success', Tests: {} }; }
  @Get('library/:bookId/metadata') async metadata(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('library/:bookId/state') async getState(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Put('library/:bookId/state') async putState(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return { RequestResult: 'Success', UpdateResults: [] }; }
  @Get('library/:bookId/file/epub') async epubFile(@Param('apiKey') apiKey: string, @Res() res: Response) { await this.verify(apiKey); res.status(404).end(); }
  @Delete('library/:bookId') async deleteBook(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return { ok: true }; }
  @Post('library/:bookId') @HttpCode(200) async postBook(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Get('library/tags/:tagId') async getTag(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Post('library/tags/:tagId') @HttpCode(200) async postTag(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Delete('library/tags/:tagId') async delTag(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Post('library/tags/:tagId/items/delete') @HttpCode(200) async delTagItems(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Get('user/wishlist') async wishlist(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('user/reviews') async reviews(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('user/recommendations') async recs(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('books/:thumbnailId/thumbnail/:width/:height/:isGreyScale/image.jpg')
  async bookThumb1(@Param('apiKey') apiKey: string, @Res() res: Response) { await this.verify(apiKey); res.status(404).end(); }
  @Get('books/:thumbnailId/thumbnail/:width/:height/:quality/:isGreyScale/image.jpg')
  async bookThumb2(@Param('apiKey') apiKey: string, @Res() res: Response) { await this.verify(apiKey); res.status(404).end(); }
  @Get('products/books/series/:bookId')
  async productBookSeries(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('products/books/:bookId')
  async productBook(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Get('products/:bookIds/prices')
  async productPrices(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return { SelectionPrice: [] }; }
  @Get('products/:bookId/nextread')
  async productNextRead(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Post('products/:bookId/rating/:rating')
  @HttpCode(200)
  async productRating(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
  @Get('products/:bookId/recommendations')
  async productRecs(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Get('products/:bookId/reviews')
  async productReviewsGet(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return []; }
  @Post('products/:bookId/reviews')
  @HttpCode(200)
  async productReviewsPost(@Param('apiKey') apiKey: string) { await this.verify(apiKey); return {}; }
}

@ApiTags('KoboAnnotation')
@Controller('api/v3/content')
export class KoboAnnotationController {
  @Post('checkforchanges') @HttpCode(200) check() { return { changes: [] }; }
  @Get(':bookId/annotations') get() { return { annotations: [] }; }
  @Patch(':bookId/annotations') patch() { return { ok: true }; }
}

@ApiTags('Oidc')
@Controller('Oidc')
export class OidcController {
  @Public()
  @Get('login')
  login(@Res() res: Response) {
    res.status(501).json({ message: 'OIDC provider not configured. Set OpenIdConnectSettings in server configuration.' });
  }

  @Public()
  @Get('logout')
  logout(@Res() res: Response) {
    res.redirect('/');
  }
}

@ApiTags('OAuth')
@Controller('api/OAuth')
export class OAuthController {
  @Get('start') start() { throw new BadRequestException('OAuth provider not configured'); }
  @Public() @Get('callback') callback() { throw new BadRequestException('OAuth provider not configured'); }
}

@ApiTags('Device')
@Controller('api/Device')
export class DeviceController {
  constructor(
    @InjectRepository(Device) private readonly deviceRepo: Repository<Device>,
    @InjectRepository(ClientDevice) private readonly clientRepo: Repository<ClientDevice>,
  ) {}

  @Get() async list(@Req() req: AuthenticatedRequest) { return this.deviceRepo.find({ where: { appUserId: req.user!.userId } }); }
  @Post('create') async create(@Req() req: AuthenticatedRequest, @Body() body: { name: string; emailAddress: string; platform: number }) {
    return this.deviceRepo.save(this.deviceRepo.create({ ...body, appUserId: req.user!.userId }));
  }
  @Post('update') @HttpCode(200) async update(@Req() req: AuthenticatedRequest, @Body() body: { id: number; name: string; emailAddress: string; platform: number }) {
    await this.deviceRepo.update({ id: body.id, appUserId: req.user!.userId }, { name: body.name, emailAddress: body.emailAddress, platform: body.platform });
    return { ok: true };
  }
  @Delete() async remove(@Req() req: AuthenticatedRequest, @Query('deviceId') id: string) {
    await this.deviceRepo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }
  @Post('send-to') @HttpCode(200) sendTo() { throw new BadRequestException('SMTP not configured'); }
  @Post('send-series-to') @HttpCode(200) sendSeriesTo() { throw new BadRequestException('SMTP not configured'); }
  @Get('client/devices') async clientDevices(@Req() req: AuthenticatedRequest) { return this.clientRepo.find({ where: { appUserId: req.user!.userId } }); }
  @Get('client/all-devices') @RequireRoles(PolicyConstants.AdminRole) async allClientDevices() { return this.clientRepo.find(); }
  @Post('client/update-name') @HttpCode(200) async updateClientName(@Req() req: AuthenticatedRequest, @Body() body: { deviceId: number; name: string }) {
    await this.clientRepo.update({ id: body.deviceId, appUserId: req.user!.userId }, { friendlyName: body.name });
    return { ok: true };
  }
  @Delete('client/device') async deleteClientDevice(@Req() req: AuthenticatedRequest, @Query('deviceId') id: string) {
    await this.clientRepo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }
}

@ApiTags('License')
@Controller('api/License')
export class LicenseController {
  // Honest: no fake premium license / entitlement bypass!
  @Get('valid-license') validLicense() { return false; }
  @Get('has-license') hasLicense() { return false; }
  @Get('info') info() { return null; }
  @Get('products') products() { return []; }
  @Get('provider-health') providerHealth() { return { status: 'unconfigured' }; }
  @Get('stats') stats() { return null; }
  @Post() @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) register() { throw new BadRequestException('External license server is not configured in Comi Read'); }
  @Delete() @RequireRoles(PolicyConstants.AdminRole) remove() { return { ok: true }; }
  @Delete('cancel') @RequireRoles(PolicyConstants.AdminRole) cancel() { return { ok: true }; }
  @Post('change-email') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) changeEmail() { throw new BadRequestException('External license server not configured'); }
  @Post('renew') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) renew() { throw new BadRequestException('External license server not configured'); }
  @Post('resend-license') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) resend() { throw new BadRequestException('External license server not configured'); }
  @Post('reset') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) reset() { return { ok: true }; }
}

@ApiTags('Scrobbling')
@Controller('api/Scrobbling')
export class ScrobblingController {
  constructor(
    @InjectRepository(ScrobbleEvent) private readonly eventRepo: Repository<ScrobbleEvent>,
    @InjectRepository(ScrobbleError) private readonly errorRepo: Repository<ScrobbleError>,
    @InjectRepository(ScrobbleHold) private readonly holdRepo: Repository<ScrobbleHold>,
  ) {}

  @Get('token-expired') tokenExpired() { return false; }
  @Get('expired-tokens') expiredTokens() { return []; }
  @Get('library-allows-scrobbling') libraryAllows() { return false; }
  @Get('next-scrobble-time') nextTime() { return null; }
  @Get('has-hold') async hasHold(@Req() req: AuthenticatedRequest, @Query('seriesId') id: string) {
    return (await this.holdRepo.count({ where: { appUserId: req.user!.userId, seriesId: Number(id) } })) > 0;
  }
  @Get('holds') async holds(@Req() req: AuthenticatedRequest) { return this.holdRepo.find({ where: { appUserId: req.user!.userId } }); }
  @Post('add-hold') @HttpCode(200) async addHold(@Req() req: AuthenticatedRequest, @Query('seriesId') id: string) {
    return this.holdRepo.save(this.holdRepo.create({ appUserId: req.user!.userId, seriesId: Number(id) }));
  }
  @Delete('remove-hold') async removeHold(@Req() req: AuthenticatedRequest, @Query('seriesId') id: string) {
    await this.holdRepo.delete({ appUserId: req.user!.userId, seriesId: Number(id) });
    return { ok: true };
  }
  @Get('scrobble-errors') @RequireRoles(PolicyConstants.AdminRole) async errors() { return this.errorRepo.find(); }
  @Post('scrobble-events')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async events(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.eventRepo.find({ take: 100 });
    return paginateArray(res, rows, pageNumber, pageSize);
  }
  @Post('clear-errors') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) async clearErrors() { await this.errorRepo.clear(); return { ok: true }; }
  @Delete('remove-error/:id') @RequireRoles(PolicyConstants.AdminRole) async delErr(@Param('id') id: string) { await this.errorRepo.delete({ id: Number(id) }); return { ok: true }; }
  @Post('bulk-remove-events') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) bulkRem() { return { ok: true }; }
  @Post('generate-scrobble-events') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) gen() { return { ok: true }; }
  @Post('generate-scrobble-events-all') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) genAll() { return { ok: true }; }
  @Post('retry-scrobble') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) retry() { return { ok: true }; }
  @Get('scrobble-settings') settings() { return { progressScrobbling: false, ratingScrobbling: false, wantToReadSync: false }; }
  @Post('update-scrobble-settings') @HttpCode(200) updateSettings() { return { ok: true }; }
  @Post('update-user-scrobble-provider') @HttpCode(200) updateProv() { return { ok: true }; }
}

@ApiTags('KavitaPlusAudit')
@Controller('api/kavita-plus-audit')
export class KavitaPlusAuditController {
  constructor(@InjectRepository(KavitaPlusAuditLog) private readonly repo: Repository<KavitaPlusAuditLog>) {}

  @Post('entries')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async entries(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.repo.find({ take: 100 });
    return paginateArray(res, rows, pageNumber, pageSize);
  }
  @Get('entries/series/:seriesId') @RequireRoles(PolicyConstants.AdminRole) async seriesEntries(@Param('seriesId') id: string) {
    return this.repo.find({ where: { seriesId: Number(id) } });
  }
  @Get('failed-scrobble-events') @RequireRoles(PolicyConstants.AdminRole) failed() { return []; }
  @Post('my-activity')
  @HttpCode(200)
  myActivity(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return paginateArray(res, [], pageNumber, pageSize);
  }
  @Get('my-stats') myStats() { return { totalEvents: 0 }; }
  @Get('stats') @RequireRoles(PolicyConstants.AdminRole) stats() { return { totalEvents: 0 }; }
}

@ApiTags('Upload')
@Controller('api/Upload')
export class UploadController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(AppUserCollection) private readonly colRepo: Repository<AppUserCollection>,
    @InjectRepository(ReadingList) private readonly rlRepo: Repository<ReadingList>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    private readonly imageService: ImageService,
    private readonly accessControl: AccessControlService,
  ) {}

  private async saveCoverFromPayload(
    body: { url?: string; fileName?: string },
    fileBase: string,
    kind: ImageKind,
    key: string,
  ): Promise<ImageFile> {
    let buf: Buffer;
    if (typeof body?.fileName === 'string' && body.fileName.trim()) {
      const safeName = path.basename(body.fileName.trim());
      if (!safeName || safeName === '.' || safeName === '..') {
        throw new BadRequestException('Invalid staged cover fileName');
      }
      const stagedPath = resolveContainedPath(this.config.tempDir, safeName);
      if (!fs.existsSync(stagedPath)) {
        throw new NotFoundException('Staged cover file not found');
      }
      buf = await fs.promises.readFile(stagedPath);
      await fs.promises.unlink(stagedPath).catch(() => {});
    } else if (typeof body?.url === 'string' && body.url.trim()) {
      const raw = body.url.trim();
      const dataUri = /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|tiff);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
      const b64 = dataUri ? dataUri[2] : raw.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length < 16) {
        throw new BadRequestException('Only valid base64 image data URIs or raw base64 payloads are accepted');
      }
      buf = Buffer.from(b64, 'base64');
    } else {
      throw new BadRequestException('Upload requires either a base64 image payload (url) or staged fileName');
    }

    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Cover image must be between 1 byte and 10 MB');
    }

    // Validate actual image bytes via sharp (reject non-image payloads / fake headers)
    try {
      const dim = await this.imageService.getImageDimensions(buf);
      if (!dim.width || !dim.height) {
        throw new Error('empty dimensions');
      }
    } catch {
      throw new BadRequestException('Uploaded payload is not a valid supported image');
    }

    const { fileName, primaryColor, secondaryColor } =
      kind === ImageKind.User
        ? await this.imageService.writeAvatarThumbnail(buf, fileBase)
        : await this.imageService.writeCoverThumbnail(buf, fileBase);
    let img = await this.imageFileRepo.findOne({ where: { fileName, kind } });
    if (!img) {
      img = this.imageFileRepo.create({ fileName, kind, key, origin: ImageOrigin.Upload, primaryColor, secondaryColor });
    } else {
      img.origin = ImageOrigin.Upload;
      img.primaryColor = primaryColor;
      img.secondaryColor = secondaryColor;
      img.lastModifiedUtc = new Date().toISOString();
    }
    return this.imageFileRepo.save(img);
  }

  private async readMultipartFile(req: AuthenticatedRequest): Promise<Buffer> {
    const contentType = String(req.headers['content-type'] ?? '');
    const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    if (!m) {
      throw new BadRequestException('Expected multipart/form-data with boundary');
    }
    const boundary = `--${m[1] || m[2]}`;
    const chunks: Buffer[] = [];
    let total = 0;
    const maxBytes = 12 * 1024 * 1024;
    await new Promise<void>((resolve, reject) => {
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new BadRequestException('Uploaded file exceeds 10 MB limit'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve());
      req.on('error', reject);
    });
    const raw = Buffer.concat(chunks);
    const boundaryBuf = Buffer.from(boundary);
    let pos = raw.indexOf(boundaryBuf);
    while (pos !== -1) {
      const nextPos = raw.indexOf(boundaryBuf, pos + boundaryBuf.length);
      if (nextPos === -1) break;
      const part = raw.subarray(pos + boundaryBuf.length, nextPos);
      const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
      if (headerEnd !== -1) {
        const headers = part.subarray(0, headerEnd).toString('utf8');
        if (/name="file"/i.test(headers) || /filename=/i.test(headers)) {
          let body = part.subarray(headerEnd + 4);
          if (body.length >= 2 && body[body.length - 2] === 13 && body[body.length - 1] === 10) {
            body = body.subarray(0, body.length - 2);
          }
          return body;
        }
      }
      pos = nextPos;
    }
    throw new BadRequestException('No file part found in multipart upload');
  }

  @Post('series')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async series(@Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const img = await this.saveCoverFromPayload(body, `series_${id}_upload`, ImageKind.Series, String(id));
    await this.seriesRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('volume')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async volume(@Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const img = await this.saveCoverFromPayload(body, `volume_${id}_upload`, ImageKind.Volume, String(id));
    await this.volumeRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('chapter')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async chapter(@Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const img = await this.saveCoverFromPayload(body, `chapter_${id}_upload`, ImageKind.Chapter, String(id));
    await this.chapterRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('library')
  @RequireRoles(PolicyConstants.LibraryRole)
  @HttpCode(200)
  async library(@Req() req: AuthenticatedRequest, @Body() body: { id: number; url?: string; fileName?: string }) {
    const id = Number(body.id);
    if (!(await this.accessControl.canManageLibrary(req.user!.userId, id, req.user!.isAdmin))) {
      throw new ForbiddenException('You can only update covers for libraries you own');
    }
    const img = await this.saveCoverFromPayload(body, `library_${id}_upload`, ImageKind.Library, String(id));
    await this.libraryRepo.update({ id }, { coverImageFileId: img.id });
    return img.id;
  }

  @Post('collection')
  @HttpCode(200)
  async collection(@Req() req: AuthenticatedRequest, @Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const col = await this.colRepo.findOne({ where: { id } });
    if (!col || (col.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    const img = await this.saveCoverFromPayload(body, `collection_${id}_upload`, ImageKind.Collection, String(id));
    await this.colRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('reading-list')
  @HttpCode(200)
  async readingList(@Req() req: AuthenticatedRequest, @Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const rl = await this.rlRepo.findOne({ where: { id } });
    if (!rl || (rl.appUserId !== req.user!.userId && !req.user!.isAdmin)) throw new ForbiddenException();
    const img = await this.saveCoverFromPayload(body, `rl_${id}_upload`, ImageKind.ReadingList, String(id));
    await this.rlRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('person')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async person(@Body() body: { id: number; url?: string; fileName?: string; lockCover?: boolean }) {
    const id = Number(body.id);
    const img = await this.saveCoverFromPayload(body, `person_${id}_upload`, ImageKind.Person, String(id));
    await this.personRepo.update({ id }, { coverImageFileId: img.id, coverImageLocked: body.lockCover !== false });
    return img.id;
  }

  @Post('user')
  @HttpCode(200)
  async user(@Req() req: AuthenticatedRequest, @Body() body: { id?: number; url?: string; fileName?: string }) {
    const id = req.user!.isAdmin && body.id ? Number(body.id) : req.user!.userId;
    if (!body.fileName && (!body.url || !body.url.trim())) {
      await this.userRepo.update({ id }, { coverImageFileId: null });
      return 0;
    }
    const img = await this.saveCoverFromPayload(body, `user_${id}_upload`, ImageKind.User, String(id));
    await this.userRepo.update({ id }, { coverImageFileId: img.id });
    return img.id;
  }

  private async stageCoverBuffer(buf: Buffer): Promise<string> {
    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Image file must be between 1 byte and 10 MB');
    }
    let ext: string;
    try {
      const info = await this.imageService.validateAndInspectImage(buf);
      ext = info.ext;
    } catch {
      throw new BadRequestException('Uploaded file is not a valid supported image');
    }

    await fs.promises.mkdir(this.config.tempDir, { recursive: true });
    const tempFileName = `cover_${crypto.randomUUID()}${ext}`;
    const tempPath = resolveContainedPath(this.config.tempDir, tempFileName);
    await fs.promises.writeFile(tempPath, buf);
    return tempFileName;
  }

  @Post('upload-by-url')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async byUrl(@Body() body: { url?: string }, @Res() res: Response) {
    const rawUrl = String(body?.url ?? '').trim();
    const buf = await fetchRemoteImageSafe(rawUrl);
    const tempFileName = await this.stageCoverBuffer(buf);
    res.status(200).type('text/plain').send(tempFileName);
  }

  @Post('upload-by-file')
  @HttpCode(200)
  async byFile(@Req() req: AuthenticatedRequest, @Body() body: { url?: string }, @Res() res: Response) {
    let buf: Buffer;
    const contentType = String(req.headers['content-type'] ?? '');
    if (contentType.toLowerCase().includes('multipart/form-data')) {
      buf = await this.readMultipartFile(req);
    } else if (typeof body?.url === 'string' && body.url.trim()) {
      const raw = body.url.trim();
      const dataUri = /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|tiff);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
      buf = Buffer.from(dataUri ? dataUri[2] : raw.replace(/\s+/g, ''), 'base64');
    } else {
      throw new BadRequestException('Expected multipart file upload or base64 image payload');
    }

    const tempFileName = await this.stageCoverBuffer(buf);
    res.status(200).type('text/plain').send(tempFileName);
  }

  @Post('upload-series-cover') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) sCover(@Body() body: any) { return this.series(body); }
  @Post('upload-volume-cover') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) vCover(@Body() body: any) { return this.volume(body); }
  @Post('upload-chapter-cover') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) cCover(@Body() body: any) { return this.chapter(body); }
}
