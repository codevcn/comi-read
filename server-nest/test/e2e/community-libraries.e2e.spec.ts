import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { Repository } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AgeRating, LibraryType, SideNavStreamType } from '../../src/common/enums';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import { AppUser, LibrarySeries, Series, SeriesMetadata } from '../../src/infrastructure/database/entities';
import { AccessControlService } from '../../src/modules/auth/auth.guards';

describe('CR-11 Shared / Community Libraries E2E', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let librariesRoot: string;
  let adminToken: string;
  let aliceToken: string;
  let bobToken: string;
  let bobId: number;
  let privateLibId: number;
  let communityLibId: number;
  let bobPersonalLibId: number;

  const dummySha = crypto.createHash('sha256').update('dummy-cbz-bytes').digest('hex');

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-community-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    librariesRoot = path.join(tmpRoot, 'libraries');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(path.join(librariesRoot, 'private-lib'), { recursive: true });
    fs.mkdirSync(path.join(librariesRoot, 'community-lib'), { recursive: true });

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

    // First user = Admin
    const regAdmin = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin', email: 'admin@test.local', password: 'StrongPassword123!' })
      .expect(201);
    adminToken = regAdmin.body.token;

    // Public self-registered users (inherit User -> Library, Upload, Login, ...)
    const regAlice = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'alice', email: 'alice@test.local', password: 'StrongPassword123!' })
      .expect(201);
    aliceToken = regAlice.body.token;

    const regBob = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'bob', email: 'bob@test.local', password: 'StrongPassword123!' })
      .expect(201);
    bobToken = regBob.body.token;
    bobId = regBob.body.id;

    // Create two system libraries (default isShared = false)
    const priv = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Private System Lib',
        type: LibraryType.Manga,
        folders: [path.join(librariesRoot, 'private-lib')],
      })
      .expect(201);
    privateLibId = priv.body.id;
    expect(priv.body.isShared).toBe(false);
    expect(priv.body.ownerUserId).toBeNull();

    const comm = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Community Manga',
        type: LibraryType.Manga,
        folders: [path.join(librariesRoot, 'community-lib')],
      })
      .expect(201);
    communityLibId = comm.body.id;
    expect(comm.body.isShared).toBe(false);
    expect(comm.body.ownerUserId).toBeNull();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps system libraries private by default (isShared = false)', async () => {
    const libs = await request(app.getHttpServer())
      .get('/api/Library/libraries')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(libs.body).toEqual([]);

    const access = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(access.body).toBe(false);

    const empty = await request(app.getHttpServer())
      .get('/api/Library/empty-state')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(empty.body).toEqual({ hasLibraries: false, hasSeries: false });

    const nav = await request(app.getHttpServer())
      .get('/api/Stream/sidenav')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(nav.body.some((i: any) => i.streamType === SideNavStreamType.Library)).toBe(false);
  });

  it('exposes shared community library for read/browse/sidenav while blocking non-admin upload & manage', async () => {
    // Admin flips Community Manga -> isShared = true
    const upd = await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: communityLibId, isShared: true })
      .expect(200);
    expect(upd.body.isShared).toBe(true);

    // Bob now sees Community Manga (and NOT Private System Lib)
    const libs = await request(app.getHttpServer())
      .get('/api/Library/libraries')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(libs.body.map((l: any) => l.id)).toEqual([communityLibId]);
    expect(libs.body[0].isShared).toBe(true);

    const commAccess = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(commAccess.body).toBe(true);

    const privAccess = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${privateLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(privAccess.body).toBe(false);

    const empty = await request(app.getHttpServer())
      .get('/api/Library/empty-state')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(empty.body.hasLibraries).toBe(true);

    // Virtual SideNavStreamType.Library entry appears for Bob
    const nav = await request(app.getHttpServer())
      .get('/api/Stream/sidenav')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    const libEntry = nav.body.find((i: any) => i.streamType === SideNavStreamType.Library && i.libraryId === communityLibId);
    expect(libEntry).toBeDefined();
    expect(libEntry.id).toBe(-communityLibId);
    expect(libEntry.library.isShared).toBe(true);
    expect(libEntry.library.ownerUserId).toBeNull();

    // Mutating synthetic negative IDs is a safe no-op
    await request(app.getHttpServer())
      .post('/api/Stream/update-sidenav-stream')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ id: -communityLibId, visible: false, order: 99 })
      .expect(200);

    // SECURITY: Bob has effective Upload role, but NO explicit AppUserLibrary grant -> CANNOT upload to Community Manga
    const ingestLibs = await request(app.getHttpServer())
      .get('/api/ingest/libraries')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(ingestLibs.body.some((l: any) => l.id === communityLibId)).toBe(false);

    await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({
        libraryId: communityLibId,
        fileName: 'blocked.cbz',
        totalBytes: 1024,
        sha256: dummySha,
      })
      .expect(403);

    // SECURITY: Bob CANNOT manage Community Manga
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ id: communityLibId, name: 'Hacked' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/Library/scan?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/Library/refresh-metadata?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .delete(`/api/Library/delete?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);
  });

  it('allows trusted uploader (explicit AppUserLibrary grant) to upload to Community Library', async () => {
    await request(app.getHttpServer())
      .post('/api/Library/grant-access')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'alice', selectedLibraries: [{ id: communityLibId }] })
      .expect(200);

    const ingestLibs = await request(app.getHttpServer())
      .get('/api/ingest/libraries')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(ingestLibs.body.map((l: any) => l.id)).toContain(communityLibId);

    const sess = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        libraryId: communityLibId,
        fileName: 'trusted-upload.cbz',
        totalBytes: 1024,
        sha256: dummySha,
      })
      .expect(200);
    expect(sess.body.uploadId).toBeDefined();
  });

  it('prevents non-admins from marking personal libraries as shared and enforces age restrictions', async () => {
    // Reject create with isShared: true
    await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ name: 'Bad Shared Personal', type: LibraryType.Manga, isShared: true })
      .expect(403);

    // Create normal personal library
    const personal = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ name: 'Bob Personal', type: LibraryType.Manga })
      .expect(201);
    bobPersonalLibId = personal.body.id;
    expect(personal.body.isShared).toBe(false);
    expect(personal.body.ownerUserId).toBe(bobId);

    // Reject update flipping personal library -> isShared: true
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ id: bobPersonalLibId, isShared: true })
      .expect(403);

    // Even Admin cannot mark a personal library as shared
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: bobPersonalLibId, isShared: true })
      .expect(403);

    // Bob can still upload to his own personal library
    const bobIngestLibs = await request(app.getHttpServer())
      .get('/api/ingest/libraries')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobIngestLibs.body.map((l: any) => l.id)).toEqual([bobPersonalLibId]);

    // copy-settings-from must NOT copy isShared to Private System Lib
    await request(app.getHttpServer())
      .post('/api/Library/copy-settings-from')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sourceLibraryId: communityLibId, targetLibraryIds: [privateLibId] })
      .expect(200);

    const privAfter = await request(app.getHttpServer())
      .get(`/api/Library?libraryId=${privateLibId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(privAfter.body.isShared).toBe(false);

    // Age restriction still filters content inside Community Manga
    const seriesRepo = app.get<Repository<Series>>(getRepositoryToken(Series));
    const libSeriesRepo = app.get<Repository<LibrarySeries>>(getRepositoryToken(LibrarySeries));
    const metaRepo = app.get<Repository<SeriesMetadata>>(getRepositoryToken(SeriesMetadata));
    const userRepo = app.get<Repository<AppUser>>(getRepositoryToken(AppUser));
    const accessControl = app.get<AccessControlService>(AccessControlService);

    const matureSeries = await seriesRepo.save(
      seriesRepo.create({
        name: 'Mature Series',
        normalizedName: 'mature series',
        sortName: 'Mature Series',
        originalName: 'Mature Series',
        normalizedOriginalName: 'mature series',
        libraryId: communityLibId,
        folderPath: path.join(librariesRoot, 'community-lib', 'mature'),
      }),
    );
    await libSeriesRepo.save(
      libSeriesRepo.create({
        libraryId: communityLibId,
        seriesId: matureSeries.id,
        addedByUserId: null,
        addedUtc: new Date().toISOString(),
      }),
    );
    await metaRepo.save(
      metaRepo.create({
        seriesId: matureSeries.id,
        ageRating: AgeRating.Mature17Plus,
      }),
    );
    await userRepo.update({ id: bobId }, { ageRestriction: AgeRating.Everyone, ageRestrictionIncludeUnknowns: false });

    expect(await accessControl.hasAccessToLibrary(bobId, communityLibId, false)).toBe(true);
    expect(await accessControl.hasAccessToSeries(bobId, matureSeries.id)).toBe(false);
  });

  it('revokes community read access immediately when Admin sets isShared = false', async () => {
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: communityLibId, isShared: false })
      .expect(200);

    const bobAccess = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobAccess.body).toBe(false);

    const bobLibs = await request(app.getHttpServer())
      .get('/api/Library/libraries')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobLibs.body.map((l: any) => l.id)).toEqual([bobPersonalLibId]);

    // Alice still retains access via her explicit AppUserLibrary grant
    const aliceAccess = await request(app.getHttpServer())
      .get(`/api/Users/has-library-access?libraryId=${communityLibId}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(aliceAccess.body).toBe(true);
  });

  it('allows self-registered non-admin User accounts to negotiate SignalR via expanded roles', async () => {
    const bobNegotiate = await request(app.getHttpServer())
      .post('/hubs/messages/negotiate?negotiateVersion=1')
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(bobNegotiate.body.connectionToken).toBeTruthy();
    expect(Array.isArray(bobNegotiate.body.availableTransports)).toBe(true);

    const adminNegotiate = await request(app.getHttpServer())
      .post('/hubs/messages/negotiate?negotiateVersion=1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminNegotiate.body.connectionToken).toBeTruthy();
  });
});
