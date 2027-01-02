import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const statOverrides: { fn?: typeof fsp.stat } = {};
const yauzlOpenCounter = { count: 0 };

jest.mock('fs/promises', () => {
  const actual = jest.requireActual('fs/promises');
  return {
    ...actual,
    stat: (...args: any[]) => (statOverrides.fn ? (statOverrides.fn as any)(...args) : actual.stat(...args)),
  };
});

jest.mock('yauzl', () => {
  const actual = jest.requireActual('yauzl');
  return {
    ...actual,
    open: (...args: any[]) => {
      yauzlOpenCounter.count++;
      return actual.open(...args);
    },
  };
});
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import archiver from 'archiver';
import sharp from 'sharp';
import request from 'supertest';
import { Repository } from 'typeorm';
import * as yauzl from 'yauzl';
import { AppModule } from '../../src/app.module';
import { TaskSchedulerConstants } from '../../src/common/constants';
import { LibraryType, ScanOutcome } from '../../src/common/enums';
import { GlobalExceptionFilter } from '../../src/common/exceptions';
import { normalizePath } from '../../src/common/path-safety';
import {
  Chapter,
  FolderPath,
  ImageFile,
  JobQueueItem,
  Library,
  MangaFile,
  Series,
  Volume,
} from '../../src/infrastructure/database/entities';
import { ArchiveService } from '../../src/infrastructure/media/archive.service';
import { JobQueueService } from '../../src/infrastructure/queue/job-queue.service';
import { ScannerService } from '../../src/modules/scanner/scanner.service';
import { SchedulerService } from '../../src/modules/scheduler/scheduler.service';

async function createPng(filePath: string, color: { r: number; g: number; b: number }, w = 100, h = 150): Promise<Buffer> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const buf = await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
  await fsp.writeFile(filePath, buf);
  return buf;
}

async function createPngBuf(color: { r: number; g: number; b: number }, w = 100, h = 150): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
}

async function createZip(targetPath: string, entries: Array<{ name: string; content: Buffer | string }>): Promise<void> {
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(targetPath);
    const zip = archiver('zip', { store: true });
    out.on('close', resolve);
    zip.on('error', reject);
    zip.pipe(out);
    for (const e of entries) zip.append(e.content, { name: e.name });
    void zip.finalize();
  });
}

describe('ScannerService consistency, queue semantics & optimizations', () => {
  let app: INestApplication;
  let tmpRoot: string;
  let configDir: string;
  let adminToken: string;

  let libRepo: Repository<Library>;
  let folderRepo: Repository<FolderPath>;
  let seriesRepo: Repository<Series>;
  let volRepo: Repository<Volume>;
  let chRepo: Repository<Chapter>;
  let fileRepo: Repository<MangaFile>;
  let imgRepo: Repository<ImageFile>;
  let jobRepo: Repository<JobQueueItem>;
  let scanner: ScannerService;
  let jobQueue: JobQueueService;
  let archive: ArchiveService;
  let scheduler: SchedulerService;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-scanner-e2e-'));
    configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(configDir, { recursive: true });

    const modRef = await Test.createTestingModule({
      imports: [
        AppModule.register({
          configDir,
          dbPath: path.join(configDir, 'scanner-test.db'),
          librariesRoot: path.join(configDir, 'libraries'),
          queueWorkersEnabled: false,
        }),
      ],
    }).compile();

    app = modRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter(true));
    await app.init();

    libRepo = app.get(getRepositoryToken(Library));
    folderRepo = app.get(getRepositoryToken(FolderPath));
    seriesRepo = app.get(getRepositoryToken(Series));
    volRepo = app.get(getRepositoryToken(Volume));
    chRepo = app.get(getRepositoryToken(Chapter));
    fileRepo = app.get(getRepositoryToken(MangaFile));
    imgRepo = app.get(getRepositoryToken(ImageFile));
    jobRepo = app.get(getRepositoryToken(JobQueueItem));
    scanner = app.get(ScannerService);
    jobQueue = app.get(JobQueueService);
    archive = app.get(ArchiveService);
    scheduler = app.get(SchedulerService);

    jobQueue.setWorkersEnabled(false);

    const reg = await request(app.getHttpServer())
      .post('/api/Account/register')
      .send({ username: 'scanneradmin', password: 'StrongPassword123!', email: 'scan@example.local' })
      .expect(201);
    adminToken = reg.body.token;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('1 & 2: scanSeries spans multiple folders, updates folderPath/lowestFolderPath, cleans deleted files and recalculates pages', async () => {
    const root = path.join(tmpRoot, 'multi-folder');
    const ch1Dir = path.join(root, 'MySeries', 'Chapter 01');
    const ch2Dir = path.join(root, 'MySeries', 'Chapter 02');
    await createPng(path.join(ch1Dir, '001.png'), { r: 220, g: 40, b: 40 });
    const deletedPath = path.join(ch1Dir, '002.png');
    await createPng(deletedPath, { r: 40, g: 220, b: 40 });
    await createPng(path.join(ch2Dir, '001.png'), { r: 40, g: 40, b: 220 });
    await createPng(path.join(ch2Dir, '002.png'), { r: 220, g: 220, b: 40 });

    const lib = await libRepo.save(libRepo.create({ name: 'MultiFolderImg', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(root) }));

    const initial = await scanner.scanLibrary(lib.id, false);
    expect(initial.filesFound).toBe(4);

    let s = await seriesRepo.findOneOrFail({ where: { libraryId: lib.id } });
    expect(s.pages).toBe(4);
    expect(normalizePath(s.lowestFolderPath!)).toBe(normalizePath(path.join(root, 'MySeries')));

    // Force series scan must see all 4 files across both chapter folders
    const forcedSeries = await scanner.scanSeries(s.id, true);
    expect(forcedSeries?.filesFound).toBe(4);

    // Delete 1 file inside Chapter 01 -> scanSeries removes it and updates pages 4 -> 3
    fs.unlinkSync(deletedPath);
    const afterDelete = await scanner.scanSeries(s.id, true);
    expect(afterDelete?.filesFound).toBe(3);
    expect(afterDelete?.filesDeleted).toBe(1);

    s = await seriesRepo.findOneOrFail({ where: { id: s.id } });
    expect(s.pages).toBe(3);
    const ch1Files = await fileRepo.find({ where: { filePath: normalizePath(deletedPath) } });
    expect(ch1Files).toHaveLength(0);

    // Kavita-safe behavior: if ALL files of the series vanish during scanSeries, abort without deleting series
    fs.rmSync(path.join(root, 'MySeries'), { recursive: true, force: true });
    const zeroScan = await scanner.scanSeries(s.id, false);
    expect(zeroScan?.outcome).toBe(ScanOutcome.Completed);
    const stillExists = await seriesRepo.findOne({ where: { id: s.id } });
    expect(stillExists).not.toBeNull();
  });

  it('3 & 4: full scan recalculates pages after deletion when remaining files are unchanged, and refreshes unlocked cover on source change', async () => {
    const root = path.join(tmpRoot, 'pages-and-cover');
    const ch1File = path.join(root, 'Alpha', 'Chapter 01', '001.png');
    const ch2File = path.join(root, 'Alpha', 'Chapter 02', '001.png');
    const ch3File = path.join(root, 'Alpha', 'Chapter 03', '001.png');
    await createPng(ch1File, { r: 220, g: 30, b: 30 });
    await createPng(ch2File, { r: 30, g: 220, b: 30 });
    await createPng(ch3File, { r: 30, g: 30, b: 220 });

    const lib = await libRepo.save(libRepo.create({ name: 'PagesCoverImg', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(root) }));

    await scanner.scanLibrary(lib.id, false);
    let s = await seriesRepo.findOneOrFail({ where: { libraryId: lib.id } });
    expect(s.pages).toBe(3);
    const origCover = await imgRepo.findOneOrFail({ where: { id: s.coverImageFileId! } });
    const origCoverBuf = fs.readFileSync(path.join(configDir, 'covers', origCover.fileName));

    // Delete chapter 3 while chapter 1 & 2 stay completely unchanged
    fs.unlinkSync(ch3File);
    const resDel = await scanner.scanLibrary(lib.id, false);
    expect(resDel.filesFound).toBe(2);
    expect(resDel.filesSkippedUnchanged).toBe(2);
    expect(resDel.filesDeleted).toBe(1);

    s = await seriesRepo.findOneOrFail({ where: { id: s.id } });
    expect(s.pages).toBe(2);

    // Replace chapter 1 source image (different size/mtime/color) -> unlocked cover refreshes
    await createPng(ch1File, { r: 10, g: 10, b: 10 }, 180, 260);
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(ch1File, future, future);

    await scanner.scanLibrary(lib.id, false);
    s = await seriesRepo.findOneOrFail({ where: { id: s.id } });
    const nextCover = await imgRepo.findOneOrFail({ where: { id: s.coverImageFileId! } });
    const nextCoverBuf = fs.readFileSync(path.join(configDir, 'covers', nextCover.fileName));
    expect(Buffer.compare(origCoverBuf, nextCoverBuf)).not.toBe(0);
    expect(nextCover.primaryColor).not.toBe(origCover.primaryColor);

    // Locked cover MUST remain unchanged even when source changes
    await seriesRepo.update({ id: s.id }, { coverImageLocked: true });
    const vols = await volRepo.find({ where: { seriesId: s.id } });
    const chs = await chRepo.find({ where: { volumeId: vols[0].id } });
    for (const c of chs) await chRepo.update({ id: c.id }, { coverImageLocked: true });

    const lockedCoverBuf = fs.readFileSync(path.join(configDir, 'covers', nextCover.fileName));
    await createPng(ch1File, { r: 240, g: 240, b: 240 }, 200, 300);
    const future2 = new Date(Date.now() + 10000);
    fs.utimesSync(ch1File, future2, future2);

    await scanner.scanLibrary(lib.id, false);
    const lockedAfter = await imgRepo.findOneOrFail({ where: { id: s.coverImageFileId! } });
    const lockedAfterBuf = fs.readFileSync(path.join(configDir, 'covers', lockedAfter.fileName));
    expect(Buffer.compare(lockedCoverBuf, lockedAfterBuf)).toBe(0);
  });

  it('5: queue coalesces force & scopedFolders when queued and schedules follow-up when running', async () => {
    const lib = await libRepo.save(libRepo.create({ name: 'QueueCoalesce', type: LibraryType.Image }));
    const root = path.join(tmpRoot, 'queue-root');
    fs.mkdirSync(path.join(root, 'A'), { recursive: true });
    fs.mkdirSync(path.join(root, 'B'), { recursive: true });
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(root) }));

    // Merge scoped A + scoped B + force: true while queued
    const j1 = await scanner.enqueueLibraryScan(lib.id, { force: false, scopedFolders: [path.join(root, 'A')] });
    const j2 = await scanner.enqueueLibraryScan(lib.id, { force: true, scopedFolders: [path.join(root, 'B')] });
    expect(j2.id).toBe(j1.id);
    const p2 = JSON.parse(j2.payloadJson);
    expect(p2.force).toBe(true);
    expect(p2.scopedFolders).toHaveLength(2);

    // Upgrade scoped -> full library scan
    const j3 = await scanner.enqueueLibraryScan(lib.id, { force: false });
    expect(j3.id).toBe(j1.id);
    const p3 = JSON.parse(j3.payloadJson);
    expect(p3.force).toBe(true);
    expect(p3.scopedFolders).toBeUndefined();

    // Simulate job currently running -> new enqueue stamps pendingPayloadJson & drains as follow-up
    const nowIso = new Date().toISOString();
    await jobRepo.update({ id: j1.id }, { status: 'running', heartbeatAtUtc: nowIso, workerId: 'external-test' });
    const whileRunning = await scanner.enqueueLibraryScan(lib.id, {
      force: true,
      scopedFolders: [path.join(root, 'A')],
    });
    expect(whileRunning.id).toBe(j1.id);
    expect(whileRunning.pendingPayloadJson).not.toBeNull();

    // Test direct follow-up drain via finish hook using a controlled custom handler
    const followKey = 'test:followup';
    const seen: any[] = [];
    jobQueue.registerHandler<{ step: string; force?: boolean }>(
      'test.followup',
      async (payload) => {
        seen.push(payload);
        if (payload.step === 'first') {
          await jobQueue.enqueue('test.followup', { step: 'second', force: true }, { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: followKey });
        }
      },
      {
        mergePayload: (a, b) => ({ step: b.step, force: Boolean(a.force) || Boolean(b.force) }),
      },
    );
    await jobQueue.enqueue('test.followup', { step: 'first', force: false }, { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: followKey });
    await jobQueue.drainQueueForTests(TaskSchedulerConstants.DefaultQueue);
    expect(seen).toEqual([
      { step: 'first', force: false },
      { step: 'second', force: true },
    ]);

    // Cleanup dangling simulated job so later queue tests aren't blocked
    await jobRepo.update({ id: j1.id }, { status: 'cancelled', pendingPayloadJson: null, heartbeatAtUtc: null, workerId: null });
  });

  it('6: RootMissing marks JobQueueItem failed with outcome & lastError surfaced on /api/ingest/jobs/:id', async () => {
    const missing = path.join(tmpRoot, 'non-existent-mount');
    const lib = await libRepo.save(libRepo.create({ name: 'MissingRootJob', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(missing) }));

    const job = await scanner.enqueueLibraryScan(lib.id, false);
    await jobQueue.drainQueueForTests(TaskSchedulerConstants.ScanQueue);

    const updated = await jobRepo.findOneOrFail({ where: { id: job.id } });
    expect(updated.status).toBe('failed');
    expect(updated.outcome).toBe('RootMissing');
    expect(updated.lastError).toContain('inaccessible');
    expect(updated.resultJson).toBeTruthy();

    const ingestRes = await request(app.getHttpServer())
      .get(`/api/ingest/jobs/${job.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(ingestRes.body.status).toBe('failed');
    expect(ingestRes.body.outcome).toBe('RootMissing');
    expect(ingestRes.body.lastError).toContain('inaccessible');
    expect(ingestRes.body.result.outcome).toBe(ScanOutcome.RootMissing);
  });

  it('7: multi-root partial empty safeguard preserves catalog for the emptied root', async () => {
    const mr1 = path.join(tmpRoot, 'mr1');
    const mr2 = path.join(tmpRoot, 'mr2');
    await createPng(path.join(mr1, 'SeriesOne', 'Ch. 01', '001.png'), { r: 100, g: 100, b: 100 });
    await createPng(path.join(mr2, 'SeriesTwo', 'Ch. 01', '001.png'), { r: 150, g: 150, b: 150 });

    const lib = await libRepo.save(libRepo.create({ name: 'MultiRootSafe', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(mr1) }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(mr2) }));

    await scanner.scanLibrary(lib.id, false);
    expect(await seriesRepo.count({ where: { libraryId: lib.id } })).toBe(2);

    fs.rmSync(path.join(mr2, 'SeriesTwo'), { recursive: true, force: true });
    const res = await scanner.scanLibrary(lib.id, false);
    expect(res.outcome).toBe(ScanOutcome.RootEmpty);
    expect(res.emptyRoots).toEqual([normalizePath(mr2)]);
    expect(await seriesRepo.count({ where: { libraryId: lib.id } })).toBe(2);
  });

  it('8: transient EACCES stat error preserves catalog entry while ENOENT cleans it up', async () => {
    const root = path.join(tmpRoot, 'stat-errors');
    const keepFile = path.join(root, 'StatSeries', 'Ch. 01', '001.png');
    const goneFile = path.join(root, 'StatSeries', 'Ch. 02', '001.png');
    const healthyFile = path.join(root, 'StatSeries', 'Ch. 03', '001.png');
    await createPng(keepFile, { r: 50, g: 50, b: 50 });
    await createPng(goneFile, { r: 90, g: 90, b: 90 });
    await createPng(healthyFile, { r: 120, g: 120, b: 120 });

    const lib = await libRepo.save(libRepo.create({ name: 'StatErrorLib', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(root) }));

    await scanner.scanLibrary(lib.id, false);
    expect((await seriesRepo.findOneOrFail({ where: { libraryId: lib.id } })).pages).toBe(3);

    // Real ENOENT removal for goneFile
    fs.unlinkSync(goneFile);

    // Simulate transient EACCES on keepFile during fsp.stat (healthyFile stays readable so root isn't empty)
    const realStat = jest.requireActual('fs/promises').stat;
    statOverrides.fn = (async (p: any, opts?: any) => {
      if (normalizePath(String(p)) === normalizePath(keepFile)) {
        const err = new Error('permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return realStat(p, opts);
    }) as typeof fsp.stat;

    try {
      const res = await scanner.scanLibrary(lib.id, false);
      expect(res.statErrorCount).toBe(1);
      expect(res.filesDeleted).toBe(1);
      const remaining = await fileRepo.find({
        where: [
          { filePath: normalizePath(keepFile) },
          { filePath: normalizePath(goneFile) },
          { filePath: normalizePath(healthyFile) },
        ],
      });
      expect(remaining.map((f) => f.filePath).sort()).toEqual(
        [normalizePath(keepFile), normalizePath(healthyFile)].sort(),
      );
      expect((await seriesRepo.findOneOrFail({ where: { libraryId: lib.id } })).pages).toBe(2);
    } finally {
      statOverrides.fn = undefined;
    }
  });

  it('9: overlapping roots match longest boundary in scan-folder, honor abortOnNoSeriesMatch, and isolate MangaFile per library', async () => {
    const rootA = path.join(tmpRoot, 'overlap-lib');
    const rootB = path.join(tmpRoot, 'overlap-lib2');
    const nestedDir = path.join(rootB, 'SharedFolder');
    await createPng(path.join(rootA, 'SeriesA', 'Ch. 01', '001.png'), { r: 20, g: 20, b: 200 });
    await createPng(path.join(nestedDir, 'Ch. 01', '001.png'), { r: 200, g: 20, b: 20 });

    const libA = await libRepo.save(libRepo.create({ name: 'OverlapA', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: libA.id, path: normalizePath(rootA) }));

    const libB = await libRepo.save(libRepo.create({ name: 'OverlapB', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: libB.id, path: normalizePath(rootB) }));

    // Overlapping child root inside rootA also works without hijacking MangaFile rows
    const libSub = await libRepo.save(libRepo.create({ name: 'OverlapSub', type: LibraryType.Image }));
    await folderRepo.save(folderRepo.create({ libraryId: libSub.id, path: normalizePath(path.join(rootA, 'SeriesA')) }));

    await scanner.scanLibrary(libA.id, false);
    await scanner.scanLibrary(libSub.id, false);
    const samePathRows = await fileRepo.find({ where: { filePath: normalizePath(path.join(rootA, 'SeriesA', 'Ch. 01', '001.png')) } });
    expect(samePathRows).toHaveLength(2);

    // scan-folder for rootB/SharedFolder MUST match libB, NOT libA
    const sfRes = await request(app.getHttpServer())
      .post('/api/Library/scan-folder')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ folderPath: nestedDir, abortOnNoSeriesMatch: false })
      .expect(200);
    expect(sfRes.body.ok).toBe(true);
    const sfJob = await jobRepo.findOneOrFail({ where: { id: sfRes.body.jobId } });
    expect(JSON.parse(sfJob.payloadJson).libraryId).toBe(libB.id);
    await jobQueue.cancelJob(sfJob.id);

    // abortOnNoSeriesMatch: true on an unowned folder aborts cleanly without creating a job
    const abortRes = await request(app.getHttpServer())
      .post('/api/Library/scan-folder')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ folderPath: path.join(rootB, 'NoSuchSeriesYet'), abortOnNoSeriesMatch: true })
      .expect(200);
    expect(abortRes.body.ok).toBe(true);
    expect(abortRes.body.aborted).toBe(true);
    expect(abortRes.body.jobId).toBeNull();
  });

  it('10: cross-process SQLite lease blocks concurrent scan jobs and recovers stale heartbeat', async () => {
    const queueA = new JobQueueService(jobRepo);
    const queueB = new JobQueueService(jobRepo);
    queueA.setWorkersEnabled(false);
    queueB.setWorkersEnabled(false);

    let active = 0;
    let maxConcurrent = 0;
    const executed: string[] = [];

    const handler = async (payload: { name: string }) => {
      active++;
      if (active > maxConcurrent) maxConcurrent = active;
      executed.push(payload.name);
      await new Promise((r) => setTimeout(r, 120));
      active--;
    };
    queueA.registerHandler('test.lease', handler);
    queueB.registerHandler('test.lease', handler);

    await queueA.enqueue('test.lease', { name: 'job-1' }, { queue: TaskSchedulerConstants.ScanQueue });
    await queueA.enqueue('test.lease', { name: 'job-2' }, { queue: TaskSchedulerConstants.ScanQueue });

    const [ranA, ranB] = await Promise.all([
      queueA.processNextOnce(TaskSchedulerConstants.ScanQueue),
      queueB.processNextOnce(TaskSchedulerConstants.ScanQueue),
    ]);

    expect([ranA, ranB].filter(Boolean)).toHaveLength(1);
    expect(maxConcurrent).toBe(1);
    expect(executed).toHaveLength(1);

    // Drain remaining job
    await queueB.processNextOnce(TaskSchedulerConstants.ScanQueue);
    expect(executed).toHaveLength(2);

    // Stale heartbeat recovery unblocks abandoned running job
    const staleJob = await queueA.enqueue('test.lease', { name: 'stale-job' }, { queue: TaskSchedulerConstants.ScanQueue });
    const oldHb = new Date(Date.now() - 120_000).toISOString();
    await jobRepo.update({ id: staleJob.id }, { status: 'running', workerId: 'dead-host:99999:abcd', heartbeatAtUtc: oldHb });
    const recovered = await queueB.recoverStaleRunningJobs(90_000, false);
    expect(recovered).toBeGreaterThanOrEqual(1);
    expect((await jobRepo.findOneOrFail({ where: { id: staleJob.id } })).status).toBe('queued');
    await queueB.processNextOnce(TaskSchedulerConstants.ScanQueue);
    expect((await jobRepo.findOneOrFail({ where: { id: staleJob.id } })).status).toBe('completed');
  });

  it('11: ArchiveService.inspectArchive opens CBZ and EPUB only once', async () => {
    const p1 = await createPngBuf({ r: 220, g: 50, b: 50 });
    const p2 = await createPngBuf({ r: 50, g: 220, b: 50 });
    const cbzPath = path.join(tmpRoot, 'single-pass', 'OnePass Ch. 001.cbz');
    await createZip(cbzPath, [
      {
        name: 'ComicInfo.xml',
        content: '<?xml version="1.0"?><ComicInfo><Series>OnePass</Series><Number>1</Number><Pages><Page Image="1" Type="FrontCover"/></Pages></ComicInfo>',
      },
      { name: '001.png', content: p1 },
      { name: '002.png', content: p2 },
    ]);

    const epubPath = path.join(tmpRoot, 'single-pass', 'Book.epub');
    await createZip(epubPath, [
      {
        name: 'META-INF/container.xml',
        content: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      },
      {
        name: 'OEBPS/content.opf',
        content: `<?xml version="1.0"?><package><metadata><dc:title>Book</dc:title><dc:creator>Author</dc:creator></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>`,
      },
      { name: 'OEBPS/ch1.xhtml', content: '<html><body><p>Hello world chapter one</p></body></html>' },
      { name: 'OEBPS/ch2.xhtml', content: '<html><body><p>Second chapter text here</p></body></html>' },
      { name: 'OEBPS/cover.png', content: p1 },
    ]);

    yauzlOpenCounter.count = 0;
    const cbzRes = await archive.inspectArchive(cbzPath, { readComicInfo: true, readCover: true });
    expect(cbzRes.pageCount).toBe(2);
    expect(cbzRes.comicInfo?.series).toBe('OnePass');
    expect(cbzRes.coverEntryName).toBe('002.png');
    expect(cbzRes.coverBuffer?.length).toBeGreaterThan(0);
    expect(yauzlOpenCounter.count).toBe(1);

    yauzlOpenCounter.count = 0;
    const epubRes = await archive.inspectArchive(epubPath, { readComicInfo: true, readCover: true });
    expect(epubRes.pageCount).toBe(2);
    expect(epubRes.epubMeta?.wordCount).toBeGreaterThan(0);
    expect(epubRes.coverBuffer?.length).toBeGreaterThan(0);
    expect(yauzlOpenCounter.count).toBe(1);
  });

  it('12: updating ServerSettingKey.TaskScan reconciles dynamic SchedulerService cron', async () => {
    await request(app.getHttpServer())
      .post('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ taskScan: '0 4 * * *' })
      .expect(200);
    expect(scheduler.getActiveScanCron()).toBe('0 4 * * *');

    await request(app.getHttpServer())
      .post('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ taskScan: 'weekly' })
      .expect(200);
    expect(scheduler.getActiveScanCron()).toBe('0 2 * * 0');

    await request(app.getHttpServer())
      .post('/api/Settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ taskScan: 'disabled' })
      .expect(200);
    expect(scheduler.getActiveScanCron()).toBeNull();
  });
});
