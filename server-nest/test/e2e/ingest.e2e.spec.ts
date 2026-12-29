import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import archiver from 'archiver';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import { LibraryType } from '../../src/common/enums';

const TEST_INGEST_KEY = 'ingest-test-key-0123456789abcdef0123456789abcdef';

async function createPng(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 100, height: 150, channels: 3, background: color } }).png().toBuffer();
}

async function createZipBuffer(entries: Array<{ name: string; content: Buffer | string }>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const zip = archiver('zip', { store: true });
    zip.on('data', (c: Buffer) => chunks.push(c));
    zip.on('end', () => resolve(Buffer.concat(chunks)));
    zip.on('error', reject);
    for (const e of entries) {
      zip.append(e.content, { name: e.name });
    }
    void zip.finalize();
  });
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('IngestModule E2E', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let librariesRoot: string;
  let mangaRoot: string;
  let stagingDir: string;
  let adminToken: string;
  let readerToken: string;
  let libraryId: number;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-ingest-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    librariesRoot = path.join(tmpRoot, 'libraries');
    mangaRoot = path.join(librariesRoot, 'manga');
    stagingDir = path.join(tmpRoot, 'staging');
    for (const d of [configDir, mangaRoot, stagingDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register({
          configDir,
          dbPath: path.join(configDir, 'test.db'),
          publicUrl: 'http://127.0.0.1:5000',
          librariesRoot,
          ingestStagingDir: stagingDir,
          ingestApiKey: TEST_INGEST_KEY,
          ingestMinFreeBytes: 0, // CI/tmp disks may vary
          ingestMaxChunkBytes: 256 * 1024, // 256 KiB for chunk tests
          ingestMaxFileBytes: 10 * 1024 * 1024,
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter(true));
    await app.init();

    // Register first admin user
    const regAdmin = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin', password: 'StrongPassword123!', email: 'admin@test.local' })
      .expect(201);
    adminToken = regAdmin.body.token;

    // Create a Manga library pointing at mangaRoot
    const libRes = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Manga', type: LibraryType.Manga, folders: [mangaRoot], folderWatching: false })
      .expect(201);
    libraryId = libRes.body.id;

    // Register a regular user via public self-registration, then downgrade to Login-only for negative ingest tests
    const regReader = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'reader', email: 'reader@test.local', password: 'ReaderPassword123!' })
      .expect(201);
    const readerId = regReader.body.id;
    await request(app.getHttpServer())
      .post('/api/Account/update')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: readerId,
        roles: ['Login'],
        libraries: [libraryId],
        ageRestriction: { ageRating: -1, includeUnknowns: true },
      })
      .expect(200);
    const readerLogin = await request(app.getHttpServer())
      .post('/api/Account/login')
      .send({ username: 'reader', password: 'ReaderPassword123!' })
      .expect(200);
    readerToken = readerLogin.body.token;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces scoped INGEST_API_KEY and Admin JWT auth', async () => {
    await request(app.getHttpServer()).get('/api/ingest/capabilities').expect(401);
    await request(app.getHttpServer()).get('/api/ingest/capabilities').set('X-Ingest-Key', 'wrong-key').expect(401);

    // Scoped ingest key must NOT grant access to general Admin endpoints
    await request(app.getHttpServer()).get('/api/Users').set('X-Ingest-Key', TEST_INGEST_KEY).expect(401);

    if (readerToken) {
      await request(app.getHttpServer()).get('/api/ingest/capabilities').set('Authorization', `Bearer ${readerToken}`).expect(403);
    }

    const cap = await request(app.getHttpServer())
      .get('/api/ingest/capabilities')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(200);
    expect(cap.body.supportedExtensions).toContain('.cbz');
    expect(cap.body.maxChunkBytes).toBe(256 * 1024);

    // Admin JWT works too
    await request(app.getHttpServer())
      .get('/api/ingest/libraries')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('returns Angular-compatible DTOs for Library modal endpoints and handles object metadataProvider', async () => {
    const dirRes = await request(app.getHttpServer())
      .get(`/api/Library/list?path=${encodeURIComponent(librariesRoot)}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(dirRes.body)).toBe(true);
    expect(dirRes.body[0]).toMatchObject({ name: 'manga', disabled: false });
    expect(typeof dirRes.body[0].fullPath).toBe('string');

    const providers = await request(app.getHttpServer())
      .get('/api/Library/metadata-providers?libraryType=0')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(providers.body).toEqual([3, 2]);

    const imgProviders = await request(app.getHttpServer())
      .get('/api/Library/metadata-providers?libraryType=3')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(imgProviders.body).toEqual([]);

    const metaLibs = await request(app.getHttpServer())
      .get('/api/Library/metadata-enabled-libraries')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(metaLibs.body).toContain(0);

    const checkRes = await request(app.getHttpServer())
      .post('/api/Library/check-folders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ roots: [mangaRoot], excludePatterns: [], libraryType: 0 })
      .expect(200);
    expect(checkRes.body[0]).toMatchObject({ exists: true, readable: true, hasFilesAtRoot: false, fileCounts: [] });

    // Guard against legacy object metadataProvider causing better-sqlite3 RangeError
    // AND verify missing folder inside librariesRoot is auto-created on Save
    const extraDir = path.join(librariesRoot, 'extra-auto-created');
    expect(fs.existsSync(extraDir)).toBe(false);
    const createRes = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'ExtraManga',
        type: 0,
        folders: [extraDir],
        fileGroupTypes: [1],
        metadataProvider: { id: 3, name: 'MangaBaka' },
        defaultLanguage: '',
      })
      .expect(201);
    expect(fs.existsSync(extraDir)).toBe(true);
    expect(createRes.body.metadataProvider).toBe(3);
    expect(createRes.body.libraryFileTypes).toEqual([1]);
    await request(app.getHttpServer())
      .delete(`/api/Library/delete?libraryId=${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // Missing folder outside librariesRoot must NOT be silently created
    const outsideDir = path.join(tmpRoot, 'outside-unmounted');
    expect(fs.existsSync(outsideDir)).toBe(false);
    const outsideRes = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'OutsideLib',
        type: 0,
        folders: [outsideDir],
        fileGroupTypes: [1],
      })
      .expect(201);
    expect(fs.existsSync(outsideDir)).toBe(false);
    await request(app.getHttpServer())
      .delete(`/api/Library/delete?libraryId=${outsideRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('supports chunked upload, resume inspection, scan trigger, idempotency, conflict, and overwrite', async () => {
    const img1 = await createPng({ r: 200, g: 40, b: 40 });
    const img2 = await createPng({ r: 40, g: 160, b: 220 });
    const cbzBuf = await createZipBuffer([
      {
        name: 'ComicInfo.xml',
        content: `<ComicInfo><Series>Test Manga</Series><Number>1</Number><Writer>Author A</Writer></ComicInfo>`,
      },
      { name: '001.png', content: img1 },
      { name: '002.png', content: img2 },
    ]);
    const digest = sha256(cbzBuf);
    const chunkSize = Math.max(1024, Math.ceil(cbzBuf.length / 2));

    const init = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({
        libraryId,
        seriesName: 'Test Manga',
        fileName: 'Test Manga Ch.01.cbz',
        totalBytes: cbzBuf.length,
        chunkSize,
        sha256: digest,
      })
      .expect(200);
    expect(init.body.duplicate).toBe(false);
    expect(init.body.totalChunks).toBe(2);
    const uploadId = init.body.uploadId;

    // Upload chunk 0
    const c0 = cbzBuf.subarray(0, chunkSize);
    await request(app.getHttpServer())
      .put(`/api/ingest/sessions/${uploadId}/chunks/0`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Chunk-Sha256', sha256(c0))
      .send(c0)
      .expect(200);

    // Check resume state reports [0]
    const status = await request(app.getHttpServer())
      .get(`/api/ingest/sessions/${uploadId}`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(200);
    expect(status.body.uploadedChunks).toEqual([0]);

    // Upload chunk 1
    const c1 = cbzBuf.subarray(chunkSize);
    await request(app.getHttpServer())
      .put(`/api/ingest/sessions/${uploadId}/chunks/1`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Chunk-Sha256', sha256(c1))
      .send(c1)
      .expect(200);

    // Complete
    const done = await request(app.getHttpServer())
      .post(`/api/ingest/sessions/${uploadId}/complete`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(200);
    expect(done.body.status).toBe('accepted');
    expect(fs.existsSync(path.join(mangaRoot, 'Test Manga', 'Test Manga Ch.01.cbz'))).toBe(true);
    expect(fs.existsSync(path.join(stagingDir, uploadId))).toBe(false);

    // Job status endpoint returns queued/completed
    const jobRes = await request(app.getHttpServer())
      .get(`/api/ingest/jobs/${done.body.jobId}`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(200);
    expect(jobRes.body.id).toBe(done.body.jobId);

    // Re-creating same SHA-256 -> duplicate: true
    const dup = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({
        libraryId,
        seriesName: 'Test Manga',
        fileName: 'Test Manga Ch.01.cbz',
        totalBytes: cbzBuf.length,
        chunkSize,
        sha256: digest,
      })
      .expect(200);
    expect(dup.body.duplicate).toBe(true);

    // Different content without overwrite -> 409
    const cbzBuf2 = await createZipBuffer([{ name: '001.png', content: img2 }]);
    await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({
        libraryId,
        seriesName: 'Test Manga',
        fileName: 'Test Manga Ch.01.cbz',
        totalBytes: cbzBuf2.length,
        chunkSize: cbzBuf2.length,
        sha256: sha256(cbzBuf2),
        overwrite: false,
      })
      .expect(409);

    // With overwrite: true -> accepted
    const ov = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({
        libraryId,
        seriesName: 'Test Manga',
        fileName: 'Test Manga Ch.01.cbz',
        totalBytes: cbzBuf2.length,
        chunkSize: cbzBuf2.length,
        sha256: sha256(cbzBuf2),
        overwrite: true,
      })
      .expect(200);
    await request(app.getHttpServer())
      .put(`/api/ingest/sessions/${ov.body.uploadId}/chunks/0`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .set('Content-Type', 'application/octet-stream')
      .send(cbzBuf2)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/ingest/sessions/${ov.body.uploadId}/complete`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(200);
    expect(sha256(fs.readFileSync(path.join(mangaRoot, 'Test Manga', 'Test Manga Ch.01.cbz')))).toBe(sha256(cbzBuf2));
  });

  it('rejects fake magic bytes, zip-slip entries, and invalid session IDs', async () => {
    // 1. Fake .cbz (plain text)
    const fake = Buffer.from('not a zip archive at all');
    const s1 = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({ libraryId, seriesName: 'Bad', fileName: 'fake.cbz', totalBytes: fake.length, chunkSize: fake.length, sha256: sha256(fake) })
      .expect(200);
    await request(app.getHttpServer())
      .put(`/api/ingest/sessions/${s1.body.uploadId}/chunks/0`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .set('Content-Type', 'application/octet-stream')
      .send(fake)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/ingest/sessions/${s1.body.uploadId}/complete`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(400);
    expect(fs.existsSync(path.join(mangaRoot, 'Bad', 'fake.cbz'))).toBe(false);

    // 2. Zip-Slip entry (../evil.png) — patch filename bytes directly so archiver can't sanitize it
    const slipRaw = await createZipBuffer([{ name: 'xx/evil.png', content: Buffer.from('x') }]);
    const slipBuf = Buffer.from(slipRaw);
    const marker = Buffer.from('xx/evil.png');
    const replacement = Buffer.from('../evil.png');
    let idx = slipBuf.indexOf(marker);
    while (idx !== -1) {
      replacement.copy(slipBuf, idx);
      idx = slipBuf.indexOf(marker, idx + replacement.length);
    }
    const s2 = await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .send({ libraryId, seriesName: 'Bad', fileName: 'slip.cbz', totalBytes: slipBuf.length, chunkSize: slipBuf.length, sha256: sha256(slipBuf) })
      .expect(200);
    await request(app.getHttpServer())
      .put(`/api/ingest/sessions/${s2.body.uploadId}/chunks/0`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .set('Content-Type', 'application/octet-stream')
      .send(slipBuf)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/ingest/sessions/${s2.body.uploadId}/complete`)
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(400);

    // 3. Invalid session ID traversal
    await request(app.getHttpServer())
      .get('/api/ingest/sessions/..%2F..%2Fetc')
      .set('X-Ingest-Key', TEST_INGEST_KEY)
      .expect(400);
  });

  it('supports full RFC 8252 + OIDC + PKCE S256 flow: discovery -> authorize -> RS256 id_token -> refresh rotation -> instant revoke', async () => {
    const disco = await request(app.getHttpServer())
      .get('/.well-known/openid-configuration')
      .expect(200);
    expect(disco.body.code_challenge_methods_supported).toEqual(['S256']);
    expect(disco.body.id_token_signing_alg_values_supported).toEqual(['RS256']);
    expect(disco.body.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);

    const jwks = await request(app.getHttpServer())
      .get('/.well-known/jwks.json')
      .expect(200);
    expect(Array.isArray(jwks.body.keys)).toBe(true);
    expect(jwks.body.keys[0]).toMatchObject({ kty: 'RSA', use: 'sig', alg: 'RS256' });
    const pubKey = crypto.createPublicKey({ key: jwks.body.keys[0], format: 'jwk' });

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(24).toString('base64url');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const redirectUri = 'http://127.0.0.1:49152/callback';

    // Reject plain PKCE method and non-loopback redirect_uri
    await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-cli',
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access ingest',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'plain',
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-cli',
        redirect_uri: 'http://evil.example.com/callback',
        scope: 'openid profile email offline_access ingest',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      .expect(400);

    // Non-admin reader cannot authorize desktop/CLI clients
    if (readerToken) {
      await request(app.getHttpServer())
        .post('/api/ingest/auth/authorize')
        .set('Authorization', `Bearer ${readerToken}`)
        .send({
          response_type: 'code',
          client_id: 'comiread-cli',
          redirect_uri: redirectUri,
          scope: 'openid profile email offline_access ingest',
          state,
          nonce,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          deviceName: 'test-pc',
        })
        .expect(403);
    }

    // Admin approves
    const authRes = await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-cli',
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access ingest',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        deviceName: 'test-pc',
      })
      .expect(200);
    expect(authRes.body.state).toBe(state);
    expect(authRes.body.redirect_uri).toBe(redirectUri);

    // Wrong PKCE verifier fails AND burns single-use code
    const badVerifier = crypto.randomBytes(32).toString('base64url');
    await request(app.getHttpServer())
      .post('/api/ingest/auth/token')
      .send({
        grant_type: 'authorization_code',
        code: authRes.body.code,
        code_verifier: badVerifier,
        redirect_uri: redirectUri,
        client_id: 'comiread-cli',
      })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/ingest/auth/token')
      .send({
        grant_type: 'authorization_code',
        code: authRes.body.code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        client_id: 'comiread-cli',
      })
      .expect(401);

    // Fresh authorize + valid PKCE S256 token exchange
    const authRes2 = await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-gui',
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access ingest',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        deviceName: 'dev-pc',
      })
      .expect(200);

    const ex = await request(app.getHttpServer())
      .post('/api/ingest/auth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authRes2.body.code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        client_id: 'comiread-gui',
      })
      .expect(200);

    expect(ex.body.token_type).toBe('Bearer');
    expect(typeof ex.body.access_token).toBe('string');
    expect(typeof ex.body.id_token).toBe('string');
    expect(typeof ex.body.refresh_token).toBe('string');
    expect(ex.body.expires_in).toBe(3600);

    // Cryptographically verify RS256 ID token against JWKS
    const [hB64, pB64, sB64] = String(ex.body.id_token).split('.');
    const header = JSON.parse(Buffer.from(hB64, 'base64url').toString('utf8'));
    const claims = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'));
    expect(header.alg).toBe('RS256');
    expect(header.kid).toBe(jwks.body.keys[0].kid);
    const sigOk = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${hB64}.${pB64}`, 'ascii'),
      pubKey,
      Buffer.from(sB64, 'base64url'),
    );
    expect(sigOk).toBe(true);
    expect(claims.iss).toBe(disco.body.issuer);
    expect(claims.aud).toBe('comiread-gui');
    expect(claims.nonce).toBe(nonce);
    expect(claims.preferred_username).toBe('admin');

    // Bearer access_token works on userinfo, whoami, and capabilities
    const ui = await request(app.getHttpServer())
      .get('/api/ingest/auth/userinfo')
      .set('Authorization', `Bearer ${ex.body.access_token}`)
      .expect(200);
    expect(ui.body.preferred_username).toBe('admin');
    expect(ui.body.is_admin).toBe(true);

    const who = await request(app.getHttpServer())
      .get('/api/ingest/auth/whoami')
      .set('Authorization', `Bearer ${ex.body.access_token}`)
      .expect(200);
    expect(who.body.username).toBe('admin');
    expect(who.body.authType).toBe('OIDC');

    await request(app.getHttpServer())
      .get('/api/ingest/capabilities')
      .set('Authorization', `Bearer ${ex.body.access_token}`)
      .expect(200);

    // Refresh token rotates and invalidates old refresh token + old access token
    const refreshed = await request(app.getHttpServer())
      .post('/api/ingest/auth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: ex.body.refresh_token,
        client_id: 'comiread-gui',
      })
      .expect(200);
    expect(refreshed.body.refresh_token).not.toBe(ex.body.refresh_token);

    await request(app.getHttpServer())
      .post('/api/ingest/auth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: ex.body.refresh_token,
        client_id: 'comiread-gui',
      })
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/ingest/auth/whoami')
      .set('Authorization', `Bearer ${ex.body.access_token}`)
      .expect(401);

    // logout revokes new session immediately (both access_token and refresh_token)
    const out = await request(app.getHttpServer())
      .post('/api/ingest/auth/logout')
      .set('Authorization', `Bearer ${refreshed.body.access_token}`)
      .send({ refresh_token: refreshed.body.refresh_token })
      .expect(200);
    expect(out.body.revoked).toBe(true);

    await request(app.getHttpServer())
      .get('/api/ingest/auth/whoami')
      .set('Authorization', `Bearer ${refreshed.body.access_token}`)
      .expect(401);
  });
});
