import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { PDFDocument } from 'pdf-lib';
import { EntityManager, In, Repository } from 'typeorm';
import { AccessControlService, AuthenticatedPrincipal } from '../auth/auth.guards';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { TaskSchedulerConstants } from '../../common/constants';
import { MangaFormat, ScanOutcome } from '../../common/enums';
import { isPathInsideRoot, isSafeArchiveEntryName, normalizePath, normalizePathForCompare, normalizeSeriesName, resolveContainedPath, sanitizeFileName } from '../../common/path-safety';
import { JobQueueItem, Library, MangaFile } from '../../infrastructure/database/entities';
import { ArchiveService } from '../../infrastructure/media/archive.service';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { KavitaParser } from '../scanner/parser';
import { ScannerService } from '../scanner/scanner.service';

export const ALLOWED_INGEST_EXTENSIONS = new Set(['.cbz', '.zip', '.epub', '.pdf']);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_SINGLE_ENTRY_BYTES = 128 * 1024 * 1024; // 128 MiB
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const CHAPTER_JOB = 'ingest.commit-hash-chapter';
const CHAPTER_MARKER = 'chapter-commit';
const CHAPTER_JOURNAL = 'chapter-replacement.json';

interface ChapterUpload {
  meta: IngestSessionMeta;
  series: string;
  seriesTitle: string;
  localizedSeries: string;
  volume: string;
  chapter: string;
  pages: number;
  identity: string;
}

interface ReplacementJournal {
  oldPaths: string[];
  scanned: boolean;
}

export interface IngestSessionMeta {
  uploadId: string;
  libraryId: number;
  targetRoot: string;
  seriesFolder: string;
  fileName: string;
  finalPath: string;
  totalBytes: number;
  chunkSize: number;
  totalChunks: number;
  sha256: string;
  overwrite: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface CreateSessionInput {
  libraryId: number;
  seriesName?: string;
  fileName: string;
  totalBytes: number;
  chunkSize?: number;
  sha256: string;
  overwrite?: boolean;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned.slice(0, 180);
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function readMagicBytes(filePath: string, length = 8): Promise<Buffer> {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

@Injectable()
export class IngestService implements OnModuleInit {
  private readonly logger = new Logger(IngestService.name);
  private readonly completing = new Set<string>();
  private chapterEnqueue: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    private readonly archive: ArchiveService,
    private readonly scanner: ScannerService,
    private readonly jobQueue: JobQueueService,
    private readonly accessControl: AccessControlService,
  ) {}

  onModuleInit(): void {
    this.jobQueue.registerHandler<ChapterUpload>(CHAPTER_JOB, upload => this.commitHashChapter(upload));
  }

  private assertValidUploadId(uploadId: string): void {
    if (!UUID_V4_RE.test(uploadId)) {
      throw new BadRequestException('Invalid upload session ID');
    }
  }

  private getSessionDir(uploadId: string): string {
    this.assertValidUploadId(uploadId);
    return resolveContainedPath(this.config.ingestStagingDir, uploadId);
  }

  private getMetaPath(uploadId: string): string {
    return path.join(this.getSessionDir(uploadId), 'meta.json');
  }

  private getChunksDir(uploadId: string): string {
    return path.join(this.getSessionDir(uploadId), 'chunks');
  }

  async getDiskFreeBytes(targetDir: string): Promise<number | null> {
    try {
      await fsp.mkdir(targetDir, { recursive: true });
      const stats = await fsp.statfs(targetDir);
      return Number(stats.bavail) * Number(stats.bsize);
    } catch {
      return null;
    }
  }

  async getCapabilities() {
    const diskFreeBytes = await this.getDiskFreeBytes(this.config.ingestStagingDir);
    return {
      version: this.config.version,
      supportedExtensions: [...ALLOWED_INGEST_EXTENSIONS],
      maxChunkBytes: this.config.ingestMaxChunkBytes,
      maxFileBytes: this.config.ingestMaxFileBytes,
      minFreeBytes: this.config.ingestMinFreeBytes,
      diskFreeBytes,
      librariesRoot: normalizePath(this.config.librariesRoot),
    };
  }

  async listLibraries(principal?: AuthenticatedPrincipal) {
    let whereClause: Record<string, any> = {};
    if (principal && !principal.isAdmin) {
      const ids = await this.accessControl.getUploadableLibraryIds(principal.userId, false);
      if (ids.length === 0) return [];
      whereClause = { id: In(ids) };
    }
    const libs = await this.libraryRepo.find({
      where: whereClause,
      relations: { folders: true },
      order: { name: 'ASC' },
    });
    return libs.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      ownerUserId: l.ownerUserId ?? null,
      defaultFolder: l.folders?.[0]?.path ? normalizePath(l.folders[0].path) : null,
      folderCount: (l.folders ?? []).length,
    }));
  }

  private async ensureDiskSpace(targetDir: string, incomingBytes: number): Promise<void> {
    const free = await this.getDiskFreeBytes(targetDir);
    if (free === null) return;
    if (free - incomingBytes < this.config.ingestMinFreeBytes) {
      throw new ServiceUnavailableException(
        `Insufficient disk space (free=${free}, requiredReserve=${this.config.ingestMinFreeBytes}, incoming=${incomingBytes})`,
      );
    }
  }

  async createSession(input: CreateSessionInput, principal?: AuthenticatedPrincipal) {
    const libraryId = Number(input.libraryId);
    if (!Number.isInteger(libraryId) || libraryId <= 0) {
      throw new BadRequestException('Valid libraryId is required');
    }
    if (principal && !principal.isAdmin) {
      const allowed = await this.accessControl.canUploadToLibrary(principal.userId, libraryId, false);
      if (!allowed) {
        throw new ForbiddenException('You do not have access to upload to this library');
      }
    }

    const totalBytes = Number(input.totalBytes);
    if (!Number.isInteger(totalBytes) || totalBytes <= 0) {
      throw new BadRequestException('totalBytes must be a positive integer');
    }
    if (totalBytes > this.config.ingestMaxFileBytes) {
      throw new PayloadTooLargeException(`File exceeds max allowed size (${this.config.ingestMaxFileBytes} bytes)`);
    }

    const requestedChunk = Number(input.chunkSize ?? Math.min(16 * 1024 * 1024, this.config.ingestMaxChunkBytes));
    if (!Number.isInteger(requestedChunk) || requestedChunk <= 0 || requestedChunk > this.config.ingestMaxChunkBytes) {
      throw new BadRequestException(`chunkSize must be between 1 and ${this.config.ingestMaxChunkBytes} bytes`);
    }

    const sha256 = String(input.sha256 ?? '').trim().toLowerCase();
    if (!SHA256_RE.test(sha256)) {
      throw new BadRequestException('sha256 must be a 64-character hex digest');
    }

    const safeFileName = sanitizeFileName(String(input.fileName ?? ''));
    const ext = path.extname(safeFileName).toLowerCase();
    if (!ALLOWED_INGEST_EXTENSIONS.has(ext)) {
      throw new BadRequestException(`Unsupported file extension: ${ext || '(none)'}`);
    }

    const lib = await this.libraryRepo.findOne({ where: { id: libraryId }, relations: { folders: true } });
    if (!lib) {
      throw new NotFoundException('Library not found');
    }
    const targetRoot = lib.folders?.[0]?.path;
    if (!targetRoot) {
      throw new BadRequestException('Target library has no configured root folder');
    }

    const seriesFolder = input.seriesName?.trim()
      ? sanitizeSegment(input.seriesName, 'Unsorted')
      : sanitizeSegment(path.basename(safeFileName, ext), 'Unsorted');
    const finalPath = resolveContainedPath(targetRoot, path.join(seriesFolder, safeFileName));
    const overwrite = Boolean(input.overwrite);

    // Check existing file idempotency before allocating staging space
    if (fs.existsSync(finalPath)) {
      const existingHash = await computeFileSha256(finalPath);
      if (existingHash === sha256) {
        return {
          duplicate: true,
          finalPath: normalizePath(finalPath),
          libraryId: lib.id,
          uploadId: null,
          chunkSize: requestedChunk,
          totalChunks: Math.ceil(totalBytes / requestedChunk),
          uploadedChunks: [],
        };
      }
      if (!overwrite) {
        throw new ConflictException(`File already exists with different content: ${safeFileName}`);
      }
    }

    await this.ensureDiskSpace(this.config.ingestStagingDir, totalBytes);
    await this.ensureDiskSpace(targetRoot, totalBytes);

    const uploadId = crypto.randomUUID();
    const sessionDir = this.getSessionDir(uploadId);
    const chunksDir = this.getChunksDir(uploadId);
    await fsp.mkdir(chunksDir, { recursive: true });

    const totalChunks = Math.ceil(totalBytes / requestedChunk);
    const nowIso = new Date().toISOString();
    const meta: IngestSessionMeta = {
      uploadId,
      libraryId: lib.id,
      targetRoot: normalizePath(targetRoot),
      seriesFolder,
      fileName: safeFileName,
      finalPath: normalizePath(finalPath),
      totalBytes,
      chunkSize: requestedChunk,
      totalChunks,
      sha256,
      overwrite,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    };

    await fsp.writeFile(this.getMetaPath(uploadId), JSON.stringify(meta, null, 2), 'utf8');
    return {
      duplicate: false,
      uploadId,
      chunkSize: requestedChunk,
      totalChunks,
      uploadedChunks: [],
      finalPath: meta.finalPath,
      libraryId: meta.libraryId,
    };
  }

  private async loadMeta(uploadId: string): Promise<IngestSessionMeta> {
    const metaPath = this.getMetaPath(uploadId);
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      return JSON.parse(raw) as IngestSessionMeta;
    } catch {
      throw new NotFoundException('Upload session not found');
    }
  }

  private async listUploadedChunks(uploadId: string): Promise<number[]> {
    const dir = this.getChunksDir(uploadId);
    try {
      const names = await fsp.readdir(dir);
      return names
        .map((n) => /^(\d+)\.part$/.exec(n))
        .filter((m): m is RegExpExecArray => Boolean(m))
        .map((m) => Number(m[1]))
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  async getSessionStatus(uploadId: string) {
    const meta = await this.loadMeta(uploadId);
    const uploadedChunks = await this.listUploadedChunks(uploadId);
    return {
      uploadId: meta.uploadId,
      libraryId: meta.libraryId,
      seriesFolder: meta.seriesFolder,
      fileName: meta.fileName,
      totalBytes: meta.totalBytes,
      chunkSize: meta.chunkSize,
      totalChunks: meta.totalChunks,
      uploadedChunks,
      overwrite: meta.overwrite,
      createdAtUtc: meta.createdAtUtc,
      updatedAtUtc: meta.updatedAtUtc,
    };
  }

  async writeChunkStream(uploadId: string, chunkIndex: number, req: Request, expectedChunkSha256?: string) {
    const meta = await this.loadMeta(uploadId);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= meta.totalChunks) {
      throw new BadRequestException(`chunkIndex must be between 0 and ${meta.totalChunks - 1}`);
    }

    const expectedBytes =
      chunkIndex === meta.totalChunks - 1
        ? meta.totalBytes - chunkIndex * meta.chunkSize
        : meta.chunkSize;
    if (expectedBytes <= 0 || expectedBytes > this.config.ingestMaxChunkBytes) {
      throw new BadRequestException('Invalid expected chunk size');
    }

    const chunksDir = this.getChunksDir(uploadId);
    const finalPart = path.join(chunksDir, `${chunkIndex}.part`);
    const tmpPart = path.join(chunksDir, `${chunkIndex}.part.${Date.now()}.tmp`);

    const hash = crypto.createHash('sha256');
    let received = 0;

    await new Promise<void>((resolve, reject) => {
      const ws = fs.createWriteStream(tmpPart);
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        ws.destroy();
        reject(err);
      };

      req.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > expectedBytes) {
          req.destroy();
          fail(new PayloadTooLargeException(`Chunk ${chunkIndex} exceeds expected size (${expectedBytes} bytes)`));
          return;
        }
        hash.update(chunk);
      });
      req.on('error', fail);
      ws.on('error', fail);
      ws.on('finish', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      req.pipe(ws);
    }).catch(async (err) => {
      await fsp.rm(tmpPart, { force: true }).catch(() => undefined);
      throw err;
    });

    if (received !== expectedBytes) {
      await fsp.rm(tmpPart, { force: true }).catch(() => undefined);
      throw new BadRequestException(`Chunk ${chunkIndex} size mismatch: expected ${expectedBytes}, got ${received}`);
    }

    const actualHash = hash.digest('hex');
    if (expectedChunkSha256 && SHA256_RE.test(expectedChunkSha256.trim())) {
      if (actualHash !== expectedChunkSha256.trim().toLowerCase()) {
        await fsp.rm(tmpPart, { force: true }).catch(() => undefined);
        throw new HttpException(`Chunk ${chunkIndex} SHA-256 mismatch`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
    }

    await fsp.rename(tmpPart, finalPart);
    meta.updatedAtUtc = new Date().toISOString();
    await fsp.writeFile(this.getMetaPath(uploadId), JSON.stringify(meta, null, 2), 'utf8');

    return {
      uploadId,
      chunkIndex,
      bytes: received,
      sha256: actualHash,
    };
  }

  private async validateAssembledFile(assembledPath: string, ext: string): Promise<void> {
    const magic = await readMagicBytes(assembledPath, 8);
    if (ext === '.cbz' || ext === '.zip' || ext === '.epub') {
      const isZip =
        magic.length >= 4 &&
        magic[0] === 0x50 &&
        magic[1] === 0x4b &&
        ((magic[2] === 0x03 && magic[3] === 0x04) || (magic[2] === 0x05 && magic[3] === 0x06));
      if (!isZip) {
        throw new BadRequestException(`Invalid magic bytes for ${ext} archive`);
      }
      let entries;
      try {
        entries = await this.archive.listEntries(assembledPath);
      } catch (err) {
        throw new BadRequestException(`Corrupt or unreadable archive: ${(err as Error).message}`);
      }
      if (entries.length === 0) {
        throw new BadRequestException('Archive contains no entries');
      }
      if (entries.length > MAX_ARCHIVE_ENTRIES) {
        throw new BadRequestException(`Archive exceeds max entry count (${MAX_ARCHIVE_ENTRIES})`);
      }
      let totalUncompressed = 0;
      for (const entry of entries) {
        if (!isSafeArchiveEntryName(entry.name)) {
          throw new BadRequestException(`Unsafe archive entry path rejected: ${entry.name}`);
        }
        if (entry.uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
          throw new BadRequestException(`Archive entry exceeds max uncompressed size: ${entry.name}`);
        }
        totalUncompressed += entry.uncompressedSize;
        if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          throw new BadRequestException('Archive exceeds maximum total uncompressed size');
        }
      }
      return;
    }

    if (ext === '.pdf') {
      const isPdf = magic.length >= 5 && magic.subarray(0, 5).toString('ascii') === '%PDF-';
      if (!isPdf) {
        throw new BadRequestException('Invalid magic bytes for PDF file');
      }
      try {
        const buf = await fsp.readFile(assembledPath);
        await PDFDocument.load(buf, { ignoreEncryption: true });
      } catch (err) {
        throw new BadRequestException(`Corrupt or unreadable PDF: ${(err as Error).message}`);
      }
      return;
    }

    throw new BadRequestException(`Unsupported extension: ${ext}`);
  }

  private async moveAtomic(src: string, dest: string): Promise<void> {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        await fsp.rename(src, dest);
        return;
      } catch (err: any) {
        if (err?.code === 'EXDEV') {
          const tmpDest = dest + '.' + crypto.randomUUID() + '.tmp';
          try {
            await fsp.copyFile(src, tmpDest, fs.constants.COPYFILE_EXCL);
            await fsp.rename(tmpDest, dest);
            await fsp.rm(src, { force: true });
          } finally {
            await fsp.rm(tmpDest, { force: true }).catch(() => undefined);
          }
          return;
        }
        if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 9) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        throw err;
      }
    }
  }

  async completeSession(uploadId: string) {
    if (this.completing.has(uploadId)) throw new ConflictException('Upload completion is already in progress');
    this.completing.add(uploadId);
    try {
      return await this.assembleAndCommit(uploadId);
    } finally {
      this.completing.delete(uploadId);
    }
  }

  private async assembleAndCommit(uploadId: string) {
    const meta = await this.loadMeta(uploadId);
    const sessionDir = this.getSessionDir(uploadId);
    if (fs.existsSync(path.join(sessionDir, CHAPTER_MARKER))) {
      throw new ConflictException('Upload already submitted for scanning');
    }
    const chunksDir = this.getChunksDir(uploadId);

    const missing: number[] = [];
    for (let i = 0; i < meta.totalChunks; i++) {
      if (!fs.existsSync(path.join(chunksDir, `${i}.part`))) {
        missing.push(i);
      }
    }
    if (missing.length > 0) {
      throw new BadRequestException(`Missing chunks: ${missing.slice(0, 20).join(', ')}`);
    }

    await this.ensureDiskSpace(meta.targetRoot, meta.totalBytes);

    const ext = path.extname(meta.fileName).toLowerCase();
    const assembledPath = path.join(sessionDir, `assembled${ext}`);
    const hash = crypto.createHash('sha256');
    let assembledBytes = 0;

    async function* parts() {
      for (let i = 0; i < meta.totalChunks; i++) {
        const partPath = path.join(chunksDir, `${i}.part`);
        for await (const chunk of fs.createReadStream(partPath)) {
          hash.update(chunk);
          assembledBytes += chunk.length;
          yield chunk;
        }
        await fsp.rm(partPath, { force: true });
      }
    }
    try {
      await pipeline(parts(), fs.createWriteStream(assembledPath));
    } catch (err) {
      await fsp.rm(assembledPath, { force: true }).catch(() => undefined);
      throw err;
    }

    if (assembledBytes !== meta.totalBytes) {
      await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
      throw new BadRequestException(`Assembled size mismatch: expected ${meta.totalBytes}, got ${assembledBytes}`);
    }

    const digest = hash.digest('hex');
    if (digest !== meta.sha256) {
      await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
      throw new HttpException(`SHA-256 mismatch: expected ${meta.sha256}, got ${digest}`, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    try {
      await this.validateAssembledFile(assembledPath, ext);
    } catch (err) {
      await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }

    // Re-check containment & overwrite rule immediately before final move
    const finalPath = resolveContainedPath(meta.targetRoot, path.join(meta.seriesFolder, meta.fileName));
    if (ext === '.cbz' && meta.seriesFolder === digest && meta.fileName === digest + '.cbz') {
      const chapterCommit = await this.enqueueHashChapter(meta, assembledPath, finalPath);
      if (chapterCommit) return chapterCommit;
    }
    if (fs.existsSync(finalPath)) {
      const existingHash = await computeFileSha256(finalPath);
      if (existingHash === digest) {
        await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
        return {
          status: 'duplicate',
          duplicate: true,
          finalPath: normalizePath(finalPath),
          libraryId: meta.libraryId,
          jobId: null,
          sha256: digest,
        };
      }
      if (!meta.overwrite) {
        await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
        throw new ConflictException(`File already exists with different content: ${meta.fileName}`);
      }
    }

    await this.moveAtomic(assembledPath, finalPath);
    await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);

    const job = await this.scanner.enqueueLibraryScan(meta.libraryId, {
      force: false,
      scopedFolders: [path.dirname(finalPath)],
    });
    this.logger.log(`Ingested ${meta.seriesFolder}/${meta.fileName} (${assembledBytes} bytes) -> library #${meta.libraryId}, scan job #${job.id}`);

    return {
      status: 'accepted',
      duplicate: false,
      finalPath: normalizePath(finalPath),
      libraryId: meta.libraryId,
      jobId: job.id,
      sha256: digest,
    };
  }

  private async enqueueHashChapter(meta: IngestSessionMeta, assembledPath: string, finalPath: string) {
    const sessionDir = this.getSessionDir(meta.uploadId);
    const library = await this.libraryRepo.findOneByOrFail({ id: meta.libraryId });
    const inspection = await this.archive.inspectArchive(assembledPath, { readCover: false });
    const parsed = KavitaParser.parseFile(finalPath, meta.targetRoot, library.type, library.enableMetadata, inspection.comicInfo);
    const chapter = KavitaParser.exactChapterNumber(inspection.comicInfo?.number);
    const seriesTitle = inspection.comicInfo?.series?.trim().normalize('NFC').toLowerCase() ?? '';
    const series = normalizeSeriesName(seriesTitle);
    if (!library.enableMetadata || !chapter || !series || !parsed || parsed.isSpecial || inspection.pageCount < 1) {
      if (!meta.overwrite) return null;
      throw new BadRequestException('Hash-named CBZ requires ComicInfo Series and a single numeric Number, enabled library metadata, and at least one image');
    }
    const upload: ChapterUpload = {
      meta, chapter, series, seriesTitle, localizedSeries: normalizeSeriesName(parsed.localizedSeries),
      volume: parsed.volumes, pages: inspection.pageCount,
      identity: JSON.stringify([meta.libraryId, series, parsed.volumes, chapter]),
    };

    const run = this.chapterEnqueue.then(async () => {
      await this.assertHashPath(meta.targetRoot, finalPath);
      if (fs.existsSync(finalPath)) {
        if (await computeFileSha256(finalPath) !== meta.sha256) {
          throw new ConflictException('Content-addressed destination contains different bytes');
        }
        await fsp.rm(sessionDir, { recursive: true, force: true });
        return { status: 'duplicate', duplicate: true, finalPath: normalizePath(finalPath), libraryId: meta.libraryId, jobId: null, sha256: meta.sha256 };
      }
      await fsp.writeFile(path.join(sessionDir, CHAPTER_MARKER), '', { flag: 'wx' });
      try {
        const job = await this.jobQueue.enqueue(CHAPTER_JOB, upload, {
          queue: TaskSchedulerConstants.ScanQueue,
          beforeEnqueue: async manager => {
            if (meta.overwrite) return;
            const pending = await manager.getRepository(JobQueueItem).createQueryBuilder('job')
              .where('job.jobType = :type AND job.status IN (:...states)', { type: CHAPTER_JOB, states: ['queued', 'running'] })
              .andWhere("json_extract(job.payloadJson, '$.identity') = :identity", { identity: upload.identity })
              .andWhere("json_extract(job.payloadJson, '$.meta.sha256') != :digest", { digest: meta.sha256 })
              .getExists();
            if (pending || (await this.findChapterFiles(manager, upload)).length > 0) {
              throw new ConflictException('Chapter already exists with different content');
            }
          },
        });
        return { status: 'accepted', duplicate: false, finalPath: normalizePath(finalPath), libraryId: meta.libraryId, jobId: job.id, sha256: meta.sha256 };
      } catch (err) {
        await fsp.rm(path.join(sessionDir, CHAPTER_MARKER), { force: true });
        throw err;
      }
    });
    this.chapterEnqueue = run.catch(() => undefined);
    return run;
  }

  private assertHashPath(root: string, file: string): Promise<void> {
    const relative = path.relative(path.resolve(root), path.resolve(file)).split(path.sep);
    if (relative.length !== 2 || !SHA256_RE.test(relative[0]) || relative[1] !== relative[0] + '.cbz') {
      throw new ConflictException('Chapter contains an archive outside the managed hash layout');
    }
    const parent = path.dirname(path.resolve(file));
    return this.assertUnlinkedPath(root, parent, true).then(() => this.assertUnlinkedPath(root, file, false));
  }

  private async assertUnlinkedPath(root: string, target: string, directory: boolean): Promise<void> {
    if (normalizePathForCompare(resolveContainedPath(root, target)) !== normalizePathForCompare(path.resolve(target))) {
      throw new ConflictException('Linked ingest path refused');
    }
    const stats = await fsp.lstat(target).catch(err => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (stats && !(directory ? stats.isDirectory() : stats.isFile())) {
      throw new ConflictException('Unexpected file type at ingest path');
    }
  }

  private async findChapterFiles(manager: EntityManager, upload: ChapterUpload): Promise<MangaFile[]> {
    const { meta, series, localizedSeries, volume, chapter } = upload;
    const files = await manager.getRepository(MangaFile).createQueryBuilder('file')
      .innerJoin('file.chapter', 'chapter').innerJoin('chapter.volume', 'volume').innerJoin('volume.series', 'series')
      .where('series.libraryId = :libraryId AND series.format = :format', { libraryId: meta.libraryId, format: MangaFormat.Archive })
      .andWhere('(series.normalizedName = :series OR series.normalizedOriginalName = :series OR (:localized != \'\' AND series.normalizedLocalizedName = :localized))', { series, localized: localizedSeries })
      .andWhere('volume.name = :volume AND chapter.isSpecial = 0', { volume })
      .andWhere('chapter.range IN (:...chapters)', { chapters: [...new Set([chapter, KavitaParser.parseRange(chapter).normalized])] })
      .getMany();
    const matches: MangaFile[] = [];
    for (const file of files) {
      if (!isPathInsideRoot(path.resolve(file.filePath), path.resolve(meta.targetRoot), { allowEqual: false })) {
        throw new ConflictException('Matching chapter has files outside the upload root');
      }
      await this.assertUnlinkedPath(meta.targetRoot, file.filePath, false);
      const info = await this.archive.getComicInfo(file.filePath);
      if (info?.series?.trim().normalize('NFC').toLowerCase() !== upload.seriesTitle) {
        throw new ConflictException('Existing archive has ambiguous series metadata');
      }
      if (KavitaParser.exactChapterNumber(info?.number) === chapter && KavitaParser.parseRange(info?.volume ?? '').normalized === volume) {
        await this.assertHashPath(meta.targetRoot, file.filePath);
        matches.push(file);
      }
    }
    if (new Set(matches.map(file => file.chapterId)).size > 1) {
      throw new ConflictException('Multiple catalog chapters match the uploaded identity');
    }
    return matches;
  }

  private async commitHashChapter(upload: ChapterUpload) {
    const { meta } = upload;
    const session = this.getSessionDir(meta.uploadId);
    const assembled = path.join(session, 'assembled.cbz');
    const file = path.resolve(meta.finalPath);
    const journalPath = path.join(session, CHAPTER_JOURNAL);
    const backup = (oldPath: string) => oldPath + '.' + meta.uploadId + '.bak';
    const writeJournal = async (value: ReplacementJournal) => {
      await fsp.writeFile(journalPath + '.tmp', JSON.stringify(value));
      await fsp.rename(journalPath + '.tmp', journalPath);
    };
    const library = await this.libraryRepo.findOne({ where: { id: meta.libraryId }, relations: { folders: true } });
    if (!library?.folders.some(folder => normalizePathForCompare(folder.path) === normalizePathForCompare(meta.targetRoot))) {
      throw new ConflictException('The upload library root changed before scanning');
    }
    await this.assertHashPath(meta.targetRoot, file);
    let journal: ReplacementJournal | undefined;
    if (fs.existsSync(journalPath)) journal = JSON.parse(await fsp.readFile(journalPath, 'utf8')) as ReplacementJournal;
    if (!journal && fs.existsSync(file)) {
      if (await computeFileSha256(file) !== meta.sha256) throw new ConflictException('Content-addressed destination changed');
      await fsp.rm(session, { recursive: true, force: true });
      return;
    }
    const existing = !journal ? await this.findChapterFiles(this.libraryRepo.manager, upload) : [];
    if (!journal && existing.length && !meta.overwrite) throw new ConflictException('Chapter already exists with different content');
    if (!journal) {
      const oldPaths = existing.map(old => old.filePath);
      const otherLibraries = oldPaths.length ? await this.libraryRepo.find({ relations: { folders: true } }) : [];
      const otherRoots = await Promise.all(otherLibraries.filter(lib => lib.id !== meta.libraryId)
        .flatMap(lib => lib.folders.map(async folder => await fsp.realpath(folder.path).catch(() => path.resolve(folder.path)))));
      for (const oldPath of oldPaths) {
        if (otherRoots.some(root => isPathInsideRoot(oldPath, root))) {
          throw new ConflictException('Existing archive is under another library root');
        }
        if (await computeFileSha256(oldPath) !== path.basename(oldPath, '.cbz')) {
          throw new ConflictException('Existing archive bytes do not match its managed path');
        }
      }
      journal = { oldPaths, scanned: false };
      await writeJournal(journal);
    }
    const scopes = [...new Set([file, ...journal.oldPaths].map(p => path.dirname(p)))];
    if (!journal.scanned) {
      try {
        if (!fs.existsSync(file)) {
          if (await computeFileSha256(assembled) !== meta.sha256) throw new Error('Staged archive changed before installation');
          await this.archive.inspectReaderArchivePages(assembled, upload.pages, (name, buffer) => {
            if (!buffer?.length) throw new Error('Unreadable archive image: ' + name);
            return Promise.resolve();
          });
          await this.moveAtomic(assembled, file);
        }
        if (await computeFileSha256(file) !== meta.sha256) {
          throw new ConflictException('Installed archive changed during recovery');
        }
        for (const oldPath of journal.oldPaths) {
          await this.assertHashPath(meta.targetRoot, oldPath);
          if (!fs.existsSync(oldPath) && fs.existsSync(backup(oldPath))) continue;
          if (fs.existsSync(backup(oldPath))) throw new ConflictException('Backup already exists');
          await fsp.rename(oldPath, backup(oldPath));
        }
        const result = await this.scanner.scanLibrary(meta.libraryId, { scopedFolders: scopes });
        if (result.outcome !== ScanOutcome.Completed) throw new Error('Scan failed to reconcile the replacement');
        const files = await this.findChapterFiles(this.libraryRepo.manager, upload);
        if (files.length !== 1 ||
            normalizePathForCompare(files[0].filePath) !== normalizePathForCompare(file) ||
            files[0].pages !== upload.pages ||
            (await this.libraryRepo.manager.getRepository(MangaFile).countBy({ chapterId: files[0].chapterId })) !== 1) {
          throw new Error('Scan did not reconcile the replacement to one chapter archive');
        }
        journal.scanned = true;
        await writeJournal(journal);
      } catch (err) {
        for (const oldPath of journal.oldPaths) {
          await this.assertHashPath(meta.targetRoot, oldPath);
          await this.assertUnlinkedPath(meta.targetRoot, backup(oldPath), false);
          if (fs.existsSync(backup(oldPath)) && !fs.existsSync(oldPath)) await fsp.rename(backup(oldPath), oldPath);
        }
        if (fs.existsSync(file) && await computeFileSha256(file) === meta.sha256) {
          if (fs.existsSync(assembled)) {
            if (await computeFileSha256(assembled) !== meta.sha256) throw new Error('Cannot recover upload from staged bytes');
            await fsp.unlink(file);
          } else {
            await this.moveAtomic(file, assembled);
          }
        }
        const rollback = await this.scanner.scanLibrary(meta.libraryId, { scopedFolders: scopes, force: true });
        if (rollback.outcome === ScanOutcome.Completed) {
          await fsp.rm(journalPath, { force: true });
          await fsp.rm(path.join(session, CHAPTER_MARKER), { force: true });
        }
        throw err;
      }
    }
    for (const oldPath of journal.oldPaths) {
      await this.assertHashPath(meta.targetRoot, oldPath);
      await this.assertUnlinkedPath(meta.targetRoot, backup(oldPath), false);
      await fsp.rm(backup(oldPath), { force: true });
      await fsp.rmdir(path.dirname(oldPath)).catch(err => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
      });
    }
    await fsp.rm(session, { recursive: true, force: true });
  }

  async abortSession(uploadId: string) {
    const sessionDir = this.getSessionDir(uploadId);
    if (this.completing.has(uploadId) || fs.existsSync(path.join(sessionDir, CHAPTER_MARKER))) {
      throw new ConflictException('Upload completion is already in progress');
    }
    await fsp.rm(sessionDir, { recursive: true, force: true });
    return { aborted: true, uploadId };
  }

  async getJobStatus(jobId: number) {
    const job = await this.jobQueue.getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');
    let result: Record<string, unknown> | null = null;
    if (job.resultJson) {
      try {
        result = JSON.parse(job.resultJson) as Record<string, unknown>;
      } catch {
        result = null;
      }
    }
    return {
      id: job.id,
      jobType: job.jobType,
      status: job.status,
      outcome: job.outcome,
      result,
      hasPendingFollowUp: Boolean(job.pendingPayloadJson),
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      lastError: job.lastError,
      updatedUtc: job.updatedUtc,
      completedAtUtc: job.completedAtUtc,
    };
  }

  @Cron('0 * * * *')
  async cleanupExpiredSessions(): Promise<number> {
    if (process.env.NODE_ENV === 'test') return 0;
    let cleaned = 0;
    try {
      const entries = await fsp.readdir(this.config.ingestStagingDir, { withFileTypes: true });
      const cutoff = Date.now() - SESSION_TTL_MS;
      for (const e of entries) {
        if (!e.isDirectory() || !UUID_V4_RE.test(e.name)) continue;
        const dir = path.join(this.config.ingestStagingDir, e.name);
        try {
          const stat = await fsp.stat(dir);
          if (stat.mtimeMs < cutoff) {
            if (fs.existsSync(path.join(dir, CHAPTER_JOURNAL))) continue;
            if (fs.existsSync(path.join(dir, CHAPTER_MARKER))) {
              const active = await this.libraryRepo.manager.getRepository(JobQueueItem).createQueryBuilder('job')
                .where('job.jobType = :type AND job.status IN (:...states)', { type: CHAPTER_JOB, states: ['queued', 'running'] })
                .andWhere("json_extract(job.payloadJson, '$.meta.uploadId') = :uploadId", { uploadId: e.name })
                .getExists();
              if (active) continue;
            }
            await fsp.rm(dir, { recursive: true, force: true });
            cleaned++;
          }
        } catch {
          // ignore transient entry
        }
      }
      if (cleaned > 0) {
        this.logger.log(`Cleaned ${cleaned} expired ingest staging session(s)`);
      }
    } catch {
      // ignore if staging dir missing
    }
    return cleaned;
  }
}
