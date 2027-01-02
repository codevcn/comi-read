import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { Repository } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AgeRating, ImageKind, LibraryType, MangaFormat, PersonRole } from '../../src/common/enums';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import {
  Genre,
  ImageFile,
  LibrarySeries,
  Person,
  Series,
  SeriesDailyMetric,
  SeriesMetadata,
  SeriesMetadataPeople,
  SeriesMetricTotals,
} from '../../src/infrastructure/database/entities';

// 1x1 valid PNG pixel
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('Landing Carousel Admin & Public API E2E', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let librariesRoot: string;

  let adminToken: string;
  let aliceToken: string;

  let sysLibPrivate: number;
  let sysLibShared: number;
  let aliceLib: number;

  let linkedSeries: Series;
  let unlinkedSysSeries: Series;
  let unfeaturedSysSeries: Series;
  let aliceSeries: Series;

  async function seedSeriesWithCover(
    libId: number,
    name: string,
    format: MangaFormat = MangaFormat.Archive,
  ): Promise<Series> {
    const imgRepo = app.get<Repository<ImageFile>>(getRepositoryToken(ImageFile));
    const seriesRepo = app.get<Repository<Series>>(getRepositoryToken(Series));
    const libSeriesRepo = app.get<Repository<LibrarySeries>>(getRepositoryToken(LibrarySeries));
    const metaRepo = app.get<Repository<SeriesMetadata>>(getRepositoryToken(SeriesMetadata));

    const fileName = `cover-lib-${libId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    fs.writeFileSync(path.join(configDir, 'covers', fileName), TINY_PNG);

    const img = await imgRepo.save(
      imgRepo.create({
        fileName,
        kind: ImageKind.Series,
        key: `k-${name}`,
        primaryColor: '#000000',
        secondaryColor: '#000000',
      }),
    );

    const norm = name.toLowerCase();
    const s = await seriesRepo.save(
      seriesRepo.create({
        name,
        normalizedName: norm,
        sortName: name,
        originalName: name,
        normalizedOriginalName: norm,
        format,
        libraryId: libId,
        coverImageFileId: img.id,
        folderPath: path.join(librariesRoot, `lib-${libId}`, norm.replace(/\s+/g, '-')),
      }),
    );
    await metaRepo.save(metaRepo.create({ seriesId: s.id }));
    await libSeriesRepo.save(
      libSeriesRepo.create({
        libraryId: libId,
        seriesId: s.id,
        addedByUserId: null,
        addedUtc: new Date().toISOString(),
      }),
    );
    return s;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-carousel-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    librariesRoot = path.join(tmpRoot, 'libraries');
    fs.mkdirSync(path.join(configDir, 'covers'), { recursive: true });
    fs.mkdirSync(path.join(librariesRoot, 'sys-priv'), { recursive: true });
    fs.mkdirSync(path.join(librariesRoot, 'sys-shared'), { recursive: true });

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register({
          configDir,
          dbPath: path.join(configDir, 'test.db'),
          publicUrl: 'http://127.0.0.1:5000',
          librariesRoot,
          ingestStagingDir: path.join(tmpRoot, 'staging'),
          ingestMinFreeBytes: 0,
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter(true));
    await app.init();

    adminToken = (
      await request(app.getHttpServer())
        .post('/api/Account/register')
        .send({ username: 'admin', email: 'admin@test.local', password: 'StrongPassword123!' })
        .expect(201)
    ).body.token;
    aliceToken = (
      await request(app.getHttpServer())
        .post('/api/Account/register')
        .send({ username: 'alice', email: 'alice@test.local', password: 'StrongPassword123!' })
        .expect(201)
    ).body.token;

    sysLibPrivate = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Admin Private', type: LibraryType.Manga, folders: [path.join(librariesRoot, 'sys-priv')] })
        .expect(201)
    ).body.id;

    sysLibShared = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Community',
          type: LibraryType.Manga,
          isShared: true,
          folders: [path.join(librariesRoot, 'sys-shared')],
        })
        .expect(201)
    ).body.id;

    aliceLib = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ name: 'Alice Personal', type: LibraryType.Manga })
        .expect(201)
    ).body.id;

    linkedSeries = await seedSeriesWithCover(sysLibPrivate, 'Linked Manga');
    unlinkedSysSeries = await seedSeriesWithCover(sysLibPrivate, 'Private Novel', MangaFormat.Epub);
    unfeaturedSysSeries = await seedSeriesWithCover(sysLibPrivate, 'Not Featured');
    aliceSeries = await seedSeriesWithCover(aliceLib, 'Alice Secret Comic');

    // Virtually link linkedSeries into shared community library
    await request(app.getHttpServer())
      .post(`/api/Library/${sysLibShared}/series`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: linkedSeries.id })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('starts empty with noindex header', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/public/landing-carousel')
      .expect(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.body).toEqual({ items: [] });
  });

  it('blocks non-admin access to admin landing carousel endpoints', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/admin/landing-carousel/candidates')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .put('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ seriesIds: [linkedSeries.id] })
      .expect(403);
  });

  it('excludes non-admin personal series from candidates and rejects saving them', async () => {
    const cand = await request(app.getHttpServer())
      .get('/api/admin/landing-carousel/candidates')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const ids = cand.body.items.map((x: any) => x.seriesId);
    expect(ids).toContain(linkedSeries.id);
    expect(ids).toContain(unlinkedSysSeries.id);
    expect(ids).not.toContain(aliceSeries.id);

    await request(app.getHttpServer())
      .put('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [aliceSeries.id] })
      .expect(403);
  });

  it('returns curated minimal DTO preferring isShared libraryId and allowlists public covers', async () => {
    const saved = await request(app.getHttpServer())
      .put('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [linkedSeries.id, unlinkedSysSeries.id] })
      .expect(200);

    expect(saved.body.items).toHaveLength(2);
    expect(saved.body.items[0].publicLibraryId).toBe(sysLibShared);
    expect(saved.body.items[0].publicLibraryIsShared).toBe(true);
    expect(saved.body.items[1].publicLibraryId).toBe(sysLibPrivate);
    expect(saved.body.items[1].publicLibraryIsShared).toBe(false);

    const pub = await request(app.getHttpServer())
      .get('/api/public/landing-carousel')
      .expect(200);
    expect(pub.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(pub.headers['cache-control']).toBe('no-cache');
    expect(pub.body.items).toHaveLength(2);
    expect(Object.keys(pub.body.items[0]).sort()).toEqual([
      'coverUrl',
      'formatLabel',
      'libraryId',
      'name',
      'seriesId',
    ]);
    expect(pub.body.items[0].libraryId).toBe(sysLibShared);
    expect(pub.body.items[0].formatLabel).toBe('Manga');
    expect(pub.body.items[1].formatLabel).toBe('Novel');

    // Featured covers succeed
    const coverRes = await request(app.getHttpServer())
      .get(`/api/public/landing-carousel/cover?seriesId=${linkedSeries.id}`)
      .expect(200);
    expect(coverRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(coverRes.headers['content-type']).toContain('image/png');

    // Non-featured covers are rejected
    await request(app.getHttpServer())
      .get(`/api/public/landing-carousel/cover?seriesId=${unfeaturedSysSeries.id}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/landing-carousel/cover?seriesId=${aliceSeries.id}`)
      .expect(403);

    // Clearing invalidates cache immediately
    await request(app.getHttpServer())
      .put('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [] })
      .expect(200);
    const pubEmpty = await request(app.getHttpServer())
      .get('/api/public/landing-carousel')
      .expect(200);
    expect(pubEmpty.body).toEqual({ items: [] });
    await request(app.getHttpServer())
      .get(`/api/public/landing-carousel/cover?seriesId=${linkedSeries.id}`)
      .expect(403);
  });

  it('ranks shared-library 3D shelf strictly by positive views without leaking counts or private series', async () => {
    const seriesRepo = app.get<Repository<Series>>(getRepositoryToken(Series));
    const metaRepo = app.get<Repository<SeriesMetadata>>(getRepositoryToken(SeriesMetadata));
    const genreRepo = app.get<Repository<Genre>>(getRepositoryToken(Genre));
    const personRepo = app.get<Repository<Person>>(getRepositoryToken(Person));
    const smpRepo = app.get<Repository<SeriesMetadataPeople>>(getRepositoryToken(SeriesMetadataPeople));
    const imgRepo = app.get<Repository<ImageFile>>(getRepositoryToken(ImageFile));
    const totalsRepo = app.get<Repository<SeriesMetricTotals>>(getRepositoryToken(SeriesMetricTotals));
    const dailyRepo = app.get<Repository<SeriesDailyMetric>>(getRepositoryToken(SeriesDailyMetric));

    await request(app.getHttpServer())
      .get('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .put('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: true, timeframe: 'invalid', limit: 10, hideMature: false })
      .expect(400);

    // Enrich linkedSeries (in shared lib virtually) with metadata & mature rating
    await seriesRepo.update(linkedSeries.id, { pages: 184 });
    if (linkedSeries.coverImageFileId) {
      await imgRepo.update(linkedSeries.coverImageFileId, {
        primaryColor: '#2c4a3e',
        secondaryColor: '#4ac694',
      });
    }
    const g1 = await genreRepo.save(genreRepo.create({ title: 'Drama', normalizedTitle: 'drama' }));
    const g2 = await genreRepo.save(genreRepo.create({ title: 'Mystery', normalizedTitle: 'mystery' }));
    const meta = await metaRepo.findOneByOrFail({ seriesId: linkedSeries.id });
    meta.summary = '<p>A quiet story &amp; <b>mystery</b><br/>spanning three winters.</p>';
    meta.ageRating = AgeRating.R18Plus;
    meta.genres = [g1, g2];
    await metaRepo.save(meta);
    const writer = await personRepo.save(
      personRepo.create({ name: 'Kenji Sato', normalizedName: 'kenji sato' }),
    );
    const character = await personRepo.save(
      personRepo.create({ name: 'Ignored Hero', normalizedName: 'ignored hero' }),
    );
    await smpRepo.save([
      smpRepo.create({ seriesMetadataId: meta.id, personId: writer.id, role: PersonRole.Writer, orderWeight: 0 }),
      smpRepo.create({ seriesMetadataId: meta.id, personId: character.id, role: PersonRole.Character, orderWeight: 0 }),
    ]);

    // Seed another shared-library series (lower views) & verify unlinked/alice high views are ignored
    const sharedRegular = await seedSeriesWithCover(sysLibShared, 'Shared Regular');
    await totalsRepo.save([
      totalsRepo.create({ seriesId: linkedSeries.id, libraryId: sysLibPrivate, totalViews: 120 }),
      totalsRepo.create({ seriesId: sharedRegular.id, libraryId: sysLibShared, totalViews: 40 }),
      totalsRepo.create({ seriesId: unlinkedSysSeries.id, libraryId: sysLibPrivate, totalViews: 999 }),
      totalsRepo.create({ seriesId: aliceSeries.id, libraryId: aliceLib, totalViews: 5000 }),
    ]);
    const todayUtc = new Date().toISOString().slice(0, 10);
    const oldDate = new Date();
    oldDate.setUTCDate(oldDate.getUTCDate() - 14);
    const fourteenDaysAgo = oldDate.toISOString().slice(0, 10);
    await dailyRepo.save([
      dailyRepo.create({ dayUtc: fourteenDaysAgo, seriesId: linkedSeries.id, libraryId: sysLibPrivate, views: 100 }),
      dailyRepo.create({ dayUtc: todayUtc, seriesId: sharedRegular.id, libraryId: sysLibShared, views: 25 }),
    ]);

    // Also link unlinkedSysSeries ONLY in carousel to verify independent cover allowlist
    await request(app.getHttpServer())
      .put('/api/admin/landing-carousel')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [unlinkedSysSeries.id] })
      .expect(200);

    // Default config: enabled=true, timeframe=all, limit=10, hideMature=false (returns only 2 shared series with views > 0)
    const adminDefault = await request(app.getHttpServer())
      .get('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminDefault.body.config).toEqual({
      enabled: true,
      timeframe: 'all',
      limit: 10,
      hideMature: false,
    });
    expect(adminDefault.body.preview.map((x: any) => [x.seriesId, x.views])).toEqual([
      [linkedSeries.id, 120],
      [sharedRegular.id, 40],
    ]);

    const shelfRes = await request(app.getHttpServer())
      .get('/api/public/landing-shelf')
      .expect(200);
    expect(shelfRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(shelfRes.headers['cache-control']).toBe('no-cache');
    expect(shelfRes.body.items).toHaveLength(2);
    const top = shelfRes.body.items[0];
    expect(top.seriesId).toBe(linkedSeries.id);
    expect(top.libraryId).toBe(sysLibShared);
    expect(top.author).toBe('Kenji Sato');
    expect(top.genres).toEqual(['Drama', 'Mystery']);
    expect(top.pages).toBe(184);
    expect(top.summary).toBe('A quiet story & mystery spanning three winters.');
    expect(top.primaryColor).toBe('#2c4a3e');
    expect(top.secondaryColor).toBe('#4ac694');
    // Raw view count must NEVER leak publicly
    expect(top.views).toBeUndefined();
    expect(top.totalViews).toBeUndefined();

    // Cover allowlist isolation
    await request(app.getHttpServer())
      .get(`/api/public/landing-shelf/cover?seriesId=${linkedSeries.id}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/public/landing-shelf/cover?seriesId=${unlinkedSysSeries.id}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/landing-shelf/cover?seriesId=${aliceSeries.id}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/landing-carousel/cover?seriesId=${linkedSeries.id}`)
      .expect(403);

    // 7d timeframe excludes 14-day-old view of linkedSeries -> only sharedRegular qualifies (no backfill!)
    await request(app.getHttpServer())
      .put('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: true, timeframe: '7d', limit: 10, hideMature: false })
      .expect(200);
    const pub7d = await request(app.getHttpServer())
      .get('/api/public/landing-shelf')
      .expect(200);
    expect(pub7d.body.items.map((x: any) => x.seriesId)).toEqual([sharedRegular.id]);

    // hideMature=true on all-time excludes R18Plus linkedSeries
    await request(app.getHttpServer())
      .put('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: true, timeframe: 'all', limit: 10, hideMature: true })
      .expect(200);
    const pubSafe = await request(app.getHttpServer())
      .get('/api/public/landing-shelf')
      .expect(200);
    expect(pubSafe.body.items.map((x: any) => x.seriesId)).toEqual([sharedRegular.id]);

    // enabled=false hides section completely
    await request(app.getHttpServer())
      .put('/api/admin/landing-shelf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: false, timeframe: 'all', limit: 10, hideMature: false })
      .expect(200);
    const pubOff = await request(app.getHttpServer())
      .get('/api/public/landing-shelf')
      .expect(200);
    expect(pubOff.body).toEqual({ items: [] });
  });

  it('defaults hero slot to the 3 hardcoded titles, caps at 3, isolates cover allowlist, and honors explicit save', async () => {
    // Seed the 3 default titles in system/shared libraries + a fake copy in alice's personal library
    const higan = await seedSeriesWithCover(sysLibShared, 'Higan de Rendezvous');
    const murcielago = await seedSeriesWithCover(sysLibPrivate, 'MURCIÉLAGO');
    const konoKoi = await seedSeriesWithCover(sysLibPrivate, 'Kono Koi, Ittan Mochikaerasete Itadakimasu!');
    await seedSeriesWithCover(aliceLib, 'Higan de Rendezvous');

    // Non-admin blocked
    await request(app.getHttpServer())
      .get('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .put('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ seriesIds: [higan.id] })
      .expect(403);

    // Unconfigured default returns the 3 matching system/admin titles in order
    const adminDefault = await request(app.getHttpServer())
      .get('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminDefault.body.maxItems).toBe(3);
    expect(adminDefault.body.items.map((x: any) => x.seriesId)).toEqual([
      higan.id,
      murcielago.id,
      konoKoi.id,
    ]);

    const pubDefault = await request(app.getHttpServer())
      .get('/api/public/landing-hero')
      .expect(200);
    expect(pubDefault.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(pubDefault.headers['cache-control']).toBe('no-cache');
    expect(pubDefault.body.items.map((x: any) => x.seriesId)).toEqual([
      higan.id,
      murcielago.id,
      konoKoi.id,
    ]);
    expect(Object.keys(pubDefault.body.items[0]).sort()).toEqual([
      'coverUrl',
      'formatLabel',
      'libraryId',
      'name',
      'pages',
      'seriesId',
    ]);

    // Cover allowlist permits hero series and blocks unrelated series
    await request(app.getHttpServer())
      .get(`/api/public/landing-hero/cover?seriesId=${higan.id}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/public/landing-hero/cover?seriesId=${unfeaturedSysSeries.id}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/landing-hero/cover?seriesId=${aliceSeries.id}`)
      .expect(403);

    // Rejects > 3 items and non-admin personal series
    await request(app.getHttpServer())
      .put('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [higan.id, murcielago.id, konoKoi.id, unfeaturedSysSeries.id] })
      .expect(400);
    await request(app.getHttpServer())
      .put('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [aliceSeries.id] })
      .expect(403);

    // Custom selection updates public list and cover allowlist immediately
    await request(app.getHttpServer())
      .put('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [linkedSeries.id, unfeaturedSysSeries.id] })
      .expect(200);
    const pubCustom = await request(app.getHttpServer())
      .get('/api/public/landing-hero')
      .expect(200);
    expect(pubCustom.body.items.map((x: any) => x.seriesId)).toEqual([
      linkedSeries.id,
      unfeaturedSysSeries.id,
    ]);
    await request(app.getHttpServer())
      .get(`/api/public/landing-hero/cover?seriesId=${higan.id}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/public/landing-hero/cover?seriesId=${unfeaturedSysSeries.id}`)
      .expect(200);

    // Saving [] overrides defaults explicitly
    await request(app.getHttpServer())
      .put('/api/admin/landing-hero')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesIds: [] })
      .expect(200);
    const pubEmpty = await request(app.getHttpServer())
      .get('/api/public/landing-hero')
      .expect(200);
    expect(pubEmpty.body).toEqual({ items: [] });
  });
});
