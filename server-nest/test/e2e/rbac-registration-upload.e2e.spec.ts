import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import { LibraryType } from '../../src/common/enums';

async function createPng(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer();
}

describe('RBAC Hierarchy, Public Registration, Personal Libraries & Upload E2E', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let librariesRoot: string;
  let adminLibRoot: string;
  let adminToken: string;
  let adminId: number;
  let adminLibId: number;
  let aliceToken: string;
  let aliceId: number;
  let bobToken: string;
  let bobId: number;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-rbac-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    librariesRoot = path.join(tmpRoot, 'libraries');
    adminLibRoot = path.join(librariesRoot, 'system-manga');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(adminLibRoot, { recursive: true });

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
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers first Admin and public User accounts with DB RoleInclusions expansion and removes Invite routes', async () => {
    // Public registration status defaults to enabled
    const status = await request(app.getHttpServer()).get('/api/Settings/registration-status').expect(200);
    expect(status.body).toEqual({ enabled: true });

    // First user becomes Admin (inherits all roles EXCEPT Read Only and Pleb)
    const regAdmin = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'admin', email: 'admin@test.local', password: 'StrongPassword123!' })
      .expect(201);
    adminToken = regAdmin.body.token;
    adminId = regAdmin.body.id;
    expect(regAdmin.body.roles).toContain('Admin');
    expect(regAdmin.body.roles).toContain('User');
    expect(regAdmin.body.roles).toContain('Library');
    expect(regAdmin.body.roles).toContain('Upload');
    expect(regAdmin.body.roles).toContain('Assign');
    expect(regAdmin.body.roles).not.toContain('Read Only');
    expect(regAdmin.body.roles).not.toContain('Pleb');

    // Create a shared system library owned by Admin (ownerUserId = null)
    const adminLib = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'System Comic', type: LibraryType.Manga, folders: [adminLibRoot], folderWatching: false })
      .expect(201);
    adminLibId = adminLib.body.id;
    expect(adminLib.body.ownerUserId).toBeNull();

    // Removed invite endpoints return 404
    await request(app.getHttpServer()).post('/api/Account/invite').set('Authorization', `Bearer ${adminToken}`).send({}).expect(404);
    await request(app.getHttpServer()).get('/api/Account/invite-url?userId=1').set('Authorization', `Bearer ${adminToken}`).expect(404);
    await request(app.getHttpServer()).post('/api/Account/resend-confirmation-email?userId=1').set('Authorization', `Bearer ${adminToken}`).expect(404);
    await request(app.getHttpServer()).post('/api/Account/confirm-email').send({}).expect(404);

    // Public registration requires email
    await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'noemail', password: 'Password123!' })
      .expect(400);

    // Register Alice -> direct role User, expands to 8 child roles, starts with 0 libraries
    const regAlice = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'alice', email: 'alice@test.local', password: 'AlicePassword123!' })
      .expect(201);
    aliceToken = regAlice.body.token;
    aliceId = regAlice.body.id;
    expect(regAlice.body.directRoles).toEqual(['User']);
    for (const r of ['User', 'Login', 'Download', 'Bookmark', 'Change Password', 'Change Restriction', 'Promote', 'Library', 'Upload']) {
      expect(regAlice.body.roles).toContain(r);
    }
    expect(regAlice.body.roles).not.toContain('Admin');
    expect(regAlice.body.roles).not.toContain('Assign');

    // Duplicate username & duplicate email return 409
    await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'alice', email: 'alice2@test.local', password: 'AlicePassword123!' })
      .expect(409);
    await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'alice2', email: 'ALICE@test.local', password: 'AlicePassword123!' })
      .expect(409);

    // Register Bob
    const regBob = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'bob', email: 'bob@test.local', password: 'BobPassword123!' })
      .expect(201);
    bobToken = regBob.body.token;
    bobId = regBob.body.id;

    // Newly registered Alice sees 0 libraries initially
    const aliceLibs = await request(app.getHttpServer())
      .get('/api/Library/libraries')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(aliceLibs.body).toEqual([]);
  });

  it('isolates personal libraries, enforces quota=5, and restricts Upload/OIDC to owned or assigned libraries', async () => {
    // Alice creates a personal library without sending folders
    const lib1 = await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ name: 'My Manga', type: LibraryType.Manga, folderWatching: false })
      .expect(201);
    expect(lib1.body.ownerUserId).toBe(aliceId);
    expect(lib1.body.folders[0]).toContain(`/users/${aliceId}/my-manga`);
    expect(fs.existsSync(lib1.body.folders[0])).toBe(true);

    // Alice can inspect watch-status of her own library, NOT Admin's library
    await request(app.getHttpServer())
      .get(`/api/Library/watch-status?libraryId=${lib1.body.id}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/Library/watch-status?libraryId=${adminLibId}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);

    // Bob cannot read/edit/scan/delete Alice's library
    await request(app.getHttpServer())
      .get(`/api/Library?libraryId=${lib1.body.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/Library/update')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ id: lib1.body.id, name: 'Hacked' })
      .expect(403);
    await request(app.getHttpServer())
      .delete(`/api/Library/delete?libraryId=${lib1.body.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);

    // Quota: Alice can create 4 more (total 5), 6th rejected with 403
    for (let i = 2; i <= 5; i++) {
      await request(app.getHttpServer())
        .post('/api/Library/create')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ name: `Personal ${i}`, type: LibraryType.Manga, folderWatching: false })
        .expect(201);
    }
    await request(app.getHttpServer())
      .post('/api/Library/create')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ name: 'Personal 6', type: LibraryType.Manga, folderWatching: false })
      .expect(403);

    // Ingest libraries list for Alice shows only her 5 owned libraries, NOT Admin's system library
    const ingestLibs = await request(app.getHttpServer())
      .get('/api/ingest/libraries')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(ingestLibs.body.length).toBe(5);
    expect(ingestLibs.body.some((l: any) => l.id === adminLibId)).toBe(false);

    // Alice cannot create an upload session targeting Admin's library
    await request(app.getHttpServer())
      .post('/api/ingest/sessions')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        libraryId: adminLibId,
        seriesName: 'Sneaky',
        fileName: 'x.cbz',
        totalBytes: 100,
        chunkSize: 100,
        sha256: 'a'.repeat(64),
      })
      .expect(403);

    // Alice (has Upload via User) CAN authorize OIDC desktop client
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-gui',
        redirect_uri: 'http://127.0.0.1:49155/callback',
        scope: 'openid profile email offline_access ingest',
        state: crypto.randomBytes(24).toString('base64url'),
        nonce: crypto.randomBytes(24).toString('base64url'),
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      .expect(200);
  });

  it('blocks cycle creation and enforces Assign anti-escalation (direct and indirect Admin)', async () => {
    // Non-admin cannot access /api/Roles
    await request(app.getHttpServer())
      .get('/api/Roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);

    const graphRes = await request(app.getHttpServer())
      .get('/api/Roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const idOf = (name: string) => graphRes.body.roles.find((r: any) => r.name === name).id;

    // Admin cannot create cycle User -> Library -> User
    await request(app.getHttpServer())
      .post('/api/Roles/inclusions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentRoleId: idOf('Library'), childRoleId: idOf('User') })
      .expect(400);

    // Admin creates custom role 'SuperShadow' that includes 'Admin'
    const shadowRes = await request(app.getHttpServer())
      .post('/api/Roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'SuperShadow' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/Roles/inclusions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentRoleId: shadowRes.body.id, childRoleId: idOf('Admin') })
      .expect(200);

    // Admin grants Alice 'Assign' role
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: aliceId, roles: ['User', 'Assign'] })
      .expect(200);

    // Refresh Alice login so JWT/UI roles reflect Assign
    const aliceLogin = await request(app.getHttpServer())
      .post('/api/Account/login')
      .send({ username: 'alice', password: 'AlicePassword123!' })
      .expect(200);
    aliceToken = aliceLogin.body.token;

    // Alice (Assign) can list users, with libraries stripped
    const usersList = await request(app.getHttpServer())
      .get('/api/Users')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    const bobEntry = usersList.body.find((u: any) => u.id === bobId);
    expect(bobEntry.libraries).toEqual([]);
    expect(bobEntry.roles).toEqual(['User']);

    // Alice CANNOT edit own roles
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ userId: aliceId, roles: ['User'] })
      .expect(403);

    // Alice CANNOT edit Admin's roles
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ userId: adminId, roles: ['User'] })
      .expect(403);

    // Alice CANNOT grant Admin directly to Bob
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ userId: bobId, roles: ['User', 'Admin'] })
      .expect(403);

    // Alice CANNOT grant SuperShadow (indirectly includes Admin!) to Bob
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ userId: bobId, roles: ['SuperShadow'] })
      .expect(403);

    // Alice CAN downgrade Bob to Login only (removes Upload)
    await request(app.getHttpServer())
      .post('/api/Account/update/roles')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ userId: bobId, roles: ['Login'] })
      .expect(200);

    // Bob can no longer authorize OIDC upload client
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    await request(app.getHttpServer())
      .post('/api/ingest/auth/authorize')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({
        response_type: 'code',
        client_id: 'comiread-gui',
        redirect_uri: 'http://127.0.0.1:49156/callback',
        scope: 'openid profile email offline_access ingest',
        state: crypto.randomBytes(24).toString('base64url'),
        nonce: crypto.randomBytes(24).toString('base64url'),
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
      .expect(403);
  });

  it('fixes avatar upload (data URI & raw base64), multipart upload-by-file, and rejects fake images', async () => {
    const png = await createPng({ r: 30, g: 180, b: 120 });
    const rawB64 = png.toString('base64');
    const dataUri = `data:image/png;base64,${rawB64}`;

    // Raw base64 (exact format Angular UploadService sends!)
    const r1 = await request(app.getHttpServer())
      .post('/api/upload/user')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: adminId, url: rawB64, lockCover: false })
      .expect(200);
    expect(Number(r1.text)).toBeGreaterThan(0);

    // Saved user avatar must be square 400x400 (NOT cropped to 320x455 book cover ratio)
    const savedAvatarPath = path.join(configDir, 'covers', `user_${adminId}_upload.png`);
    const meta = await sharp(savedAvatarPath).metadata();
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(400);

    // Data URI also accepted
    const r2 = await request(app.getHttpServer())
      .post('/api/upload/user')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: adminId, url: dataUri, lockCover: false })
      .expect(200);
    expect(Number(r2.text)).toBeGreaterThan(0);

    // Fake image bytes rejected
    await request(app.getHttpServer())
      .post('/api/upload/user')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: adminId, url: Buffer.from('not an image').toString('base64'), lockCover: false })
      .expect(400);

    // Multipart upload-by-file + library cover update
    const stageRes = await request(app.getHttpServer())
      .post('/api/upload/upload-by-file')
      .set('Authorization', `Bearer ${aliceToken}`)
      .attach('file', png, { filename: 'cover.png', contentType: 'image/png' })
      .expect(200);
    const stagedName = stageRes.text.trim();
    expect(stagedName.length).toBeGreaterThan(0);

    // Alice cannot set cover on Admin's system library
    await request(app.getHttpServer())
      .post('/api/upload/library')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ id: adminLibId, fileName: stagedName, lockCover: true })
      .expect(403);
  });

  it('blocks new public registrations when allowPublicRegistration is disabled', async () => {
    const cur = await request(app.getHttpServer())
      .get('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(cur.body.allowPublicRegistration).toBe(true);

    await request(app.getHttpServer())
      .post('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...cur.body, allowPublicRegistration: false })
      .expect(200);

    const status = await request(app.getHttpServer()).get('/api/Settings/registration-status').expect(200);
    expect(status.body).toEqual({ enabled: false });

    await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'blocked', email: 'blocked@test.local', password: 'Password123!' })
      .expect(403);
  });
});
