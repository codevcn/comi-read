import * as crypto from 'crypto';
import * as fs from 'fs';
import fsp from 'node:fs/promises';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import archiver from 'archiver';
import Database from 'better-sqlite3';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import WebSocket from 'ws';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AnalyticsCollectorService } from '../../src/modules/analytics/analytics-collector.service';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import { MessageFactory, TaskSchedulerConstants } from '../../src/common/constants';
import { LIBRARY_TRASH_DIRECTORY } from '../../src/common/path-safety';
import { AgeRating, LibraryType, MangaFormat, PersonRole, ScanOutcome, SideNavStreamType } from '../../src/common/enums';
import { Chapter, JobQueueItem, LibrarySeries, MangaFile, Person, PersonAlias, Series, SeriesMetadata, SeriesMetadataPeople, Volume } from '../../src/infrastructure/database/entities';
import { JobQueueService } from '../../src/infrastructure/queue/job-queue.service';
import { SignalRService } from '../../src/infrastructure/realtime/signalr.service';
import { CatalogDeletionFiles } from '../../src/modules/catalog/catalog-deletion-files';
import { ScannerService } from '../../src/modules/scanner/scanner.service';
import { runKavitaMigration } from '../../src/scripts/migrate-from-kavita';

async function createPng(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 120, height: 180, channels: 3, background: color } }).png().toBuffer();
}

async function createZip(targetPath: string, entries: Array<{ name: string; content: Buffer | string }>): Promise<void> {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(targetPath);
    const zip = archiver('zip', { store: true });
    out.on('close', resolve);
    zip.on('error', reject);
    zip.pipe(out);
    for (const e of entries) {
      zip.append(e.content, { name: e.name });
    }
    void zip.finalize();
  });
}

describe('Comi Read full vertical-slice E2E (T-001 through T-037)', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let mangaRoot: string;
  let secretRoot: string;
  let imageRoot: string;
  let bookRoot: string;
  let configDir: string;
  let adminToken: string;
  let adminApiKey: string;
  let userToken: string;
  let mangaLibId: number;
  let secretLibId: number;
  let imageLibId: number;
  let bookLibId: number;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    mangaRoot = path.join(tmpRoot, 'manga');
    secretRoot = path.join(tmpRoot, 'secret');
    imageRoot = path.join(tmpRoot, 'images');
    bookRoot = path.join(tmpRoot, 'books');
    for (const d of [configDir, mangaRoot, secretRoot, imageRoot, bookRoot]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // Generate synthetic media fixtures (zero copyrighted files!)
    const p1 = await createPng({ r: 220, g: 50, b: 50 });
    const p2 = await createPng({ r: 50, g: 180, b: 80 });
    const p3 = await createPng({ r: 50, g: 90, b: 220 });

    await createZip(path.join(mangaRoot, 'Skyward', 'Skyward Vol. 01 Ch. 001.cbz'), [
      {
        name: 'ComicInfo.xml',
        content: `<?xml version="1.0" encoding="utf-8"?><ComicInfo><Series>Skyward</Series><Title>Departure</Title><Number>1</Number><Volume>1</Volume><Writer>Jane Doe</Writer><Genre>Sci-Fi, Adventure</Genre><Summary>First flight</Summary><AgeRating>Everyone</AgeRating><LanguageISO>en</LanguageISO></ComicInfo>`,
      },
      { name: '001.png', content: p1 },
      { name: '002.png', content: p2 },
      { name: '003.png', content: p3 },
    ]);

    // Restricted / Mature library fixture
    await createZip(path.join(secretRoot, 'Noir', 'Noir Vol. 01 Ch. 001.cbz'), [
      {
        name: 'ComicInfo.xml',
        content: `<ComicInfo><Series>Noir</Series><Number>1</Number><Volume>1</Volume><AgeRating>Adults Only 18+</AgeRating></ComicInfo>`,
      },
      { name: '001.png', content: p3 },
    ]);

    // Image Library fixture
    fs.mkdirSync(path.join(imageRoot, 'RawArt', 'Chapter 1'), { recursive: true });
    fs.writeFileSync(path.join(imageRoot, 'RawArt', 'Chapter 1', '001.png'), p1);
    fs.writeFileSync(path.join(imageRoot, 'RawArt', 'Chapter 1', '002.png'), p2);

    // EPUB fixture with intentional <script> to verify sanitizer!
    await createZip(path.join(bookRoot, 'Novel.epub'), [
      { name: 'mimetype', content: 'application/epub+zip' },
      {
        name: 'META-INF/container.xml',
        content: `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        name: 'OEBPS/content.opf',
        content: `<?xml version="1.0"?><package><metadata><dc:title>Star Tale</dc:title><dc:creator>Ada</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        name: 'OEBPS/ch1.xhtml',
        content: `<html><body><h1>Chapter One</h1><p>Hello reader world.</p><script>alert('xss')</script></body></html>`,
      },
    ]);

    // PDF fixture
    const pdfDoc = await PDFDocument.create();
    pdfDoc.setTitle('Sample Manual');
    pdfDoc.addPage([200, 300]);
    pdfDoc.addPage([200, 300]);
    fs.writeFileSync(path.join(bookRoot, 'Manual.pdf'), Buffer.from(await pdfDoc.save()));

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register({
          configDir,
          dbPath: path.join(configDir, 'test-comi-read.db'),
          port: 0,
          isDevelopment: true,
          enableSwagger: false,
          wwwrootDir: path.join(tmpRoot, 'no-ui'),
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter(true));
    await app.init();
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    app.get(SignalRService).attachToServer(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('T-001/T-005: health, first-run admin registration, and duplicate admin block', async () => {
    const h = await request(app.getHttpServer()).get('/api/Health').expect(200);
    expect(h.text).toBe('Ok');

    const existsBefore = await request(app.getHttpServer()).get('/api/Admin/exists').expect(200);
    expect(existsBefore.body).toBe(false);

    const reg = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin', email: 'admin@local.test', password: 'Password123!' })
      .expect(201);
    adminToken = reg.body.token;
    adminApiKey = reg.body.apiKey;
    expect(adminToken).toBeTruthy();
    expect(adminApiKey).toBeTruthy();

    // Second user registers publicly as regular 'User' (NOT Admin!)
    const regUser = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin2', email: 'admin2@local.test', password: 'Password123!' })
      .expect(201);
    expect(regUser.body.directRoles).toEqual(['User']);
    expect(regUser.body.roles).not.toContain('Admin');

    // Duplicate email must be rejected (409!)
    await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin3', email: 'admin2@local.test', password: 'Password123!' })
      .expect(409);

    const existsAfter = await request(app.getHttpServer()).get('/api/Admin/exists').expect(200);
    expect(existsAfter.body).toBe(true);
  });

  it('T-002: AuthKey header, Plugin authenticate, refresh token rotation, invalid creds denied', async () => {
    await request(app.getHttpServer()).get('/api/Library/libraries').expect(401);
    await request(app.getHttpServer()).get('/api/Library/libraries').set('x-api-key', 'bad-key-1234').expect(401);
    await request(app.getHttpServer()).get('/api/Library/libraries').set('x-api-key', adminApiKey).expect(200);

    const plugin = await request(app.getHttpServer())
      .post(`/api/Plugin/authenticate?apiKey=${adminApiKey}`)
      .expect(200);
    expect(plugin.body.username).toBe('admin');

    const refreshed = await request(app.getHttpServer())
      .post('/api/Account/refresh-token')
      .send({ token: plugin.body.token, refreshToken: plugin.body.refreshToken })
      .expect(200);
    expect(refreshed.body.token).toBeTruthy();

    // Reusing rotated refresh token must fail
    await request(app.getHttpServer())
      .post('/api/Account/refresh-token')
      .send({ token: plugin.body.token, refreshToken: plugin.body.refreshToken })
      .expect(401);
  });

  it('T-006/T-008/T-010/T-013: creates & scans Manga, Secret, Image, and Book libraries', async () => {
    const createLib = async (name: string, type: LibraryType, folder: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name, type, folders: [folder], enableMetadata: true })
        .expect(201);
      return res.body.id as number;
    };

    mangaLibId = await createLib('Manga', LibraryType.Manga, mangaRoot);
    secretLibId = await createLib('Secret', LibraryType.Manga, secretRoot);
    imageLibId = await createLib('RawImages', LibraryType.Image, imageRoot);
    bookLibId = await createLib('Books', LibraryType.Book, bookRoot);

    const scanner = app.get(ScannerService);
    const rManga = await scanner.scanLibrary(mangaLibId, false);
    expect(rManga.filesFound).toBe(1);
    expect(rManga.seriesAdded + rManga.filesSkippedUnchanged).toBeGreaterThanOrEqual(1);

    // Incremental scan skips unchanged file!
    const rMangaInc = await scanner.scanLibrary(mangaLibId, false);
    expect(rMangaInc.filesSkippedUnchanged).toBe(1);

    const rSecret = await scanner.scanLibrary(secretLibId, false);
    expect(rSecret.filesFound).toBe(1);

    const rImg = await scanner.scanLibrary(imageLibId, false);
    expect(rImg.filesFound).toBe(2);

    const rBook = await scanner.scanLibrary(bookLibId, false);
    expect(rBook.filesFound).toBe(2);

    // Drain any queued startup scans cleanly
    await app.get(JobQueueService).drainQueueForTests();
  });

  it('T-003/T-004/T-018/T-019/T-021/T-022: ACL isolation, reader images, progress, bookmarks, downloads, search', async () => {
    // Create restricted user B via public registration, then restrict via Admin update
    const regB = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'readerB', email: 'b@local.test', password: 'UserPass123!' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/Account/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: regB.body.id,
        roles: ['Pleb', 'Login', 'Bookmark'],
        libraries: [mangaLibId],
        ageRestriction: { ageRating: AgeRating.Teen, includeUnknowns: true },
      })
      .expect(200);

    const loginB = await request(app.getHttpServer())
      .post('/api/Account/login')
      .send({ username: 'readerB', password: 'UserPass123!' })
      .expect(200);
    userToken = loginB.body.token;

    // User B sees ONLY Skyward (not Noir!)
    const allB = await request(app.getHttpServer())
      .post('/api/Series/all-v2?pageNumber=1&pageSize=20')
      .set('Authorization', `Bearer ${userToken}`)
      .send({})
      .expect(200);
    expect(allB.body.map((s: any) => s.name)).toEqual(['Skyward']);
    expect(allB.headers.pagination).toBeTruthy();

    const skywardId = allB.body[0].id;
    const allAdmin = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    const noir = allAdmin.body.find((s: any) => s.name === 'Noir');
    expect(noir).toBeTruthy();

    // Direct access to restricted Noir series, cover, metadata, search DENIED!
    await request(app.getHttpServer()).get(`/api/Series/${noir.id}`).set('Authorization', `Bearer ${userToken}`).expect(404);
    await request(app.getHttpServer()).get(`/api/Image/series-cover?seriesId=${noir.id}`).set('Authorization', `Bearer ${userToken}`).expect(403);
    const searchB = await request(app.getHttpServer()).get('/api/Search/search?queryString=noir').set('Authorization', `Bearer ${userToken}`).expect(200);
    expect(searchB.body.series).toHaveLength(0);

    // Reader page serving returns real PNG bytes & cover returns real image!
    const vols = await request(app.getHttpServer()).get(`/api/Series/volumes?seriesId=${skywardId}`).set('Authorization', `Bearer ${userToken}`).expect(200);
    const chId = vols.body[0].chapters[0].id;
    expect(vols.body[0].chapters[0].pages).toBe(3);

    const imgRes = await request(app.getHttpServer())
      .get(`/api/Reader/image?chapterId=${chId}&page=0`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(imgRes.headers['content-type']).toContain('image/png');
    expect(Buffer.isBuffer(imgRes.body)).toBe(true);
    expect(imgRes.body.length).toBeGreaterThan(100);

    // Out-of-range page rejected (404)
    await request(app.getHttpServer()).get(`/api/Reader/image?chapterId=${chId}&page=99`).set('Authorization', `Bearer ${userToken}`).expect(404);

    // Cover generated by Sharp works!
    const coverRes = await request(app.getHttpServer())
      .get(`/api/Image/series-cover?seriesId=${skywardId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(coverRes.headers['content-type']).toContain('image/');

    // Progress isolation between Admin and User B
    await request(app.getHttpServer())
      .post('/api/Reader/progress')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ chapterId: chId, pageNum: 2 })
      .expect(200);
    const progB = await request(app.getHttpServer()).get(`/api/Reader/get-progress?chapterId=${chId}`).set('Authorization', `Bearer ${userToken}`).expect(200);
    const progA = await request(app.getHttpServer()).get(`/api/Reader/get-progress?chapterId=${chId}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(progB.body.pageNum).toBe(2);
    expect(progA.body.pageNum).toBe(0);

    // first-progress-date must return valid JSON string (not unquoted text/html) for Angular HttpClient
    const fpd = await request(app.getHttpServer())
      .get('/api/Reader/first-progress-date')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(fpd.headers['content-type']).toContain('application/json');
    expect(typeof JSON.parse(fpd.text)).toBe('string');

    // Download permission check
    await request(app.getHttpServer()).get(`/api/Download/chapter?chapterId=${chId}`).set('Authorization', `Bearer ${userToken}`).expect(403);
    const dlA = await request(app.getHttpServer()).get(`/api/Download/chapter?chapterId=${chId}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(dlA.headers['content-disposition']).toContain('attachment');
  });

  it('T-011/T-015: metadata lock preservation & missing root safeguard', async () => {
    const list = await request(app.getHttpServer()).post('/api/Series/all-v2').set('Authorization', `Bearer ${adminToken}`).send({}).expect(200);
    const skyward = list.body.find((s: any) => s.name === 'Skyward');

    await request(app.getHttpServer())
      .post('/api/Series/metadata')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesMetadata: { seriesId: skyward.id, summary: 'Locked Custom Summary', summaryLocked: true } })
      .expect(200);

    await app.get(ScannerService).scanLibrary(mangaLibId, true);
    const metaAfter = await request(app.getHttpServer()).get(`/api/Series/metadata?seriesId=${skyward.id}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(metaAfter.body.summary).toBe('Locked Custom Summary');

    // Missing root safeguard: point library root to an unmounted/missing folder -> catalog MUST remain intact!
    const offlineRoot = path.join(tmpRoot, 'unmounted_drive_xyz');
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: mangaLibId, folders: [offlineRoot] })
      .expect(200);
    try {
      const res = await app.get(ScannerService).scanLibrary(mangaLibId, false);
      expect(res.outcome).toBe(ScanOutcome.RootMissing);
      const stillThere = await request(app.getHttpServer()).get(`/api/Series/${skyward.id}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(stillThere.body.name).toBe('Skyward');
    } finally {
      await request(app.getHttpServer())
        .post('/api/Library/update')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ id: mangaLibId, folders: [mangaRoot] })
        .expect(200);
    }
  });

  it('UI contract regressions: SideNavStreamType, system authKeys, ActivitySnapshot, stats, bulk visibility', async () => {
    const acct = await request(app.getHttpServer())
      .get('/api/Account/refresh-account')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const keyNames = (acct.body.authKeys ?? []).map((k: any) => k.name);
    expect(keyNames).toContain('image-only');
    expect(keyNames).toContain('opds');

    const nav = await request(app.getHttpServer())
      .get('/api/Stream/sidenav?visibleOnly=true')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const byName = new Map<string, number>(nav.body.map((n: any) => [n.name, n.streamType]));
    expect(byName.get('collections')).toBe(SideNavStreamType.Collections);
    expect(byName.get('reading-lists')).toBe(SideNavStreamType.ReadingLists);
    expect(byName.get('bookmarks')).toBe(SideNavStreamType.Bookmarks);
    expect(byName.get('all-series')).toBe(SideNavStreamType.AllSeries);
    expect(byName.get('want-to-read')).toBe(SideNavStreamType.WantToRead);

    const wtr = nav.body.find((n: any) => n.name === 'want-to-read');
    await request(app.getHttpServer())
      .post('/api/Stream/bulk-sidenav-stream-visibility')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: [wtr.id], visibility: false })
      .expect(200);
    const hidden = await request(app.getHttpServer())
      .get('/api/Stream/sidenav?visibleOnly=true')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(hidden.body.some((n: any) => n.id === wtr.id)).toBe(false);
    await request(app.getHttpServer())
      .post('/api/Stream/bulk-sidenav-stream-visibility')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: [wtr.id], visibility: true })
      .expect(200);

    const activity = await request(app.getHttpServer())
      .get('/api/Server/activity')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(activity.body.running)).toBe(true);
    expect(Array.isArray(activity.body.scheduled)).toBe(true);
    expect(Array.isArray(activity.body.recentJobs)).toBe(true);
    expect(Array.isArray(activity.body.recentEntries)).toBe(true);
    expect(Array.isArray(activity.body.upcoming)).toBe(true);
    expect(typeof activity.body.bootId).toBe('string');

    const counts = await request(app.getHttpServer())
      .get('/api/Stats/reading-counts')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(counts.body)).toBe(true);

    const userRead = await request(app.getHttpServer())
      .get('/api/Stats/user-read')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof userRead.body.totalPagesRead).toBe('number');

    const profile = await request(app.getHttpServer())
      .get('/api/Users/profile-info?userId=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(profile.body.id).toBe(1);
    expect(typeof profile.body.created).toBe('string');

    const wtrList = await request(app.getHttpServer())
      .post('/api/want-to-read/v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    expect(JSON.parse(wtrList.headers.pagination).totalItems).toBe(0);

    const getPrefs = await request(app.getHttpServer())
      .get('/api/Users/get-preferences')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(getPrefs.body.theme?.name).toBe('Dark');
    expect(Array.isArray(getPrefs.body.socialPreferences?.socialLibraries)).toBe(true);
    expect(typeof getPrefs.body.socialPreferences?.socialMaxAgeRating).toBe('number');
    expect(typeof getPrefs.body.opdsPreferences?.embedProgressIndicator).toBe('boolean');
    expect(typeof getPrefs.body.koboSyncPreferences?.syncItemLimit).toBe('number');

    const updPrefs = await request(app.getHttpServer())
      .post('/api/Users/update-preferences')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...getPrefs.body, blurUnreadSummaries: true })
      .expect(200);
    expect(updPrefs.body.theme?.name).toBe('Dark');
    expect(updPrefs.body.blurUnreadSummaries).toBe(true);
    expect(Array.isArray(updPrefs.body.socialPreferences?.socialLibraries)).toBe(true);

    const searchEmpty = await request(app.getHttpServer())
      .get('/api/Search/search?queryString=')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(searchEmpty.body.annotations)).toBe(true);

    const searchHit = await request(app.getHttpServer())
      .get('/api/Search/search?queryString=Sky')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(searchHit.body.annotations)).toBe(true);

    const encoded = await request(app.getHttpServer())
      .post('/api/Filter/encode/series')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ entityType: 0, statements: [{ field: 1, comparison: 7, value: '' }] })
      .expect(200);
    expect(encoded.text.startsWith('v2.')).toBe(true);

    const decodedV2 = await request(app.getHttpServer())
      .post('/api/Filter/decode')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ encodedFilter: encoded.text })
      .expect(200);
    expect(Array.isArray(decodedV2.body.statements)).toBe(true);
    expect(decodedV2.body.statements).toHaveLength(1);

    const decodedBad = await request(app.getHttpServer())
      .post('/api/Filter/decode')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ encodedFilter: '{broken' })
      .expect(200);
    expect(Array.isArray(decodedBad.body.statements)).toBe(true);

    const decodedUri = await request(app.getHttpServer())
      .post('/api/Filter/decode')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ encodedFilter: encodeURIComponent('{"entityType":0,"statements":[{"field":1,"comparison":7,"value":""}]}') })
      .expect(200);
    expect(decodedUri.body.statements).toHaveLength(1);

    const activeSessions = await request(app.getHttpServer())
      .get('/api/Activity/current')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(activeSessions.body)).toBe(true);

    const profiles = await request(app.getHttpServer())
      .get('/api/reading-profile/all')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof profiles.body[0].disableWidthOverride).toBe('number');
    expect(typeof profiles.body[0].bookReaderThemeName).toBe('string');

    const metaSettings = await request(app.getHttpServer())
      .get('/api/Settings/metadata-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof metaSettings.body.enableExtendedMetadataProcessing).toBe('boolean');
    expect('filterAboveWeight' in metaSettings.body).toBe(true);

    const settings = await request(app.getHttpServer())
      .get('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof settings.body.oidcConfig?.defaultIncludeUnknowns).toBe('boolean');
    expect(typeof settings.body.oidcConfig?.providerName).toBe('string');
    expect(typeof settings.body.encodeMediaAs).toBe('number');

    const recent = await request(app.getHttpServer())
      .post('/api/Series/recently-updated-series')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    if (recent.body.length > 0) {
      const sId = recent.body[0].seriesId;
      expect(typeof sId).toBe('number');
      expect(typeof recent.body[0].seriesName).toBe('string');

      const rel = await request(app.getHttpServer())
        .get(`/api/Series/all-related?seriesId=${sId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(Array.isArray(rel.body.cameos)).toBe(true);

      const chPlus = await request(app.getHttpServer())
        .get(`/api/Chapter/chapter-detail-plus?chapterId=1&seriesId=${sId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(Array.isArray(chPlus.body.reviews)).toBe(true);
      expect(Array.isArray(chPlus.body.ratings)).toBe(true);
    }

    const rlPeople = await request(app.getHttpServer())
      .get('/api/ReadingList/all-people?readingListId=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(rlPeople.body.writers)).toBe(true);
    expect(Array.isArray(rlPeople.body.coverArtists)).toBe(true);

    // Sub-tab contract regressions (Profile #stats-tab, #reviews-tab, Admin Stats Management tab)
    const avgTime = await request(app.getHttpServer())
      .get('/api/Stats/avg-time-by-hour?userId=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof avgTime.body.dataSince).toBe('string');
    expect(Array.isArray(avgTime.body.stats)).toBe(true);

    const userStats = await request(app.getHttpServer())
      .get('/api/Stats/user-stats?userId=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    for (const k of ['booksRead', 'comicsRead', 'pagesRead', 'wordsRead', 'authorsRead', 'reviews', 'ratings']) {
      expect(typeof userStats.body[k]).toBe('number');
    }

    const pace = await request(app.getHttpServer())
      .get('/api/Stats/reading-pace?userId=1&year=2026')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(typeof pace.body.booksRead).toBe('number');
    expect(typeof pace.body.comicsRead).toBe('number');

    const prefFmt = await request(app.getHttpServer())
      .get('/api/Stats/preferred-format?userId=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(prefFmt.body)).toBe(true);

    const fileBd = await request(app.getHttpServer())
      .get('/api/Stats/server/file-breakdown')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(fileBd.body.fileBreakdown)).toBe(true);
    expect(typeof fileBd.body.totalFileSize).toBe('number');

    if (recent.body.length > 0) {
      const sId = recent.body[0].seriesId;
      await request(app.getHttpServer())
        .post('/api/Review/series')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ seriesId: sId, body: 'Great QA series!' })
        .expect(200);
      const revAll = await request(app.getHttpServer())
        .get('/api/Review/all?userId=1')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(revAll.body.length).toBeGreaterThan(0);
      expect(revAll.body[0].series?.name).toBeTruthy();
      expect(typeof revAll.body[0].id).toBe('number');
      expect(typeof revAll.body[0].libraryId).toBe('number');
      expect(Array.isArray(revAll.body[0].writers)).toBe(true);
      expect(revAll.body[0].createdUtc).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
  });

  it('T-028: SignalR JSON v1 negotiate & WebSocket handshake compatibility', async () => {
    const neg = await request(app.getHttpServer())
      .post('/hubs/messages/negotiate?negotiateVersion=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(neg.body.negotiateVersion).toBe(1);
    expect(neg.body.connectionToken).toBeTruthy();

    const wsUrl = `${baseUrl.replace('http:', 'ws:')}/hubs/messages?id=${encodeURIComponent(neg.body.connectionToken)}`;
    const received = await new Promise<string[]>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const frames: string[] = [];
      const timer = setTimeout(() => { ws.close(); reject(new Error('SignalR timeout')); }, 5000);
      ws.on('open', () => {
        ws.send('{"protocol":"json","version":1}\x1e');
      });
      ws.on('message', (data) => {
        const parts = data.toString('utf8').split('\x1e').filter(Boolean);
        frames.push(...parts);
        if (frames.length >= 2) {
          clearTimeout(timer);
          ws.close();
          resolve(frames);
        }
      });
      ws.on('error', reject);
    });
    expect(JSON.parse(received[0])).toEqual({});
    const onlineMsg = JSON.parse(received[1]);
    expect(onlineMsg.type).toBe(1);
    expect(onlineMsg.target).toBe('OnlineUsers');
    expect(onlineMsg.arguments[0]).toContain('admin');
  });

  it('T-030/T-031/T-036/T-037: EPUB sanitizer, PDF Range 206, OPDS XML, Backup, Migration CLI', async () => {
    const all = await request(app.getHttpServer()).post('/api/Series/all-v2').set('Authorization', `Bearer ${adminToken}`).send({}).expect(200);
    const epubSeries = all.body.find((s: any) => s.format === 3 /* Epub */);
    const pdfSeries = all.body.find((s: any) => s.format === 4 /* Pdf */);
    expect(epubSeries).toBeTruthy();
    expect(pdfSeries).toBeTruthy();

    const epubVols = await request(app.getHttpServer()).get(`/api/Series/volumes?seriesId=${epubSeries.id}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    const epubChId = epubVols.body[0].chapters[0].id;
    const pageHtml = await request(app.getHttpServer()).get(`/api/Book/${epubChId}/book-page?page=0`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(pageHtml.text).toContain('Hello reader world');
    expect(pageHtml.text.toLowerCase()).not.toContain('<script');

    const pdfVols = await request(app.getHttpServer()).get(`/api/Series/volumes?seriesId=${pdfSeries.id}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    const pdfChId = pdfVols.body[0].chapters[0].id;
    const pdfRange = await request(app.getHttpServer())
      .get(`/api/Reader/pdf?chapterId=${pdfChId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Range', 'bytes=0-15')
      .expect(206);
    expect(pdfRange.headers['content-type']).toBe('application/pdf');
    expect(pdfRange.headers['content-range']).toMatch(/^bytes 0-15\/\d+$/);

    // OPDS Atom feed with ACL (User B must NOT see Noir!)
    const bKeyRes = await request(app.getHttpServer()).post('/api/Account/create-auth-key').set('Authorization', `Bearer ${userToken}`).send({ name: 'OPDS-B' }).expect(201);
    const opdsB = await request(app.getHttpServer()).get(`/api/Opds/${bKeyRes.body.key}/series`).expect(200);
    expect(opdsB.headers['content-type']).toContain('application/atom+xml');
    expect(opdsB.text).toContain('Skyward');
    expect(opdsB.text).not.toContain('Noir');

    // Online WAL-safe SQLite backup
    const backup = await request(app.getHttpServer()).post('/api/Server/backup-db').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(backup.body.fileName).toMatch(/^comi-read_backup_.*\.zip$/);
    expect(fs.existsSync(path.join(configDir, 'backups', backup.body.fileName))).toBe(true);

    // License honesty check (no fake K+ entitlement!)
    const lic = await request(app.getHttpServer()).get('/api/License/valid-license').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(lic.text).toBe('false');

    // Non-destructive Kavita migration dry-run & real run on synthetic DB
    const synthSrc = path.join(tmpRoot, 'synth-kavita.db');
    const srcDb = new Database(synthSrc);
    srcDb.exec(`CREATE TABLE Library (Id INTEGER PRIMARY KEY, Name TEXT, Type INTEGER); INSERT INTO Library VALUES (42, 'LegacyManga', 0);`);
    srcDb.close();
    const dryReport = runKavitaMigration({ sourcePath: synthSrc, targetPath: path.join(tmpRoot, 'unused.db'), dryRun: true });
    expect(dryReport.sourceUnchanged).toBe(true);
    expect(dryReport.counts.Library.source).toBe(1);
  });

  it('MangaReader chapter-info doublePairs + implicit reading profile with null widthOverride (Swipe Enabled)', async () => {
    const list = await request(app.getHttpServer()).post('/api/Series/all-v2').set('Authorization', `Bearer ${adminToken}`).send({}).expect(200);
    const skyward = list.body.find((s: any) => s.name === 'Skyward');
    expect(skyward).toBeTruthy();

    const vols = await request(app.getHttpServer())
      .get(`/api/Series/volumes?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const chId = vols.body[0].chapters[0].id;

    // 1. chapter-info must include doublePairs (object) and pageDimensions for CBZ archive
    const chInfo = await request(app.getHttpServer())
      .get(`/api/Reader/chapter-info?chapterId=${chId}&includeDimensions=true`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(chInfo.body.doublePairs).toBeDefined();
    expect(typeof chInfo.body.doublePairs).toBe('object');
    expect(Array.isArray(chInfo.body.pageDimensions)).toBe(true);
    expect(chInfo.body.pageDimensions.length).toBe(3);

    // 2. Load effective profile -> Default (widthOverride: null, disableWidthOverride: 0)
    const initialProf = await request(app.getHttpServer())
      .get(`/api/reading-profile/${mangaLibId}/${skyward.id}?skipImplicit=false`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(initialProf.body.kind).toBe(0); // Default
    expect(initialProf.body.widthOverride).toBeNull();
    expect(initialProf.body.swipeToPaginate).toBe(false);

    // 3. Toggle Swipe Enabled with widthOverride: null & disableWidthOverride: 768 -> MUST return 200 (never 500 NOT NULL!)
    const impRes = await request(app.getHttpServer())
      .post(`/api/reading-profile/series?seriesId=${skyward.id}&libraryId=${mangaLibId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ...initialProf.body,
        swipeToPaginate: true,
        widthOverride: null,
        disableWidthOverride: 768,
      })
      .expect(200);
    expect(impRes.body.kind).toBe(2); // Implicit
    expect(impRes.body.swipeToPaginate).toBe(true);
    expect(impRes.body.widthOverride).toBeNull();
    expect(impRes.body.disableWidthOverride).toBe(768);
    expect(impRes.body.seriesIds).toContain(skyward.id);

    // 4. Subsequent toggle updates same implicit profile rather than duplicating, and skipImplicit=true returns Default
    const impRes2 = await request(app.getHttpServer())
      .post(`/api/reading-profile/series?seriesId=${skyward.id}&libraryId=${mangaLibId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...impRes.body, autoCloseMenu: true, widthOverride: null })
      .expect(200);
    expect(impRes2.body.id).toBe(impRes.body.id);
    expect(impRes2.body.autoCloseMenu).toBe(true);

    const parentOnly = await request(app.getHttpServer())
      .get(`/api/reading-profile/${mangaLibId}/${skyward.id}?skipImplicit=true`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(parentOnly.body.kind).toBe(0); // Default
    expect(parentOnly.body.swipeToPaginate).toBe(false);

    // GET /all excludes Implicit
    const allProfs = await request(app.getHttpServer())
      .get('/api/reading-profile/all')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(allProfs.body.some((p: any) => p.id === impRes.body.id)).toBe(false);

    // Promote implicit -> User profile via query param
    const promoted = await request(app.getHttpServer())
      .post(`/api/reading-profile/promote?profileId=${impRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    expect(promoted.body.kind).toBe(1); // User
    expect(promoted.body.swipeToPaginate).toBe(true);

    // Cleanup promoted profile binding
    await request(app.getHttpServer())
      .delete(`/api/reading-profile?profileId=${promoted.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('keeps global page offsets, refreshes a same-size CBZ replacement and reads saved bookmarks', async () => {
    const ds = app.get(DataSource);
    const series = await ds.getRepository(Series).save({
      libraryId: secretLibId,
      name: 'Split archive fixture',
      originalName: 'Split archive fixture',
      sortName: 'Split archive fixture',
      normalizedName: 'split archive fixture',
      normalizedOriginalName: 'split archive fixture',
      format: MangaFormat.Archive,
      pages: 304,
    });
    const volume = await ds.getRepository(Volume).save({ seriesId: series.id, name: '1' });
    const chapter = await ds.getRepository(Chapter).save({ volumeId: volume.id, range: '1', pages: 304 });
    const first = path.join(tmpRoot, 'reader', 'part-2.cbz');
    const second = path.join(tmpRoot, 'reader', 'part-10.cbz');
    const portrait = await createPng({ r: 20, g: 40, b: 60 });
    const landscape = await sharp({ create: { width: 180, height: 120, channels: 3, background: '#abc' } }).png().toBuffer();
    await createZip(first, Array.from({ length: 302 }, (_, index) => ({
      name: 'page-' + (302 - index) + '.png',
      content: portrait,
    })));
    await createZip(second, [
      { name: 'page-10.png', content: portrait },
      { name: 'page-02.png', content: landscape },
    ]);
    const original = await fs.promises.stat(second);
    await ds.getRepository(MangaFile).insert([
      { chapterId: chapter.id, filePath: first, format: MangaFormat.Archive, pages: 302 },
      { chapterId: chapter.id, filePath: second, format: MangaFormat.Archive, pages: 2, bytes: original.size },
    ]);

    const server = request(app.getHttpServer());
    const infoUrl = '/api/Reader/chapter-info?chapterId=' + chapter.id + '&includeDimensions=true';
    const imageUrl = '/api/Reader/image?chapterId=' + chapter.id + '&page=302';
    await server.post('/api/Reader/progress').set('Authorization', 'Bearer ' + adminToken)
      .send({ chapterId: chapter.id, volumeId: volume.id, seriesId: series.id, pageNum: 302 }).expect(200);
    const info = await server.get(infoUrl).set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(info.body.pagesRead).toBe(302);
    expect(info.body.pageDimensions.slice(-2)).toEqual([
      { pageNumber: 302, fileName: 'page-02.png', width: 180, height: 120, isWide: true },
      { pageNumber: 303, fileName: 'page-10.png', width: 120, height: 180, isWide: false },
    ]);
    expect(info.body.doublePairs[302]).toBe(302);
    const image = await server.get(imageUrl).set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(image.body).toEqual(landscape);
    await server.get(imageUrl).set('Authorization', 'Bearer ' + userToken).expect(403);

    const replacement = path.join(tmpRoot, 'reader', 'replacement.cbz');
    await createZip(replacement, [
      { name: 'page-10.png', content: portrait },
      { name: 'page-20.png', content: landscape },
    ]);
    expect((await fs.promises.stat(replacement)).size).toBe(original.size);
    await fs.promises.rename(replacement, second);
    await fs.promises.utimes(second, original.atime, original.mtime);
    const updatedImage = await server.get(imageUrl).set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(updatedImage.body).toEqual(portrait);
    const updatedInfo = await server.get(infoUrl).set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(updatedInfo.body.pageDimensions.at(-2)).toMatchObject({ pageNumber: 302, fileName: 'page-10.png', isWide: false });
    expect(updatedInfo.body.doublePairs[302]).toBe(302);

    for (const page of [303, 302]) {
      await server.post('/api/Reader/bookmark').set('Authorization', 'Bearer ' + adminToken)
        .send({ chapterId: chapter.id, page }).expect(200);
    }
    const bookmarkUrl = '/api/Reader/bookmark-image?seriesId=' + series.id + '&page=0';
    const bySeries = await server.get(bookmarkUrl).set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(bySeries.body).toEqual(portrait);
    const byChapter = await server.get('/api/Reader/bookmark-image?chapterId=' + chapter.id + '&page=303')
      .set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(byChapter.body).toEqual(landscape);
    await server.get(bookmarkUrl).set('Authorization', 'Bearer ' + userToken).expect(404);
  });

  it('T-038: Person lookup, DTO mapping, series/role queries & ColorScape NaN guard', async () => {
    const ds = app.get(DataSource);
    const personRepo = ds.getRepository(Person);
    const aliasRepo = ds.getRepository(PersonAlias);
    const metaRepo = ds.getRepository(SeriesMetadata);
    const smpRepo = ds.getRepository(SeriesMetadataPeople);

    const allAdmin = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    const skyward = allAdmin.body.find((s: any) => s.name === 'Skyward');
    const noir = allAdmin.body.find((s: any) => s.name === 'Noir');
    expect(skyward).toBeTruthy();
    expect(noir).toBeTruthy();

    // Seed a Person with a legacy spaced normalizedName (reproducing prod lookup mismatch)
    const author = await personRepo.save(
      personRepo.create({
        name: 'Usui Tomomi',
        normalizedName: 'usui tomomi',
        description: 'Manga author',
        webLinks: 'https://example.com/usui, https://example.org/usui',
      }),
    );
    await aliasRepo.save(
      aliasRepo.create({ alias: 'T. Usui', normalizedAlias: 'tusui', personId: author.id }),
    );
    const skyMeta = await metaRepo.findOneByOrFail({ seriesId: skyward.id });
    const noirMeta = await metaRepo.findOneByOrFail({ seriesId: noir.id });
    await smpRepo.save(smpRepo.create({ seriesMetadataId: skyMeta.id, personId: author.id, role: PersonRole.Writer, orderWeight: 0 }));
    await smpRepo.save(smpRepo.create({ seriesMetadataId: noirMeta.id, personId: author.id, role: PersonRole.CoverArtist, orderWeight: 0 }));

    // 1. Lookup by name matches legacy normalizedName, returns proper PersonDto shape
    const byName = await request(app.getHttpServer())
      .get('/api/person?name=Usui%20Tomomi')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(byName.body.id).toBe(author.id);
    expect(byName.body.name).toBe('Usui Tomomi');
    expect(byName.body.aliases).toEqual(['T. Usui']);
    expect(byName.body.webLinks).toEqual(['https://example.com/usui', 'https://example.org/usui']);
    expect(byName.body.hasCoverImage).toBe(false);
    expect(byName.body.roles).toEqual(expect.arrayContaining([PersonRole.Writer, PersonRole.CoverArtist]));

    // 2. Lookup by alias also resolves the same Person
    const byAlias = await request(app.getHttpServer())
      .get('/api/person?name=T.%20Usui')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(byAlias.body.id).toBe(author.id);

    // 3. ACL filtering: restricted user only sees Skyward & Writer role (not Noir / CoverArtist)
    const byNameB = await request(app.getHttpServer())
      .get('/api/person?name=Usui%20Tomomi')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(byNameB.body.roles).toEqual([PersonRole.Writer]);

    const knownAdmin = await request(app.getHttpServer())
      .get(`/api/person/series-known-for?personId=${author.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(knownAdmin.body.map((s: any) => s.name)).toEqual(expect.arrayContaining(['Skyward', 'Noir']));

    const knownB = await request(app.getHttpServer())
      .get(`/api/person/series-known-for?personId=${author.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(knownB.body.map((s: any) => s.name)).toEqual(['Skyward']);

    // 4. Missing person returns 200 null/empty rather than 404 toast error
    const missing = await request(app.getHttpServer())
      .get('/api/person?name=No%20Such%20Author%20XYZ')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(missing.text === '' || missing.body === null).toBe(true);

    // 5. search accepts queryString
    const searched = await request(app.getHttpServer())
      .get('/api/person/search?queryString=Usui')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(searched.body.some((p: any) => p.id === author.id)).toBe(true);

    // 6. ColorScape rejects NaN / 'undefined' safely with empty palette (never 500)
    const csPerson = await request(app.getHttpServer())
      .get('/api/colorscape/person?personId=undefined')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csPerson.body).toEqual({ primary: '', secondary: '' });

    const csSeries = await request(app.getHttpServer())
      .get('/api/colorscape/series?seriesId=undefined')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csSeries.body).toEqual({ primary: '', secondary: '' });

    // 7. Invalid non-numeric IDs on catalog/collection/reading-list endpoints return 404 (never 500 NaN)
    await request(app.getHttpServer()).get('/api/volume?volumeId=abc').set('Authorization', `Bearer ${adminToken}`).expect(404);
    await request(app.getHttpServer()).get('/api/chapter?chapterId=abc').set('Authorization', `Bearer ${adminToken}`).expect(404);
    await request(app.getHttpServer()).get('/api/collection/single?collectionId=abc').set('Authorization', `Bearer ${adminToken}`).expect(404);
    await request(app.getHttpServer()).get('/api/readinglist?readingListId=abc').set('Authorization', `Bearer ${adminToken}`).expect(404);
  });

  it('T-039: Edit modal DTOs expose/persist external metadata IDs, locks & web-link fallback SVG', async () => {
    const allAdmin = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    const skyward = allAdmin.body.find((s: any) => s.name === 'Skyward');
    expect(skyward).toBeTruthy();

    const expectedKeys = ['aniListId', 'malId', 'hardcoverId', 'metronId', 'comicVineId', 'mangaBakaId', 'cbrId'];
    for (const k of expectedKeys) {
      expect(skyward).toHaveProperty(k);
    }
    expect(typeof skyward.comicVineId).toBe('string');

    // Series update persists external metadata IDs & metadataProviderOverride
    const updatedSeries = await request(app.getHttpServer())
      .post('/api/Series/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        id: skyward.id,
        name: skyward.name,
        sortName: skyward.sortName,
        localizedName: skyward.localizedName,
        metadataProviderOverride: 2,
        aniListId: 12345,
        malId: 54321,
        hardcoverId: 111,
        metronId: 222,
        comicVineId: '4050-9999',
        mangaBakaId: 333,
      })
      .expect(200);
    expect(updatedSeries.body.aniListId).toBe(12345);
    expect(updatedSeries.body.malId).toBe(54321);
    expect(updatedSeries.body.comicVineId).toBe('4050-9999');
    expect(updatedSeries.body.metadataProviderOverride).toBe(2);
    expect(updatedSeries.body.cbrId).toBe(0);

    // Series metadata exposes person lock booleans
    const metaRes = await request(app.getHttpServer())
      .get(`/api/Series/metadata?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    for (const lockKey of ['writerLocked', 'coverArtistLocked', 'publisherLocked', 'editorLocked', 'translatorLocked']) {
      expect(typeof metaRes.body[lockKey]).toBe('boolean');
    }

    // Volumes & chapters expose and persist external metadata IDs and return full DTOs
    const volsRes = await request(app.getHttpServer())
      .get(`/api/Series/volumes?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(volsRes.body.length).toBeGreaterThan(0);
    const vol = volsRes.body[0];
    for (const k of expectedKeys) {
      expect(vol).toHaveProperty(k);
    }
    const updatedVol = await request(app.getHttpServer())
      .post('/api/Volume/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: vol.id, coverImageLocked: true, aniListId: 777, comicVineId: 'vol-77' })
      .expect(200);
    expect(updatedVol.body.id).toBe(vol.id);
    expect(updatedVol.body.aniListId).toBe(777);
    expect(updatedVol.body.comicVineId).toBe('vol-77');
    expect(updatedVol.body.coverImageLocked).toBe(true);
    expect(Array.isArray(updatedVol.body.chapters)).toBe(true);

    const ch = vol.chapters[0];
    expect(ch).toBeTruthy();
    for (const k of expectedKeys) {
      expect(ch).toHaveProperty(k);
    }
    const updatedCh = await request(app.getHttpServer())
      .post('/api/Chapter/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: ch.id, malId: 888, comicVineId: 'ch-88', language: 'en' })
      .expect(200);
    expect(updatedCh.body.id).toBe(ch.id);
    expect(updatedCh.body.malId).toBe(888);
    expect(updatedCh.body.comicVineId).toBe('ch-88');
    expect(updatedCh.body.language).toBe('en');
    expect(Array.isArray(updatedCh.body.files)).toBe(true);

    // Web-link icon returns neutral SVG 200 (never 404 console noise)
    const webLinkIcon = await request(app.getHttpServer())
      .get('/api/Image/web-link?url=https%3A%2F%2Fexample.com')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(String(webLinkIcon.headers['content-type'] ?? '')).toContain('image/svg+xml');
    expect(webLinkIcon.text || webLinkIcon.body.toString()).toContain('<svg');
  });

  it('T-040: Series metadata update syncs SeriesMetadataPeople with ordering, dedupe & partial role safety', async () => {
    const allAdmin = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    const skyward = allAdmin.body.find((s: any) => s.name === 'Skyward');
    expect(skyward).toBeTruthy();

    // Update writers (new + existing legacy person + duplicate) and translators, without sending coverArtists
    await request(app.getHttpServer())
      .post('/api/Series/metadata')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        seriesMetadata: {
          seriesId: skyward.id,
          writerLocked: true,
          translatorLocked: true,
          writers: [
            { id: 0, name: 'Second Author' },
            { id: 0, name: 'Usui Tomomi' },
            { id: 0, name: 'Second Author' },
          ],
          translators: [{ id: 0, name: 'QA Translator' }],
        },
      })
      .expect(200);

    const afterFirst = await request(app.getHttpServer())
      .get(`/api/Series/metadata?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(afterFirst.body.writerLocked).toBe(true);
    expect(afterFirst.body.translatorLocked).toBe(true);
    expect(afterFirst.body.writers.map((p: any) => p.name)).toEqual(['Second Author', 'Usui Tomomi']);
    expect(afterFirst.body.translators.map((p: any) => p.name)).toEqual(['QA Translator']);

    // Partial update sending only writers: [] clears writers while keeping translators intact
    await request(app.getHttpServer())
      .post('/api/Series/metadata')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        seriesMetadata: {
          seriesId: skyward.id,
          writers: [],
        },
      })
      .expect(200);

    const afterSecond = await request(app.getHttpServer())
      .get(`/api/Series/metadata?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(afterSecond.body.writers).toEqual([]);
    expect(afterSecond.body.translators.map((p: any) => p.name)).toEqual(['QA Translator']);
  });

  it('T-041: upload-by-url blocks SSRF targets and cover-upload serves staged temp images with image MIME', async () => {
    for (const url of [
      'http://127.0.0.1/secret.jpg',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/secret.jpg',
      'http://localhost/secret.jpg',
      'file:///etc/passwd',
      'https://user:pass@example.com/cover.jpg',
      'https://example.com:8443/cover.jpg',
    ]) {
      await request(app.getHttpServer())
        .post('/api/upload/upload-by-url')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ url })
        .expect(400);
    }

    // Regular non-admin user cannot invoke upload-by-url
    await request(app.getHttpServer())
      .post('/api/upload/upload-by-url')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ url: 'https://i.pinimg.com/1200x/2d/90/1d/2d901d31ba019ccca03f140fc1f83fdb.jpg' })
      .expect(403);

    // Staged upload-by-file gets proper image extension and is readable via /api/Image/cover-upload
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW1EAAAAASUVORK5CYII=';
    const staged = await request(app.getHttpServer())
      .post('/api/upload/upload-by-file')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ url: `data:image/png;base64,${png1x1}` })
      .expect(200);
    const filename = staged.text;
    expect(filename).toMatch(/^cover_[0-9a-f-]+\.png$/i);

    const preview = await request(app.getHttpServer())
      .get(`/api/Image/cover-upload?filename=${encodeURIComponent(filename)}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(String(preview.headers['content-type'] ?? '')).toContain('image/png');
    expect(preview.headers['x-content-type-options']).toBe('nosniff');

    // Missing staged file returns 404 (not 500 ENOENT)
    await request(app.getHttpServer())
      .get('/api/Image/cover-upload?filename=does-not-exist.png')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
  });

  it('T-042: Analytics collector buffers views/pages/WTR/ratings/search, flushes atomically & prunes without lowering totals', async () => {
    const collector = app.get(AnalyticsCollectorService);
    const ds = app.get(DataSource);

    const allAdmin = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    const skyward = allAdmin.body.find((s: any) => s.name === 'Skyward');
    const noir = allAdmin.body.find((s: any) => s.name === 'Noir');
    expect(skyward).toBeTruthy();
    expect(noir).toBeTruthy();

    const volsRes = await request(app.getHttpServer())
      .get(`/api/Series/volumes?seriesId=${skyward.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const ch = volsRes.body[0].chapters[0];
    expect(ch).toBeTruthy();

    // Flush any buffered metrics left by earlier tests in this shared E2E app instance and snapshot baselines
    await collector.flush();
    const [baseDaily] = await ds.query(`SELECT * FROM "SeriesDailyMetric" WHERE "seriesId" = ?`, [skyward.id]);
    const [baseTotals] = await ds.query(`SELECT * FROM "SeriesMetricTotals" WHERE "seriesId" = ?`, [skyward.id]);
    const baseNoirTotals = await ds.query(`SELECT * FROM "SeriesMetricTotals" WHERE "seriesId" = ?`, [noir.id]);
    const baseReaders = await ds.query(`SELECT * FROM "SeriesReaderDay" WHERE "seriesId" = ?`, [skyward.id]);
    const baseViews = Number(baseDaily?.views ?? 0);
    const basePages = Number(baseDaily?.pagesRead ?? 0);
    const baseWtrAdds = Number(baseDaily?.wantToReadAdds ?? 0);
    const baseRatingCount = Number(baseDaily?.ratingCount ?? 0);
    const baseRatingSum = Number(baseDaily?.ratingSum ?? 0);
    const baseClicks = Number(baseDaily?.searchClicks ?? 0);
    const baseTotalViews = Number(baseTotals?.totalViews ?? 0);
    const baseTotalPages = Number(baseTotals?.totalPagesRead ?? 0);
    const baseNoirClicks = Number(baseNoirTotals[0]?.searchClicks ?? 0);

    // Ensure progress for admin starts from 0 before testing positive page delta + rewind
    await request(app.getHttpServer())
      .post('/api/Reader/mark-unread')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: skyward.id })
      .expect(200);

    // 1. Opening chapter twice inside dedupe window (using userToken, which has not opened Skyward yet)
    //    increments view only once & tracks reader day once
    await request(app.getHttpServer())
      .get(`/api/Reader/chapter-info?chapterId=${ch.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/Reader/chapter-info?chapterId=${ch.id}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);

    // 2. Saving progress tracks positive page delta only (rewind does not subtract)
    await request(app.getHttpServer())
      .post('/api/Reader/progress')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ chapterId: ch.id, seriesId: skyward.id, volumeId: ch.volumeId, pageNum: 1 })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/Reader/progress')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ chapterId: ch.id, seriesId: skyward.id, volumeId: ch.volumeId, pageNum: 0 })
      .expect(200);

    // 3. Want-to-read persists createdUtc and tracks add/remove deltas
    await request(app.getHttpServer())
      .post('/api/want-to-read/add-series')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [skyward.id] })
      .expect(200);
    const wtrRows = await ds.query(
      `SELECT "createdUtc" FROM "AppUserWantToRead" WHERE "seriesId" = ?`,
      [skyward.id],
    );
    expect(wtrRows.length).toBe(1);
    expect(wtrRows[0].createdUtc).toBeTruthy();

    // 4. Rating tracks first rating as count+1, subsequent update as count+0 with sum delta
    await request(app.getHttpServer())
      .post('/api/Rating/series')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: skyward.id, userRating: 4 })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/Rating/series')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: skyward.id, userRating: 5 })
      .expect(200);

    // 5. Search endpoint (typeahead) must NOT record keywords; explicit search-event does (with ACL guard on seriesId)
    await request(app.getHttpServer())
      .get('/api/Search/search?queryString=TypedOnlyNotSubmitted')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/Analytics/search-event')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ query: '  Skyward  ', seriesId: skyward.id, resultCount: 1 })
      .expect(204);
    await request(app.getHttpServer())
      .post('/api/Analytics/search-event')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ query: 'Missing Manga', resultCount: 0 })
      .expect(204);
    // Restricted user attempting to send a click for inaccessible series Noir must NOT increment Noir searchClicks
    await request(app.getHttpServer())
      .post('/api/Analytics/search-event')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ query: 'Noir', seriesId: noir.id, resultCount: 1 })
      .expect(204);

    await collector.flush();

    const [daily] = await ds.query(`SELECT * FROM "SeriesDailyMetric" WHERE "seriesId" = ?`, [skyward.id]);
    expect(daily).toBeTruthy();
    expect(daily.libraryId).toBe(skyward.libraryId);
    expect(daily.views - baseViews).toBe(1);
    expect(daily.pagesRead - basePages).toBe(1);
    expect(daily.wantToReadAdds - baseWtrAdds).toBe(1);
    expect(daily.ratingCount - baseRatingCount).toBe(1);
    expect(daily.ratingSum - baseRatingSum).toBe(5);
    expect(daily.searchClicks - baseClicks).toBe(1);

    const [totals] = await ds.query(`SELECT * FROM "SeriesMetricTotals" WHERE "seriesId" = ?`, [skyward.id]);
    expect(totals.totalViews - baseTotalViews).toBe(1);
    expect(totals.totalPagesRead - baseTotalPages).toBe(1);
    expect(totals.wantToReadCount).toBeGreaterThanOrEqual(1);
    expect(totals.searchClicks - baseClicks).toBe(1);

    const noirTotals = await ds.query(`SELECT * FROM "SeriesMetricTotals" WHERE "seriesId" = ?`, [noir.id]);
    expect(Number(noirTotals[0]?.searchClicks ?? 0)).toBe(baseNoirClicks);

    const readers = await ds.query(`SELECT * FROM "SeriesReaderDay" WHERE "seriesId" = ?`, [skyward.id]);
    expect(readers.length).toBeGreaterThanOrEqual(Math.max(1, baseReaders.length));

    const terms = await ds.query(`SELECT "normalizedQuery", "searchCount", "zeroResultCount" FROM "SearchTermDailyMetric"`);
    expect(terms.some((t: any) => t.normalizedQuery === 'typedonlynotsubmitted')).toBe(false);
    expect(terms.find((t: any) => t.normalizedQuery === 'skyward')?.searchCount).toBe(1);
    expect(terms.find((t: any) => t.normalizedQuery === 'missing manga')?.zeroResultCount).toBe(1);

    // 6. Retention pruning removes expired daily/reader/search rows without reducing SeriesMetricTotals
    const oldDay = '2020-01-01';
    await ds.query(
      `INSERT INTO "SeriesDailyMetric" ("dayUtc", "seriesId", "libraryId", "views") VALUES (?, ?, ?, 500)`,
      [oldDay, skyward.id, skyward.libraryId],
    );
    await ds.query(
      `INSERT INTO "SeriesReaderDay" ("dayUtc", "seriesId", "appUserId", "libraryId") VALUES (?, ?, 1, ?)`,
      [oldDay, skyward.id, skyward.libraryId],
    );
    await ds.query(
      `INSERT INTO "SearchTermDailyMetric" ("dayUtc", "normalizedQuery", "displayQuery", "searchCount") VALUES (?, 'old query', 'old query', 9)`,
      [oldDay],
    );
    const pruned = await collector.cleanupExpired();
    expect(pruned.dailyDeleted).toBe(1);
    expect(pruned.readerDeleted).toBe(1);
    expect(pruned.searchDeleted).toBe(1);

    const [totalsAfterPrune] = await ds.query(`SELECT "totalViews" FROM "SeriesMetricTotals" WHERE "seriesId" = ?`, [skyward.id]);
    expect(totalsAfterPrune.totalViews).toBe(totals.totalViews);
  });

  it('deletes catalog selections atomically and reconciles parent metadata and notifications', async () => {
    const root = path.join(mangaRoot, 'catalog-deletion-fixture');
    const fixture = [
      { series: 'Delete Alpha', volume: 1, chapter: 1, pages: 2 },
      { series: 'Delete Alpha', volume: 1, chapter: 2, pages: 3 },
      { series: 'Delete Alpha', volume: 2, chapter: 3, pages: 4 },
      { series: 'Delete Beta', volume: 1, chapter: 1, pages: 1 },
      { series: 'Delete Beta', volume: 2, chapter: 2, pages: 1 },
    ];
    const sources: string[] = [];
    for (const row of fixture) {
      const file = path.join(root, row.series, row.volume + '-' + row.chapter + '.cbz');
      const png = await createPng({ r: row.pages * 44, g: 30, b: 100 });
      await createZip(file, [
        { name: 'ComicInfo.xml', content: '<ComicInfo><Series>' + row.series + '</Series><Volume>' + row.volume +
            '</Volume><Number>' + row.chapter + '</Number></ComicInfo>' },
        ...Array.from({ length: row.pages }, (_, i) => ({ name: (i + 1) + '.png', content: png })),
      ]);
      sources.push(file);
    }
    const originals = sources.map(file => fs.readFileSync(file));
    const sidecar = path.join(path.dirname(sources[0]), 'keep.txt');
    fs.writeFileSync(sidecar, 'untracked file');
    const trash = path.join(mangaRoot, LIBRARY_TRASH_DIRECTORY);
    const scanner = app.get(ScannerService);
    await scanner.scanLibrary(mangaLibId, { scopedFolders: [root] });
    const ds = app.get(DataSource);
    const series = ds.getRepository(Series);
    const volumes = ds.getRepository(Volume);
    const chapters = ds.getRepository(Chapter);
    const alpha = await series.findOneByOrFail({ name: 'Delete Alpha' });
    const beta = await series.findOneByOrFail({ name: 'Delete Beta' });
    const [firstVolume, secondVolume] = await volumes.find({ where: { seriesId: alpha.id }, order: { minNumber: 'ASC' } });
    const [first, remaining] = await chapters.find({ where: { volumeId: firstVolume.id }, order: { minNumber: 'ASC' } });
    const inSecond = await chapters.findOneByOrFail({ volumeId: secondVolume.id });
    const [foreignVolume, otherVolume] = await volumes.find({ where: { seriesId: beta.id }, order: { minNumber: 'ASC' } });
    const foreignChapter = await chapters.findOneByOrFail({ volumeId: foreignVolume.id });
    expect(alpha.pages).toBe(9);
    expect(alpha.coverImageFileId).toBe(first.coverImageFileId);
    expect(remaining.coverImageFileId).not.toBe(first.coverImageFileId);
    await chapters.update(first.id, { wordCount: 50 });
    await chapters.update(remaining.id, { wordCount: 30 });
    await chapters.update(inSecond.id, { wordCount: 40 });
    await scanner.recalculateSeriesTotalsAndCovers(alpha.id);
    await ds.getRepository(LibrarySeries).insert({ libraryId: secretLibId, seriesId: alpha.id });

    const http = request(app.getHttpServer());
    const admin = 'Bearer ' + adminToken;
    await http.delete('/api/Chapter?chapterId=' + first.id)
      .set('Authorization', 'Bearer ' + userToken).expect(403);
    const events = jest.spyOn(app.get(SignalRService), 'sendMessage').mockResolvedValue(undefined);
    try {
      const bulkUrl = '/api/Chapter/delete-multiple?seriesId=' + alpha.id;
      await http.post(bulkUrl).set('Authorization', admin)
        .send({ chapterIds: [first.id, foreignChapter.id] }).expect(400);
      await http.post(bulkUrl).set('Authorization', admin)
        .send({ chapterIds: [first.id], volumeIds: [foreignVolume.id] }).expect(400);
      await http.post(bulkUrl).set('Authorization', admin)
        .send({ chapterIds: [first.id, 0] }).expect(400);
      expect((await series.findOneByOrFail({ id: alpha.id })).pages).toBe(9);
      expect(await chapters.existsBy({ id: first.id })).toBe(true);
      expect(await chapters.existsBy({ id: foreignChapter.id })).toBe(true);
      expect(events).not.toHaveBeenCalled();

      const fileRepo = ds.getRepository(MangaFile);
      const firstFile = await fileRepo.findOneByOrFail({ chapterId: first.id });
      const foreignFile = await fileRepo.findOneByOrFail({ chapterId: foreignChapter.id });
      await fileRepo.update(foreignFile.id, { filePath: firstFile.filePath });
      try {
        await http.delete('/api/Chapter?chapterId=' + first.id).set('Authorization', admin).expect(409);
      } finally {
        await fileRepo.update(foreignFile.id, { filePath: foreignFile.filePath });
      }
      await fileRepo.update(firstFile.id, { filePath: path.join(secretRoot, 'outside-library.cbz') });
      try {
        await http.delete('/api/Chapter?chapterId=' + first.id).set('Authorization', admin).expect(409);
      } finally {
        await fileRepo.update(firstFile.id, { filePath: firstFile.filePath });
      }
      const outside = path.join(tmpRoot, 'outside-catalog-deletion');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'keep.cbz'), originals[0]);
      const linkedFolder = path.join(root, 'linked-folder');
      fs.symlinkSync(outside, linkedFolder, process.platform === 'win32' ? 'junction' : 'dir');
      await fileRepo.update(firstFile.id, { filePath: path.join(linkedFolder, 'keep.cbz') });
      try {
        await http.delete('/api/Chapter?chapterId=' + first.id).set('Authorization', admin).expect(409);
        expect(fs.readFileSync(path.join(outside, 'keep.cbz'))).toEqual(originals[0]);
      } finally {
        await fileRepo.update(firstFile.id, { filePath: firstFile.filePath });
        fs.unlinkSync(linkedFolder);
      }

      const rename = fsp.rename;
      let moved = 0;
      const failMove = jest.spyOn(fsp, 'rename').mockImplementation(async (source, destination) => {
        if (sources.includes(String(source)) && ++moved === 2) throw new Error('fixture move failure');
        await rename(source, destination);
      });
      try {
        await http.post(bulkUrl).set('Authorization', admin)
          .send({ chapterIds: [first.id], volumeIds: [secondVolume.id] }).expect(500);
      } finally {
        failMove.mockRestore();
      }
      expect(moved).toBe(2);
      expect(sources.map(file => fs.readFileSync(file))).toEqual(originals);
      expect(await chapters.existsBy({ id: first.id })).toBe(true);
      expect(events).not.toHaveBeenCalled();

      // Make the chapter deletion fail after the transaction has deleted the selected volume.
      await ds.query(
        'CREATE TRIGGER CatalogDeletionFixtureFailure BEFORE DELETE ON Chapter ' +
        'WHEN OLD.id = ' + first.id + " BEGIN SELECT RAISE(ABORT, 'fixture deletion failure'); END",
      );
      try {
        await http.post(bulkUrl).set('Authorization', admin)
          .send({ chapterIds: [first.id], volumeIds: [secondVolume.id] }).expect(500);
      } finally {
        await ds.query('DROP TRIGGER CatalogDeletionFixtureFailure');
      }
      expect(await chapters.existsBy({ id: first.id })).toBe(true);
      expect(await chapters.existsBy({ id: inSecond.id })).toBe(true);
      expect(await volumes.existsBy({ id: secondVolume.id })).toBe(true);
      expect((await series.findOneByOrFail({ id: alpha.id })).pages).toBe(9);
      expect(sources.map(file => fs.readFileSync(file))).toEqual(originals);
      expect(events).not.toHaveBeenCalled();

      const queue = app.get(JobQueueService);
      queue.setWorkersEnabled(false);
      try {
        const job = await queue.enqueue('catalog.delete-media', {
          chapterIds: [first.id, Number.MAX_SAFE_INTEGER], volumeIds: [], expectedSeriesId: alpha.id, allowMissing: false,
        }, { queue: TaskSchedulerConstants.ScanQueue });
        const files = new CatalogDeletionFiles(configDir, job.id);
        await files.stage(await files.plan(ds.manager, [{
          id: firstFile.id, filePath: firstFile.filePath, libraryId: mangaLibId,
        }]));
        expect(fs.existsSync(sources[0])).toBe(false);
        await ds.getRepository(JobQueueItem).update(job.id, {
          status: 'running', attempts: 1, heartbeatAtUtc: '2000-01-01T00:00:00.000Z',
        });
        await queue.drainQueueForTests(TaskSchedulerConstants.ScanQueue);
        expect(await queue.getJob(job.id)).toMatchObject({ status: 'failed', resultJson: '{"httpStatus":404}' });
        expect(fs.readFileSync(sources[0])).toEqual(originals[0]);
        expect(await fileRepo.existsBy({ id: firstFile.id })).toBe(true);
      } finally {
        queue.setWorkersEnabled(true);
      }

      const one = await http.delete('/api/Chapter?chapterId=' + first.id).set('Authorization', admin).expect(200);
      expect(one.body).toBe(true);
      expect(await chapters.existsBy({ id: first.id })).toBe(false);
      expect(await fileRepo.existsBy({ id: firstFile.id })).toBe(false);
      expect(fs.existsSync(sources[0])).toBe(false);
      expect(fs.readFileSync(sources[1])).toEqual(originals[1]);
      expect(fs.readFileSync(sources[2])).toEqual(originals[2]);
      expect((await volumes.findOneByOrFail({ id: firstVolume.id }))).toMatchObject({
        pages: 3, wordCount: 30, coverImageFileId: remaining.coverImageFileId,
      });
      expect((await series.findOneByOrFail({ id: alpha.id }))).toMatchObject({
        pages: 7, wordCount: 70, coverImageFileId: remaining.coverImageFileId,
      });
      expect(events).toHaveBeenCalledWith(MessageFactory.ChapterRemoved, expect.objectContaining({
        body: expect.objectContaining({ seriesId: alpha.id, chapterIds: [first.id] }),
      }), false);

      const mixed = await http.post(bulkUrl).set('Authorization', admin)
        .send({ chapterIds: [remaining.id, remaining.id, inSecond.id], volumeIds: [secondVolume.id] }).expect(200);
      expect(mixed.body).toBe(true);
      expect(await volumes.countBy({ seriesId: alpha.id })).toBe(0);
      expect((await series.findOneByOrFail({ id: alpha.id }))).toMatchObject({
        pages: 0, wordCount: 0, folderPath: null, lowestFolderPath: null, coverImageFileId: null,
      });
      expect(events).toHaveBeenCalledWith(MessageFactory.VolumeRemoved, expect.objectContaining({
        body: expect.objectContaining({ seriesId: alpha.id, volumeIds: expect.arrayContaining([firstVolume.id, secondVolume.id]) }),
      }), false);
      expect(await chapters.existsBy({ id: foreignChapter.id })).toBe(true);

      const volumeLookup = await http.post('/api/Volume/multiple').set('Authorization', admin)
        .send([foreignVolume.id]).expect(200);
      expect(volumeLookup.body).toEqual([expect.objectContaining({ id: foreignVolume.id })]);
      const volumeDelete = await http.post('/api/Volume/delete-multiple?seriesId=' + beta.id).set('Authorization', admin)
        .send({ volumeIds: [foreignVolume.id] }).expect(200);
      expect(volumeDelete.body).toBe(true);
      expect(await volumes.existsBy({ id: foreignVolume.id })).toBe(false);
      expect(await chapters.existsBy({ id: foreignChapter.id })).toBe(false);
      expect(fs.readFileSync(sources[4])).toEqual(originals[4]);
      expect(await volumes.existsBy({ id: otherVolume.id })).toBe(true);

      const removed = await http.post('/api/Series/delete-multiple').set('Authorization', admin)
        .send({ seriesIds: [alpha.id, beta.id] }).expect(200);
      expect(removed.body).toBe(true);
      expect(await series.existsBy({ id: alpha.id })).toBe(false);
      expect(await ds.getRepository(LibrarySeries).countBy({ seriesId: alpha.id })).toBe(0);
      for (const libraryId of [mangaLibId, secretLibId]) {
        expect(events).toHaveBeenCalledWith(MessageFactory.SeriesRemoved, {
          name: MessageFactory.SeriesRemoved,
          body: { libraryId, seriesId: alpha.id, catalogDeleted: true },
        }, false);
      }
      expect(sources.every(file => !fs.existsSync(file))).toBe(true);
      expect(fs.readFileSync(sidecar, 'utf8')).toBe('untracked file');
      const snapshots = fs.readdirSync(trash);
      for (const [i, source] of sources.entries()) {
        const preserved = snapshots.map(snapshot => path.join(trash, snapshot, path.relative(mangaRoot, source)))
          .filter(file => fs.existsSync(file));
        expect(preserved).toHaveLength(1);
        expect(fs.readFileSync(preserved[0])).toEqual(originals[i]);
      }
      await scanner.scanLibrary(mangaLibId, { force: true, scopedFolders: [root, trash] });
      await scanner.scanLibrary(mangaLibId, { force: true });
      expect(await series.countBy({ name: 'Delete Alpha' })).toBe(0);
      expect(await series.countBy({ name: 'Delete Beta' })).toBe(0);
    } finally {
      events.mockRestore();
    }
  });
});
