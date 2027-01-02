import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import archiver from 'archiver';
import sharp from 'sharp';
import { AppModule } from '../app.module';
import { LibraryType } from '../common/enums';
import { normalizePath } from '../common/path-safety';
import { FolderPath, Library } from '../infrastructure/database/entities';
import { JobQueueService } from '../infrastructure/queue/job-queue.service';
import { ScannerService } from '../modules/scanner/scanner.service';

function parseArg(name: string, fallback: number): number {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) {
    const v = Number(process.argv[idx + 1]);
    if (Number.isFinite(v) && v > 0) return Math.floor(v);
  }
  return fallback;
}

async function createZip(targetPath: string, entries: Array<{ name: string; content: Buffer | string }>): Promise<void> {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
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

async function main() {
  const seriesCount = parseArg('series', 10);
  const chaptersPerSeries = parseArg('chapters', 10);
  const pagesPerChapter = parseArg('pages', 10);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-bench-'));
  const configDir = path.join(tmpRoot, 'config');
  const libRoot = path.join(tmpRoot, 'manga');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(libRoot, { recursive: true });

  const pageBuf = await sharp({
    create: { width: 80, height: 120, channels: 3, background: { r: 74, g: 198, b: 148 } },
  })
    .png()
    .toBuffer();

  const genStart = Date.now();
  for (let s = 1; s <= seriesCount; s++) {
    const sName = `Bench Series ${String(s).padStart(3, '0')}`;
    for (let c = 1; c <= chaptersPerSeries; c++) {
      const chPad = String(c).padStart(3, '0');
      const entries: Array<{ name: string; content: Buffer | string }> = [
        {
          name: 'ComicInfo.xml',
          content: `<?xml version="1.0" encoding="utf-8"?><ComicInfo><Series>${sName}</Series><Number>${c}</Number><Volume>1</Volume><Writer>Bench Author</Writer><Genre>Action, Sci-Fi</Genre><Tags>bench,synthetic</Tags></ComicInfo>`,
        },
      ];
      for (let p = 1; p <= pagesPerChapter; p++) {
        entries.push({ name: `${String(p).padStart(3, '0')}.png`, content: pageBuf });
      }
      await createZip(path.join(libRoot, sName, `${sName} Ch. ${chPad}.cbz`), entries);
    }
  }
  const genMs = Date.now() - genStart;

  process.env.NODE_ENV = 'test';
  const app = await NestFactory.createApplicationContext(
    AppModule.register({
      configDir,
      dbPath: path.join(configDir, 'bench.db'),
      librariesRoot: path.join(configDir, 'libraries'),
      queueWorkersEnabled: false,
    }),
    { logger: ['error', 'warn'] },
  );

  try {
    app.get(JobQueueService).setWorkersEnabled(false);
    const libRepo = app.get(getRepositoryToken(Library));
    const folderRepo = app.get(getRepositoryToken(FolderPath));
    const scanner = app.get(ScannerService);

    const lib = await libRepo.save(libRepo.create({ name: 'Bench', type: LibraryType.Manga }));
    await folderRepo.save(folderRepo.create({ libraryId: lib.id, path: normalizePath(libRoot) }));

    const cold = await scanner.scanLibrary(lib.id, false);
    const incremental = await scanner.scanLibrary(lib.id, false);
    const scoped = await scanner.scanLibrary(lib.id, {
      force: true,
      scopedFolders: [path.join(libRoot, 'Bench Series 001')],
    });

    console.log(
      JSON.stringify(
        {
          fixture: {
            seriesCount,
            chaptersPerSeries,
            pagesPerChapter,
            totalFiles: seriesCount * chaptersPerSeries,
            totalPages: seriesCount * chaptersPerSeries * pagesPerChapter,
            genMs,
          },
          cold: {
            durationMs: cold.durationMs,
            walkMs: cold.walkMs,
            parseMs: cold.parseMs,
            dbMs: cold.dbMs,
            coverMs: cold.coverMs,
            peakRssMb: cold.peakRssMb,
          },
          incremental: {
            durationMs: incremental.durationMs,
            walkMs: incremental.walkMs,
            filesSkippedUnchanged: incremental.filesSkippedUnchanged,
            peakRssMb: incremental.peakRssMb,
          },
          scopedForceSingleSeries: {
            durationMs: scoped.durationMs,
            walkMs: scoped.walkMs,
            parseMs: scoped.parseMs,
            dbMs: scoped.dbMs,
            coverMs: scoped.coverMs,
            filesFound: scoped.filesFound,
            peakRssMb: scoped.peakRssMb,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
