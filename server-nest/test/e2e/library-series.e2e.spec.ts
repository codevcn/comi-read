import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import sharp from 'sharp';
import { Repository } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { ImageKind, LibraryType } from '../../src/common/enums';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import {
  ImageFile,
  LibrarySeries,
  Series,
  SeriesMetadata,
  SeriesMetricTotals,
} from '../../src/infrastructure/database/entities';

describe('LibrarySeries (N–N) & Add Comic to Library E2E', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let librariesRoot: string;

  let adminToken: string;
  let aliceToken: string;
  let bobToken: string;

  let sysLibA: number;
  let sysSharedLib: number;
  let sysTempLib: number;
  let aliceLib1: number;
  let aliceLib2: number;
  let bobLib1: number;

  let sysSeries: Series[] = [];
  let aliceSeries: Series;
  let bobSeries: Series;

  async function seedSeries(libId: number, name: string, totals?: Partial<SeriesMetricTotals>): Promise<Series> {
    const seriesRepo = app.get<Repository<Series>>(getRepositoryToken(Series));
    const libSeriesRepo = app.get<Repository<LibrarySeries>>(getRepositoryToken(LibrarySeries));
    const metaRepo = app.get<Repository<SeriesMetadata>>(getRepositoryToken(SeriesMetadata));
    const totalsRepo = app.get<Repository<SeriesMetricTotals>>(getRepositoryToken(SeriesMetricTotals));

    const norm = name.toLowerCase();
    const s = await seriesRepo.save(
      seriesRepo.create({
        name,
        normalizedName: norm,
        sortName: name,
        originalName: name,
        normalizedOriginalName: norm,
        libraryId: libId,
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
    if (totals) {
      await totalsRepo.save(
        totalsRepo.create({
          seriesId: s.id,
          libraryId: libId,
          totalViews: totals.totalViews ?? 0,
          wantToReadCount: totals.wantToReadCount ?? 0,
          searchClicks: totals.searchClicks ?? 0,
          totalPagesRead: totals.totalPagesRead ?? 0,
          totalCompletedReads: totals.totalCompletedReads ?? 0,
          ratingCount: totals.ratingCount ?? 0,
          ratingSum: totals.ratingSum ?? 0,
        }),
      );
    }
    return s;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-libseries-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    librariesRoot = path.join(tmpRoot, 'libraries');
    for (const d of ['sys-a', 'sys-shared', 'sys-temp']) {
      fs.mkdirSync(path.join(librariesRoot, d), { recursive: true });
    }
    fs.mkdirSync(configDir, { recursive: true });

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
    bobToken = (
      await request(app.getHttpServer())
        .post('/api/Account/register')
        .send({ username: 'bob', email: 'bob@test.local', password: 'StrongPassword123!' })
        .expect(201)
    ).body.token;

    sysLibA = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Sys Private', type: LibraryType.Manga, folders: [path.join(librariesRoot, 'sys-a')] })
        .expect(201)
    ).body.id;

    sysSharedLib = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Community Shelf',
          type: LibraryType.Manga,
          isShared: true,
          folders: [path.join(librariesRoot, 'sys-shared')],
        })
        .expect(201)
    ).body.id;

    sysTempLib = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Sys Temp', type: LibraryType.Manga, folders: [path.join(librariesRoot, 'sys-temp')] })
        .expect(201)
    ).body.id;

    aliceLib1 = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ name: 'Alice Source', type: LibraryType.Manga })
        .expect(201)
    ).body.id;

    aliceLib2 = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ name: 'Alice Curated', type: LibraryType.Manga })
        .expect(201)
    ).body.id;

    bobLib1 = (
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({ name: 'Bob Private', type: LibraryType.Manga })
        .expect(201)
    ).body.id;

    // Seed 13 system series to exercise ranking + infinite-scroll pagination (pageSize=10)
    sysSeries.push(await seedSeries(sysLibA, 'Top Views', { totalViews: 100, wantToReadCount: 1, searchClicks: 0 }));
    sysSeries.push(await seedSeries(sysLibA, 'Top Stars', { totalViews: 20, wantToReadCount: 50, searchClicks: 0 }));
    sysSeries.push(await seedSeries(sysLibA, 'Top Search', { totalViews: 20, wantToReadCount: 5, searchClicks: 80 }));
    for (let i = 1; i <= 10; i++) {
      sysSeries.push(await seedSeries(sysLibA, `Tie Zero ${String(i).padStart(2, '0')}`));
    }
    aliceSeries = await seedSeries(aliceLib1, 'Alice Secret Manga', { totalViews: 999 });
    bobSeries = await seedSeries(bobLib1, 'Bob Secret Manga', { totalViews: 888 });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('ranks addable series by views -> stars -> searchClicks, with deterministic seeded infinite-scroll pagination', async () => {
    const p1 = await request(app.getHttpServer())
      .get(`/api/Library/${sysSharedLib}/addable-series?pageNumber=1&pageSize=10&seed=alpha-42`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const p2 = await request(app.getHttpServer())
      .get(`/api/Library/${sysSharedLib}/addable-series?pageNumber=2&pageSize=10&seed=alpha-42`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(p1.body).toHaveLength(10);
    expect(p2.body).toHaveLength(3);
    expect(p1.body.slice(0, 3).map((x: any) => x.name)).toEqual(['Top Views', 'Top Stars', 'Top Search']);

    // Pagination header reflects total 13 system series (excludes Alice & Bob private series!)
    const meta = JSON.parse(p1.headers['pagination']);
    expect(meta).toEqual({ currentPage: 1, itemsPerPage: 10, totalItems: 13, totalPages: 2 });

    // No duplicates or missing items across pages for the same seed
    const allIds = [...p1.body, ...p2.body].map((x: any) => x.seriesId);
    expect(new Set(allIds).size).toBe(13);
    expect(allIds).not.toContain(aliceSeries.id);
    expect(allIds).not.toContain(bobSeries.id);
  });

  it('enforces strict source scoping for Admin and regular users on list, search, and POST', async () => {
    // Admin search cannot find Alice or Bob private comics
    const adminSearch = await request(app.getHttpServer())
      .get(`/api/Library/${sysSharedLib}/addable-series?query=Secret&seed=s1`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminSearch.body).toEqual([]);

    // Admin cannot force-link Alice's private comic
    await request(app.getHttpServer())
      .post(`/api/Library/${sysSharedLib}/series`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: aliceSeries.id })
      .expect(403);

    // Non-admin (Alice) cannot manage shared community library
    await request(app.getHttpServer())
      .get(`/api/Library/${sysSharedLib}/addable-series`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/Library/${sysSharedLib}/series`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ seriesId: aliceSeries.id })
      .expect(403);

    // Alice's own curated library popup only sees Alice's comics (even when searching system/Bob names)
    const aliceList = await request(app.getHttpServer())
      .get(`/api/Library/${aliceLib2}/addable-series?pageNumber=1&pageSize=10&seed=a1`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(aliceList.body.map((x: any) => x.seriesId)).toEqual([aliceSeries.id]);
    expect(aliceList.body[0].alreadyInLibrary).toBe(false);

    const aliceSearchSys = await request(app.getHttpServer())
      .get(`/api/Library/${aliceLib2}/addable-series?query=Top&seed=a1`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(aliceSearchSys.body).toEqual([]);

    await request(app.getHttpServer())
      .post(`/api/Library/${aliceLib2}/series`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ seriesId: sysSeries[0].id })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/Library/${aliceLib2}/series`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ seriesId: bobSeries.id })
      .expect(403);
  });

  it('links comics virtually, marks them alreadyInLibrary, exposes read access via shared library, and unlinks cleanly', async () => {
    const topViews = sysSeries[0];

    // Bob cannot see private system series before linking
    await request(app.getHttpServer())
      .get(`/api/Series/${topViews.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(404);

    // Admin links Top Views into Shared Community Library
    const addRes = await request(app.getHttpServer())
      .post(`/api/Library/${sysSharedLib}/series`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: topViews.id })
      .expect(200);
    expect(addRes.body).toEqual({ ok: true, alreadyExists: false, libraryId: sysSharedLib, seriesId: topViews.id });

    // Idempotent duplicate POST
    const dupRes = await request(app.getHttpServer())
      .post(`/api/Library/${sysSharedLib}/series`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: topViews.id })
      .expect(200);
    expect(dupRes.body.alreadyExists).toBe(true);

    // Popup still displays Top Views with alreadyInLibrary = true
    const checkList = await request(app.getHttpServer())
      .get(`/api/Library/${sysSharedLib}/addable-series?query=Top+Views&seed=s1`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(checkList.body).toHaveLength(1);
    expect(checkList.body[0].alreadyInLibrary).toBe(true);
    expect(checkList.body[0].isHomeLibrary).toBe(false);

    // Bob now sees Top Views in Community Shelf (series/v2 filter, search, jump-bar, direct GET)
    // CRITICAL: Bob must receive effective accessible libraryId (sysSharedLib), never private sysLibA!
    const libV2 = await request(app.getHttpServer())
      .post('/api/Series/v2')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ statements: [{ field: 19, comparison: 0, value: String(sysSharedLib) }] })
      .expect(200);
    expect(libV2.body.map((s: any) => s.id)).toEqual([topViews.id]);
    expect(libV2.body[0].libraryId).toBe(sysSharedLib);
    expect(libV2.body[0].libraryName).toBe('Community Shelf');
    expect(libV2.body[0].isVirtualLink).toBe(true);

    // Admin filtering by sysSharedLib also stays in sysSharedLib while preserving isVirtualLink=true for RemoveFromLibrary
    const adminLibV2 = await request(app.getHttpServer())
      .post('/api/Series/v2')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ statements: [{ field: 19, comparison: 0, value: String(sysSharedLib) }] })
      .expect(200);
    expect(adminLibV2.body[0].libraryId).toBe(sysSharedLib);
    expect(adminLibV2.body[0].libraryName).toBe('Community Shelf');
    expect(adminLibV2.body[0].isVirtualLink).toBe(true);

    // Bob's unfiltered all-v2 & search also resolve to sysSharedLib (no leak of sysLibA)
    const bobAllV2 = await request(app.getHttpServer())
      .post('/api/Series/all-v2')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({})
      .expect(200);
    const bobTop = bobAllV2.body.find((s: any) => s.id === topViews.id);
    expect(bobTop).toBeDefined();
    expect(bobTop.libraryId).toBe(sysSharedLib);
    expect(bobTop.isVirtualLink).toBe(true);

    const searchRes = await request(app.getHttpServer())
      .get('/api/Search/search?queryString=Top%20Views')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    const searchMatch = searchRes.body.series.find((s: any) => s.seriesId === topViews.id);
    expect(searchMatch).toBeDefined();
    expect(searchMatch.libraryId).toBe(sysSharedLib);
    expect(searchMatch.libraryName).toBe('Community Shelf');

    const jumpRes = await request(app.getHttpServer())
      .get(`/api/Library/jump-bar?libraryId=${sysSharedLib}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(jumpRes.body).toEqual([{ key: 'T', title: 'T', size: 1 }]);

    const bobSeries = await request(app.getHttpServer())
      .get(`/api/Series/${topViews.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobSeries.body.libraryId).toBe(sysSharedLib);
    expect(bobSeries.body.libraryName).toBe('Community Shelf');
    expect(bobSeries.body.isVirtualLink).toBe(true);

    const bobCanOpenReturnedLib = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${bobSeries.body.libraryId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobCanOpenReturnedLib.body).toBe(true);

    const adminSeries = await request(app.getHttpServer())
      .get(`/api/Series/${topViews.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminSeries.body.libraryId).toBe(sysLibA);
    expect(adminSeries.body.isVirtualLink).toBe(false);

    // Cannot unlink from primary/home library
    await request(app.getHttpServer())
      .delete(`/api/Library/${sysLibA}/series/${topViews.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    // Alice cannot unlink from shared library
    await request(app.getHttpServer())
      .delete(`/api/Library/${sysSharedLib}/series/${topViews.id}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);

    // Admin unlinks from Community Shelf -> Bob loses access, Admin & home library keep it
    const delRes = await request(app.getHttpServer())
      .delete(`/api/Library/${sysSharedLib}/series/${topViews.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(delRes.body.removed).toBe(true);

    await request(app.getHttpServer())
      .get(`/api/Series/${topViews.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/Series/${topViews.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('deleting a target library removes only virtual links without deleting source series', async () => {
    const topStars = sysSeries[1];
    await request(app.getHttpServer())
      .post(`/api/Library/${sysTempLib}/series`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seriesId: topStars.id })
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/api/Library/delete?libraryId=${sysTempLib}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // Source comic in sysLibA remains completely intact
    const stillThere = await request(app.getHttpServer())
      .get(`/api/Series/${topStars.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(stillThere.body.libraryId).toBe(sysLibA);
  });

  it('pages accessible series in library order and keeps Unicode name filtering', async () => {
    const expected: number[] = [];
    for (let index = 0; index < 21; index++) {
      const series = await seedSeries(sysSharedLib, `Ánh Fixture ${String(index).padStart(2, '0')}`);
      expected.push(series.id);
    }
    await seedSeries(sysLibA, 'Ánh Fixture Private');
    const query = { statements: [
      { field: 19, comparison: 0, value: String(sysSharedLib) },
      { field: 1, comparison: 10, value: 'ÁNH FIXTURE' },
    ] };

    const first = await request(app.getHttpServer()).post('/api/Series/v2?pageNumber=1&pageSize=20')
      .set('Authorization', `Bearer ${bobToken}`).send(query).expect(200);
    const second = await request(app.getHttpServer()).post('/api/Series/v2?pageNumber=2&pageSize=20')
      .set('Authorization', `Bearer ${bobToken}`).send(query).expect(200);
    expect(JSON.parse(first.headers.pagination)).toMatchObject({ totalItems: 21, totalPages: 2 });
    expect(first.body.map((series: Series) => series.id)).toEqual(expected.slice(0, 20));
    expect(second.body.map((series: Series) => series.id)).toEqual(expected.slice(20));
  });

  it('serves responsive covers and checks library membership before honoring a cached cover', async () => {
    const series = await seedSeries(sysLibA, 'Responsive Cover Fixture');
    const fileName = 'responsive-test.png';
    await sharp({ create: { width: 400, height: 600, channels: 3, background: '#236661' } })
      .png().toFile(path.join(configDir, 'covers', fileName));
    const image = await app.get<Repository<ImageFile>>(getRepositoryToken(ImageFile)).save({ fileName, kind: ImageKind.Series });
    await app.get<Repository<Series>>(getRepositoryToken(Series)).update(series.id, { coverImageFileId: image.id });
    await request(app.getHttpServer()).post(`/api/Library/${sysSharedLib}/series`)
      .set('Authorization', `Bearer ${adminToken}`).send({ seriesId: series.id }).expect(200);

    const url = `/api/Image/series-cover?seriesId=${series.id}&width=160`;
    const cover = await request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${bobToken}`)
      .expect('Content-Type', /image\/webp/).expect(200);
    expect((await sharp(cover.body).metadata()).width).toBe(160);
    expect(cover.headers['cache-control']).toBe('private, no-cache');
    await request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${bobToken}`)
      .set('If-None-Match', cover.headers.etag).expect(304);
    await request(app.getHttpServer()).delete(`/api/Library/${sysSharedLib}/series/${series.id}`)
      .set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${bobToken}`)
      .set('If-None-Match', cover.headers.etag).expect(403);
  });
});
