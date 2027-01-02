import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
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
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { PDFDocument } from 'pdf-lib';
import { In, Repository } from 'typeorm';
import { AccessControlService, AuthenticatedPrincipal } from '../auth/auth.guards';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { isSafeArchiveEntryName, normalizePath, resolveContainedPath, sanitizeFileName } from '../../common/path-safety';
import { Library } from '../../infrastructure/database/entities';
import { ArchiveService } from '../../infrastructure/media/archive.service';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { ScannerService } from '../scanner/scanner.service';

export const ALLOWED_INGEST_EXTENSIONS = new Set(['.cbz', '.zip', '.epub', '.pdf']);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_SINGLE_ENTRY_BYTES = 128 * 1024 * 1024; // 128 MiB
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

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
export class IngestService {
  private readonly logger = new Logger(IngestService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    private readonly archive: ArchiveService,
    private readonly scanner: ScannerService,
    private readonly jobQueue: JobQueueService,
    private readonly accessControl: AccessControlService,
  ) {}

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
          const tmpDest = `${dest}.${process.pid}.${Date.now()}.tmp`;
          await fsp.copyFile(src, tmpDest);
          await fsp.rename(tmpDest, dest);
          await fsp.rm(src, { force: true });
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
    const meta = await this.loadMeta(uploadId);
    const sessionDir = this.getSessionDir(uploadId);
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

    const out = fs.createWriteStream(assembledPath);
    try {
      for (let i = 0; i < meta.totalChunks; i++) {
        const partPath = path.join(chunksDir, `${i}.part`);
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(partPath);
          rs.on('data', (chunk: Buffer | string) => {
            const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            hash.update(buf);
            assembledBytes += buf.length;
          });
          rs.on('error', reject);
          rs.on('end', resolve);
          rs.pipe(out, { end: false });
        });
        await fsp.rm(partPath, { force: true });
      }
      await new Promise<void>((resolve, reject) => {
        out.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      out.destroy();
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

  async abortSession(uploadId: string) {
    const sessionDir = this.getSessionDir(uploadId);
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
