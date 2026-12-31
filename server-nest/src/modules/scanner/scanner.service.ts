import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { MessageFactory, TaskSchedulerConstants } from '../../common/constants';
import {
  AgeRating,
  CoverImageSize,
  EncodeFormat,
  FileTypeGroup,
  ImageKind,
  ImageOrigin,
  LibraryType,
  MangaFormat,
  PersonRole,
  PublicationStatus,
  ScanOutcome,
  ServerSettingKey,
} from '../../common/enums';
import { naturalCompare, normalizePath, normalizeSeriesName } from '../../common/path-safety';
import {
  Chapter,
  ChapterPeople,
  Genre,
  ImageFile,
  Library,
  LibrarySeries,
  MangaFile,
  MediaError,
  Person,
  Series,
  SeriesMetadata,
  SeriesMetadataPeople,
  ServerSetting,
  Tag,
  Volume,
} from '../../infrastructure/database/entities';
import { ArchiveService, ComicInfo } from '../../infrastructure/media/archive.service';
import { ImageService } from '../../infrastructure/media/image.service';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { SignalRService } from '../../infrastructure/realtime/signalr.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { KavitaParser, ParsedInfo } from './parser';

export interface ScanLibraryResult {
  libraryId: number;
  outcome: ScanOutcome;
  filesFound: number;
  filesSkippedUnchanged: number;
  seriesAdded: number;
  seriesUpdated: number;
  seriesRemoved: number;
  unreadableFolders: string[];
  error?: string;
}

const JOB_SCAN_LIBRARY = 'scanner.scan-library';
const JOB_SCAN_ALL = 'scanner.scan-all';
const JOB_SCAN_SERIES = 'scanner.scan-series';
const JOB_REFRESH_COVERS = 'metadata.refresh-covers';

const SPLIT_LIST = (raw?: string): string[] =>
  raw
    ? raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

@Injectable()
export class ScannerService implements OnModuleInit {
  private readonly logger = new Logger(ScannerService.name);
  private scanChain: Promise<unknown> = Promise.resolve();

  constructor(
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(LibrarySeries) private readonly librarySeriesRepo: Repository<LibrarySeries>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(SeriesMetadata) private readonly seriesMetaRepo: Repository<SeriesMetadata>,
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(SeriesMetadataPeople) private readonly smpRepo: Repository<SeriesMetadataPeople>,
    @InjectRepository(ChapterPeople) private readonly cpRepo: Repository<ChapterPeople>,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(MediaError) private readonly mediaErrorRepo: Repository<MediaError>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    private readonly storage: StorageService,
    private readonly archive: ArchiveService,
    private readonly imageService: ImageService,
    private readonly jobQueue: JobQueueService,
    private readonly signalR: SignalRService,
  ) {}

  onModuleInit(): void {
    this.jobQueue.registerHandler<{ libraryId: number; force?: boolean }>(
      JOB_SCAN_LIBRARY,
      async (p) => {
        await this.scanLibrary(p.libraryId, Boolean(p.force));
      },
    );
    this.jobQueue.registerHandler<{ force?: boolean }>(JOB_SCAN_ALL, async (p) => {
      await this.scanAllLibraries(Boolean(p.force));
    });
    this.jobQueue.registerHandler<{ seriesId: number; force?: boolean }>(JOB_SCAN_SERIES, async (p) => {
      await this.scanSeries(p.seriesId, Boolean(p.force));
    });
    this.jobQueue.registerHandler<{ libraryId: number; force?: boolean }>(JOB_REFRESH_COVERS, async (p) => {
      await this.refreshCoversForLibrary(p.libraryId, Boolean(p.force));
    });
  }

  async enqueueLibraryScan(libraryId: number, force = false) {
    return this.jobQueue.enqueue(
      JOB_SCAN_LIBRARY,
      { libraryId, force },
      { queue: TaskSchedulerConstants.ScanQueue, dedupKey: `scan:library:${libraryId}` },
    );
  }

  async enqueueAllLibrariesScan(force = false) {
    return this.jobQueue.enqueue(
      JOB_SCAN_ALL,
      { force },
      { queue: TaskSchedulerConstants.ScanQueue, dedupKey: 'scan:all' },
    );
  }

  async enqueueSeriesScan(seriesId: number, force = false) {
    return this.jobQueue.enqueue(
      JOB_SCAN_SERIES,
      { seriesId, force },
      { queue: TaskSchedulerConstants.ScanQueue, dedupKey: `scan:series:${seriesId}` },
    );
  }

  async enqueueRefreshCovers(libraryId: number, force = false) {
    return this.jobQueue.enqueue(
      JOB_REFRESH_COVERS,
      { libraryId, force },
      { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: `covers:library:${libraryId}` },
    );
  }

  async scanAllLibraries(force = false): Promise<ScanLibraryResult[]> {
    const libs = await this.libraryRepo.find({ order: { id: 'ASC' } });
    const results: ScanLibraryResult[] = [];
    for (const lib of libs) {
      results.push(await this.scanLibrary(lib.id, force));
    }
    return results;
  }

  async scanSeries(seriesId: number, force = false): Promise<ScanLibraryResult | null> {
    const series = await this.seriesRepo.findOne({ where: { id: seriesId } });
    if (!series) return null;
    return this.scanLibrary(series.libraryId, force, series.folderPath ?? undefined);
  }

  async scanLibrary(libraryId: number, force = false, scopedFolder?: string): Promise<ScanLibraryResult> {
    // Serialize scans via single-authority lock matching Kavita's ScanQueue semantics
    const run = this.scanChain.then(() => this.scanLibraryInternal(libraryId, force, scopedFolder));
    this.scanChain = run.catch(() => undefined);
    return run;
  }

  private async scanLibraryInternal(libraryId: number, force = false, scopedFolder?: string): Promise<ScanLibraryResult> {
    const start = Date.now();
    const library = await this.libraryRepo.findOne({
      where: { id: libraryId },
      relations: { folders: true, libraryFileTypes: true, libraryExcludePatterns: true },
    });
    if (!library) {
      return {
        libraryId,
        outcome: ScanOutcome.Failed,
        filesFound: 0,
        filesSkippedUnchanged: 0,
        seriesAdded: 0,
        seriesUpdated: 0,
        seriesRemoved: 0,
        unreadableFolders: [],
        error: 'Library not found',
      };
    }

    const roots = (library.folders ?? []).map((f) => f.path).filter(Boolean);
    const unreadableFolders: string[] = [];

    // Safeguard 1: Abort without deleting catalog if ANY root folder is missing/inaccessible
    for (const root of roots) {
      const ok = await this.storage.isDirectoryAccessible(root);
      if (!ok) {
        const msg = `Root folder inaccessible: ${root}. Aborting scan to preserve catalog.`;
        this.logger.error(msg);
        library.scanInfo = { lastOutcome: ScanOutcome.RootMissing, lastError: msg, lastDurationMs: Date.now() - start };
        await this.libraryRepo.save(library);
        await this.signalR.sendMessage(
          MessageFactory.Error,
          {
            name: MessageFactory.Error,
            title: 'Root folder inaccessible',
            subTitle: msg,
            body: { libraryId: library.id, libraryName: library.name, folders: [root] },
          },
          true,
        );
        return {
          libraryId,
          outcome: ScanOutcome.RootMissing,
          filesFound: 0,
          filesSkippedUnchanged: 0,
          seriesAdded: 0,
          seriesUpdated: 0,
          seriesRemoved: 0,
          unreadableFolders: [root],
          error: msg,
        };
      }
    }

    const allowedGroups = new Set<FileTypeGroup>(
      (library.libraryFileTypes ?? []).map((g) => g.fileTypeGroup),
    );
    const excludePatterns = (library.libraryExcludePatterns ?? []).map((p) => p.pattern).filter(Boolean);

    const scanTargets = scopedFolder ? [scopedFolder] : roots;
    const diskFiles: Array<{ filePath: string; libraryRoot: string; size: number; mtimeIso: string }> = [];

    for (const target of scanTargets) {
      const ownerRoot = roots.find((r) => normalizePath(target).startsWith(normalizePath(r))) ?? target;
      await this.walkDirectory(target, ownerRoot, library, allowedGroups, excludePatterns, diskFiles, unreadableFolders);
    }

    const existingSeriesCount = await this.seriesRepo.count({ where: { libraryId: library.id } });

    // Safeguard 2: Do not wipe entire library if root suddenly appears completely empty
    if (!scopedFolder && diskFiles.length === 0 && existingSeriesCount > 0) {
      const msg = `Library "${library.name}" yielded 0 readable files while catalog holds ${existingSeriesCount} series. Aborting deletion.`;
      this.logger.warn(msg);
      library.scanInfo = {
        lastOutcome: ScanOutcome.RootEmpty,
        lastError: msg,
        lastFilesScanned: 0,
        lastDurationMs: Date.now() - start,
        unreadableFolders,
      };
      await this.libraryRepo.save(library);
      return {
        libraryId,
        outcome: ScanOutcome.RootEmpty,
        filesFound: 0,
        filesSkippedUnchanged: 0,
        seriesAdded: 0,
        seriesUpdated: 0,
        seriesRemoved: 0,
        unreadableFolders,
        error: msg,
      };
    }

    // Load existing files in library for incremental comparison (path -> MangaFile)
    const existingFiles = await this.fileRepo
      .createQueryBuilder('mf')
      .innerJoinAndSelect('mf.chapter', 'ch')
      .innerJoinAndSelect('ch.volume', 'v')
      .innerJoinAndSelect('v.series', 's')
      .where('s.libraryId = :libraryId', { libraryId: library.id })
      .getMany();
    const existingByPath = new Map<string, MangaFile>();
    for (const ef of existingFiles) {
      existingByPath.set(normalizePath(ef.filePath), ef);
    }

    const encodeFormat = await this.getEncodeFormat();
    const coverSize = await this.getCoverImageSize();

    let filesSkippedUnchanged = 0;
    const seenPaths = new Set<string>();
    const seriesGroups = new Map<string, Array<{
      disk: { filePath: string; libraryRoot: string; size: number; mtimeIso: string };
      parsed: ParsedInfo;
      pageCount: number;
      wordCount: number;
      epubMeta?: Awaited<ReturnType<ArchiveService['parseEpubMetadata']>>;
      pdfMeta?: Awaited<ReturnType<ArchiveService['parsePdfMetadata']>>;
    }>>();

    for (const disk of diskFiles) {
      const normPath = normalizePath(disk.filePath);
      seenPaths.add(normPath);

      const prev = existingByPath.get(normPath);
      if (
        !force &&
        prev &&
        prev.bytes === disk.size &&
        prev.fileLastWriteTimeUtc === disk.mtimeIso &&
        prev.pages > 0
      ) {
        filesSkippedUnchanged++;
        continue;
      }

      const format = this.archive.detectFormat(disk.filePath);
      let comicInfo: ComicInfo | null = null;
      let epubMeta: Awaited<ReturnType<ArchiveService['parseEpubMetadata']>> | undefined;
      let pdfMeta: Awaited<ReturnType<ArchiveService['parsePdfMetadata']>> | undefined;
      let pageCount = 0;
      let wordCount = 0;

      try {
        if (format === MangaFormat.Archive) {
          pageCount = await this.archive.getNumberOfPages(disk.filePath);
          if (library.enableMetadata) {
            comicInfo = await this.archive.getComicInfo(disk.filePath);
          }
        } else if (format === MangaFormat.Image) {
          pageCount = 1;
        } else if (format === MangaFormat.Epub) {
          epubMeta = await this.archive.parseEpubMetadata(disk.filePath);
          pageCount = Math.max(1, epubMeta.pageCount);
          wordCount = epubMeta.wordCount;
        } else if (format === MangaFormat.Pdf) {
          pdfMeta = await this.archive.parsePdfMetadata(disk.filePath);
          pageCount = pdfMeta.pageCount;
        }
      } catch (err) {
        await this.recordMediaError(library.id, disk.filePath, (err as Error).message);
        continue;
      }

      const parsed = KavitaParser.parseFile(
        disk.filePath,
        disk.libraryRoot,
        library.type,
        library.enableMetadata,
        comicInfo,
      );
      if (!parsed) continue;

      if (epubMeta?.series) parsed.series = epubMeta.series;
      else if (epubMeta?.title && !parsed.series) parsed.series = epubMeta.title;
      if (pdfMeta?.title && library.enableMetadata && format === MangaFormat.Pdf) {
        parsed.title = pdfMeta.title;
      }
      if (epubMeta?.volumeIndex) {
        const vr = KavitaParser.parseRange(epubMeta.volumeIndex);
        parsed.volumes = vr.normalized;
        parsed.volumeMinNumber = vr.min;
        parsed.volumeMaxNumber = vr.max;
      }

      const groupKey = `${normalizeSeriesName(parsed.series)}::${parsed.format}`;
      const list = seriesGroups.get(groupKey) ?? [];
      list.push({ disk, parsed, pageCount, wordCount, epubMeta, pdfMeta });
      seriesGroups.set(groupKey, list);
    }

    let seriesAdded = 0;
    let seriesUpdated = 0;
    let seriesRemoved = 0;
    const nowIso = new Date().toISOString();

    for (const items of seriesGroups.values()) {
      const sample = items[0];
      const normName = normalizeSeriesName(sample.parsed.series);
      const normLocalized = normalizeSeriesName(sample.parsed.localizedSeries);
      let series = await this.seriesRepo.findOne({
        where: [
          { libraryId: library.id, format: sample.parsed.format, normalizedName: normName },
          { libraryId: library.id, format: sample.parsed.format, normalizedOriginalName: normName },
          ...(normLocalized
            ? [{ libraryId: library.id, format: sample.parsed.format, normalizedLocalizedName: normLocalized }]
            : []),
        ],
        relations: { metadata: { genres: true, tags: true } },
      });

      const isNew = !series;
      const folderPath = normalizePath(path.dirname(sample.disk.filePath));
      if (!series) {
        const sortName = library.removePrefixForSortName
          ? sample.parsed.seriesSort.replace(/^(?:the|a|an)\s+/i, '').trim()
          : sample.parsed.seriesSort;
        series = await this.seriesRepo.save(
          this.seriesRepo.create({
            libraryId: library.id,
            name: sample.parsed.series,
            normalizedName: normName,
            localizedName: sample.parsed.localizedSeries,
            normalizedLocalizedName: normLocalized,
            sortName: sortName || sample.parsed.series,
            originalName: sample.parsed.series,
            normalizedOriginalName: normName,
            format: sample.parsed.format,
            folderPath,
            lowestFolderPath: folderPath,
            created: nowIso,
            createdUtc: nowIso,
            lastModified: nowIso,
            lastModifiedUtc: nowIso,
            lastFolderScanned: nowIso,
            lastFolderScannedUtc: nowIso,
            lastChapterAdded: nowIso,
            lastChapterAddedUtc: nowIso,
          }),
        );
        const meta = await this.seriesMetaRepo.save(
          this.seriesMetaRepo.create({
            seriesId: series.id,
            language: library.defaultLanguage || '',
            publicationStatus: PublicationStatus.OnGoing,
            ageRating: AgeRating.Unknown,
          }),
        );
        series.metadata = meta;
        seriesAdded++;
      } else {
        seriesUpdated++;
        if (!series.localizedNameLocked && sample.parsed.localizedSeries) {
          series.localizedName = sample.parsed.localizedSeries;
          series.normalizedLocalizedName = normLocalized;
        }
        series.lastFolderScanned = nowIso;
        series.lastFolderScannedUtc = nowIso;
        series.lastModified = nowIso;
        series.lastModifiedUtc = nowIso;
        await this.seriesRepo.save(series);
      }

      // Ensure physical home library link exists in LibrarySeries (idempotent)
      await this.librarySeriesRepo
        .createQueryBuilder()
        .insert()
        .into(LibrarySeries)
        .values({ libraryId: library.id, seriesId: series.id, addedByUserId: null, addedUtc: nowIso })
        .orIgnore()
        .execute();

      // Group items by volume then chapter
      for (const item of items) {
        const normVol = item.parsed.volumes;
        let volume = await this.volumeRepo.findOne({
          where: { seriesId: series.id, name: normVol },
        });
        if (!volume) {
          volume = await this.volumeRepo.save(
            this.volumeRepo.create({
              seriesId: series.id,
              name: normVol,
              lookupName: normVol,
              minNumber: item.parsed.volumeMinNumber,
              maxNumber: item.parsed.volumeMaxNumber,
              created: nowIso,
              createdUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            }),
          );
        }

        const chRange = item.parsed.isSpecial ? item.parsed.title : item.parsed.chapters;
        let chapter = await this.chapterRepo.findOne({
          where: { volumeId: volume.id, range: chRange },
        });
        if (!chapter) {
          chapter = await this.chapterRepo.save(
            this.chapterRepo.create({
              volumeId: volume.id,
              range: chRange,
              minNumber: item.parsed.minNumber,
              maxNumber: item.parsed.maxNumber,
              sortOrder: item.parsed.minNumber,
              isSpecial: item.parsed.isSpecial,
              title: item.parsed.isSpecial ? item.parsed.title : chRange,
              titleName: item.parsed.comicInfo?.title ?? item.epubMeta?.title ?? item.pdfMeta?.title ?? '',
              summary: item.parsed.comicInfo?.summary ?? item.epubMeta?.summary ?? item.pdfMeta?.subject ?? null,
              language: item.parsed.comicInfo?.languageISO ?? item.epubMeta?.language ?? library.defaultLanguage ?? null,
              ageRating: KavitaParser.isImage(item.disk.filePath)
                ? AgeRating.Unknown
                : ArchiveService.parseAgeRating(item.parsed.comicInfo?.ageRating),
              seriesGroup: item.parsed.comicInfo?.seriesGroup ?? '',
              storyArc: item.parsed.comicInfo?.storyArc ?? '',
              storyArcNumber: item.parsed.comicInfo?.storyArcNumber ?? '',
              alternateSeries: item.parsed.comicInfo?.alternateSeries ?? '',
              alternateNumber: item.parsed.comicInfo?.alternateNumber ?? '',
              alternateCount: item.parsed.comicInfo?.alternateCount ?? 0,
              totalCount: item.parsed.comicInfo?.count ?? 0,
              isbn: item.epubMeta?.isbn ?? item.parsed.comicInfo?.gtin ?? '',
              webLinks: item.parsed.comicInfo?.web ?? '',
              releaseDate: this.extractReleaseDate(item.parsed.comicInfo ?? undefined, item.epubMeta?.releaseDate),
              created: nowIso,
              createdUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            }),
          );
          series.lastChapterAdded = nowIso;
          series.lastChapterAddedUtc = nowIso;
          await this.seriesRepo.save(series);
        } else {
          // Update unlocked chapter metadata fields
          if (item.parsed.comicInfo) {
            const ci = item.parsed.comicInfo;
            if (!chapter.titleNameLocked && ci.title) chapter.titleName = ci.title;
            if (!chapter.summaryLocked && ci.summary) chapter.summary = ci.summary;
            if (!chapter.languageLocked && ci.languageISO) chapter.language = ci.languageISO;
            if (!chapter.ageRatingLocked && ci.ageRating) {
              chapter.ageRating = ArchiveService.parseAgeRating(ci.ageRating);
            }
            if (!chapter.releaseDateLocked) {
              const rd = this.extractReleaseDate(ci, undefined);
              if (!rd.startsWith('0001-')) chapter.releaseDate = rd;
            }
            if (ci.count) chapter.totalCount = ci.count;
            if (ci.seriesGroup) chapter.seriesGroup = ci.seriesGroup;
            if (ci.web) chapter.webLinks = ci.web;
          }
          chapter.lastModified = nowIso;
          chapter.lastModifiedUtc = nowIso;
          await this.chapterRepo.save(chapter);
        }

        // Upsert MangaFile cleanly (avoid stale relation object overwriting chapterId)
        const normFilePath = normalizePath(item.disk.filePath);
        const existingMf = existingByPath.get(normFilePath) ?? (await this.fileRepo.findOne({ where: { filePath: normFilePath } }));
        if (!existingMf) {
          const created = this.fileRepo.create({
            chapterId: chapter.id,
            fileName: path.basename(item.disk.filePath, path.extname(item.disk.filePath)),
            filePath: normFilePath,
            extension: path.extname(item.disk.filePath).toLowerCase(),
            format: item.parsed.format,
            pages: item.pageCount,
            bytes: item.disk.size,
            fileLastWriteTimeUtc: item.disk.mtimeIso,
            lastFileAnalysis: nowIso,
            lastFileAnalysisUtc: nowIso,
            created: nowIso,
            createdUtc: nowIso,
            lastModified: nowIso,
            lastModifiedUtc: nowIso,
          });
          await this.fileRepo.save(created);
        } else {
          await this.fileRepo.update(
            { id: existingMf.id },
            {
              chapterId: chapter.id,
              pages: item.pageCount,
              bytes: item.disk.size,
              fileLastWriteTimeUtc: item.disk.mtimeIso,
              lastFileAnalysis: nowIso,
              lastFileAnalysisUtc: nowIso,
              lastModified: nowIso,
              lastModifiedUtc: nowIso,
            },
          );
        }

        // Apply people/genres/tags from ComicInfo / EPUB if not locked
        await this.applyItemMetadata(series, chapter, item.parsed.comicInfo ?? undefined, item.epubMeta);
      }

      // Recalculate totals & generate cover thumbnails
      await this.recalculateSeriesTotalsAndCovers(series.id, encodeFormat, coverSize);

      await this.signalR.sendMessage(
        isNew ? MessageFactory.SeriesAdded : MessageFactory.ScanSeries,
        {
          name: isNew ? MessageFactory.SeriesAdded : MessageFactory.ScanSeries,
          body: { libraryId: library.id, seriesId: series.id, seriesName: series.name },
        },
        false,
      );
    }

    // Remove deleted files/empty chapters/volumes/series ONLY for full library scan
    // and ONLY if their folder wasn't unreadable
    if (!scopedFolder) {
      const removedFiles = existingFiles.filter((ef) => {
        const norm = normalizePath(ef.filePath);
        if (seenPaths.has(norm)) return false;
        const inUnreadable = unreadableFolders.some((uf) => norm.startsWith(normalizePath(uf) + '/'));
        return !inUnreadable;
      });
      if (removedFiles.length > 0) {
        await this.fileRepo.delete({ id: In(removedFiles.map((r) => r.id)) });
        seriesRemoved = await this.cleanupEmptyContainers(library.id);
      }
    }

    const finalOutcome =
      !scopedFolder && diskFiles.length === 0 && existingSeriesCount === 0
        ? ScanOutcome.CompletedEmpty
        : ScanOutcome.Completed;
    library.lastScanned = nowIso;
    library.scanInfo = {
      lastOutcome: finalOutcome,
      lastFilesScanned: diskFiles.length,
      lastDurationMs: Date.now() - start,
      unreadableFolders,
      lastError: null,
    };
    await this.libraryRepo.save(library);

    return {
      libraryId: library.id,
      outcome: finalOutcome,
      filesFound: diskFiles.length,
      filesSkippedUnchanged,
      seriesAdded,
      seriesUpdated,
      seriesRemoved,
      unreadableFolders,
    };
  }

  private async cleanupEmptyContainers(libraryId: number): Promise<number> {
    let removedSeries = 0;
    const allSeries = await this.seriesRepo.find({
      where: { libraryId },
      relations: { volumes: { chapters: { files: true } } },
    });
    for (const s of allSeries) {
      let remainingFiles = 0;
      for (const v of s.volumes ?? []) {
        let volFiles = 0;
        for (const c of v.chapters ?? []) {
          const cf = (c.files ?? []).length;
          if (cf === 0) {
            await this.chapterRepo.delete({ id: c.id });
          } else {
            volFiles += cf;
          }
        }
        if (volFiles === 0) {
          await this.volumeRepo.delete({ id: v.id });
        } else {
          remainingFiles += volFiles;
        }
      }
      if (remainingFiles === 0) {
        await this.seriesRepo.delete({ id: s.id });
        removedSeries++;
        await this.signalR.sendMessage(
          MessageFactory.SeriesRemoved,
          { name: MessageFactory.SeriesRemoved, body: { libraryId, seriesId: s.id } },
          false,
        );
      }
    }
    return removedSeries;
  }

  private async applyItemMetadata(
    series: Series,
    chapter: Chapter,
    ci?: ComicInfo,
    epub?: Awaited<ReturnType<ArchiveService['parseEpubMetadata']>>,
  ): Promise<void> {
    const meta = await this.seriesMetaRepo.findOne({
      where: { seriesId: series.id },
      relations: { genres: true, tags: true },
    });
    if (!meta) return;

    let metaChanged = false;
    if (ci) {
      if (!meta.summaryLocked && ci.summary && !meta.summary) {
        meta.summary = ci.summary;
        metaChanged = true;
      }
      if (!meta.languageLocked && ci.languageISO && !meta.language) {
        meta.language = ci.languageISO;
        metaChanged = true;
      }
      if (!meta.releaseYearLocked && ci.year && ci.year > 1900 && meta.releaseYear === 0) {
        meta.releaseYear = ci.year;
        metaChanged = true;
      }
      if (!meta.ageRatingLocked && ci.ageRating) {
        const parsed = ArchiveService.parseAgeRating(ci.ageRating);
        if (parsed > meta.ageRating) {
          meta.ageRating = parsed;
          metaChanged = true;
        }
      }
      if (!meta.genresLocked && ci.genre) {
        const genres = await this.upsertGenres(SPLIT_LIST(ci.genre));
        const existingIds = new Set((meta.genres ?? []).map((g) => g.id));
        const merged = [...(meta.genres ?? [])];
        for (const g of genres) if (!existingIds.has(g.id)) merged.push(g);
        meta.genres = merged;
        metaChanged = true;
      }
      if (!meta.tagsLocked && ci.tags) {
        const tags = await this.upsertTags(SPLIT_LIST(ci.tags));
        const existingIds = new Set((meta.tags ?? []).map((t) => t.id));
        const merged = [...(meta.tags ?? [])];
        for (const t of tags) if (!existingIds.has(t.id)) merged.push(t);
        meta.tags = merged;
        metaChanged = true;
      }

      // People mapping by role
      const rolePairs: Array<[PersonRole, string | undefined]> = [
        [PersonRole.Writer, ci.writer],
        [PersonRole.Penciller, ci.penciller],
        [PersonRole.Inker, ci.inker],
        [PersonRole.Colorist, ci.colorist],
        [PersonRole.Letterer, ci.letterer],
        [PersonRole.CoverArtist, ci.coverArtist],
        [PersonRole.Editor, ci.editor],
        [PersonRole.Translator, ci.translator],
        [PersonRole.Publisher, ci.publisher],
        [PersonRole.Imprint, ci.imprint],
        [PersonRole.Character, ci.characters],
        [PersonRole.Team, ci.teams],
        [PersonRole.Location, ci.locations],
      ];
      for (const [role, raw] of rolePairs) {
        const names = SPLIT_LIST(raw);
        for (let i = 0; i < names.length; i++) {
          const p = await this.upsertPerson(names[i]);
          await this.smpRepo
            .createQueryBuilder()
            .insert()
            .into(SeriesMetadataPeople)
            .values({ seriesMetadataId: meta.id, personId: p.id, role, orderWeight: i })
            .orIgnore()
            .execute();
          await this.cpRepo
            .createQueryBuilder()
            .insert()
            .into(ChapterPeople)
            .values({ chapterId: chapter.id, personId: p.id, role, orderWeight: i })
            .orIgnore()
            .execute();
        }
      }
    }

    if (epub) {
      if (!meta.summaryLocked && epub.summary && !meta.summary) {
        meta.summary = epub.summary;
        metaChanged = true;
      }
      if (!meta.languageLocked && epub.language && !meta.language) {
        meta.language = epub.language;
        metaChanged = true;
      }
      if (!meta.genresLocked && epub.genres.length > 0) {
        const genres = await this.upsertGenres(epub.genres);
        const existingIds = new Set((meta.genres ?? []).map((g) => g.id));
        const merged = [...(meta.genres ?? [])];
        for (const g of genres) if (!existingIds.has(g.id)) merged.push(g);
        meta.genres = merged;
        metaChanged = true;
      }
      for (let i = 0; i < epub.authors.length; i++) {
        const p = await this.upsertPerson(epub.authors[i]);
        await this.smpRepo
          .createQueryBuilder()
          .insert()
          .into(SeriesMetadataPeople)
          .values({ seriesMetadataId: meta.id, personId: p.id, role: PersonRole.Writer, orderWeight: i })
          .orIgnore()
          .execute();
      }
      if (epub.publisher) {
        const pub = await this.upsertPerson(epub.publisher);
        await this.smpRepo
          .createQueryBuilder()
          .insert()
          .into(SeriesMetadataPeople)
          .values({ seriesMetadataId: meta.id, personId: pub.id, role: PersonRole.Publisher, orderWeight: 0 })
          .orIgnore()
          .execute();
      }
    }

    if (metaChanged) {
      await this.seriesMetaRepo.save(meta);
    }
  }

  private async upsertGenres(titles: string[]): Promise<Genre[]> {
    const out: Genre[] = [];
    for (const raw of titles) {
      const title = raw.trim();
      if (!title) continue;
      const norm = normalizeSeriesName(title);
      let existing = await this.genreRepo.findOne({ where: { normalizedTitle: norm } });
      if (!existing) {
        existing = await this.genreRepo.save(this.genreRepo.create({ title, normalizedTitle: norm }));
      }
      out.push(existing);
    }
    return out;
  }

  private async upsertTags(titles: string[]): Promise<Tag[]> {
    const out: Tag[] = [];
    for (const raw of titles) {
      const title = raw.trim();
      if (!title) continue;
      const norm = normalizeSeriesName(title);
      let existing = await this.tagRepo.findOne({ where: { normalizedTitle: norm } });
      if (!existing) {
        existing = await this.tagRepo.save(this.tagRepo.create({ title, normalizedTitle: norm }));
      }
      out.push(existing);
    }
    return out;
  }

  private async upsertPerson(name: string): Promise<Person> {
    const clean = name.trim();
    const norm = normalizeSeriesName(clean);
    let existing = await this.personRepo.findOne({ where: { normalizedName: norm } });
    if (!existing) {
      existing = await this.personRepo.save(this.personRepo.create({ name: clean, normalizedName: norm }));
    }
    return existing;
  }

  async recalculateSeriesTotalsAndCovers(
    seriesId: number,
    encodeFormat: EncodeFormat = EncodeFormat.PNG,
    coverSize: CoverImageSize = CoverImageSize.Default,
    forceCover = false,
  ): Promise<void> {
    const series = await this.seriesRepo.findOne({
      where: { id: seriesId },
      relations: { volumes: { chapters: { files: true } } },
    });
    if (!series) return;

    let seriesPages = 0;
    let seriesWords = 0;
    let firstChapterCoverId: number | null = null;

    const volumes = [...(series.volumes ?? [])].sort((a, b) => a.minNumber - b.minNumber);
    for (const vol of volumes) {
      let volPages = 0;
      let volWords = 0;
      let firstVolCoverId: number | null = null;

      const chapters = [...(vol.chapters ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.minNumber - b.minNumber);
      for (const ch of chapters) {
        const files = [...(ch.files ?? [])].sort((a, b) => naturalCompare(a.filePath, b.filePath));
        ch.pages = files.reduce((sum, f) => sum + (f.pages || 0), 0);
        volPages += ch.pages;
        volWords += ch.wordCount || 0;

        if ((!ch.coverImageLocked && (!ch.coverImageFileId || forceCover)) && files.length > 0) {
          const coverId = await this.generateCoverFromFile(
            files[0].filePath,
            `v${vol.id}_c${ch.id}`,
            ImageKind.Chapter,
            String(ch.id),
            encodeFormat,
            coverSize,
          );
          if (coverId) {
            ch.coverImageFileId = coverId;
            ch.coverFileWriteTimeUtc = files[0].fileLastWriteTimeUtc;
          }
        }
        await this.chapterRepo.save(ch);
        if (!firstVolCoverId && ch.coverImageFileId) firstVolCoverId = ch.coverImageFileId;
      }

      vol.pages = volPages;
      vol.wordCount = volWords;
      if (!vol.coverImageLocked && (!vol.coverImageFileId || forceCover) && firstVolCoverId) {
        vol.coverImageFileId = firstVolCoverId;
      }
      await this.volumeRepo.save(vol);
      seriesPages += volPages;
      seriesWords += volWords;
      if (!firstChapterCoverId && vol.coverImageFileId) firstChapterCoverId = vol.coverImageFileId;
    }

    series.pages = seriesPages;
    series.wordCount = seriesWords;
    if (!series.coverImageLocked && (!series.coverImageFileId || forceCover) && firstChapterCoverId) {
      series.coverImageFileId = firstChapterCoverId;
    }
    await this.seriesRepo.save(series);
  }

  async refreshCoversForLibrary(libraryId: number, force = false): Promise<void> {
    const encodeFormat = await this.getEncodeFormat();
    const coverSize = await this.getCoverImageSize();
    const allSeries = await this.seriesRepo.find({ where: { libraryId } });
    for (const s of allSeries) {
      await this.recalculateSeriesTotalsAndCovers(s.id, encodeFormat, coverSize, force);
    }
  }

  private async generateCoverFromFile(
    filePath: string,
    fileBase: string,
    kind: ImageKind,
    key: string,
    encodeFormat: EncodeFormat,
    coverSize: CoverImageSize,
  ): Promise<number | null> {
    try {
      const raw = await this.archive.extractCoverBuffer(filePath);
      if (!raw) return null;
      const { fileName, primaryColor, secondaryColor } = await this.imageService.writeCoverThumbnail(
        raw,
        fileBase,
        encodeFormat,
        coverSize,
      );
      let img = await this.imageFileRepo.findOne({ where: { fileName, kind } });
      if (!img) {
        img = this.imageFileRepo.create({
          fileName,
          kind,
          key,
          origin: ImageOrigin.Scan,
          primaryColor,
          secondaryColor,
        });
      } else {
        img.primaryColor = primaryColor;
        img.secondaryColor = secondaryColor;
        img.lastModifiedUtc = new Date().toISOString();
      }
      const saved = await this.imageFileRepo.save(img);
      return saved.id;
    } catch (err) {
      this.logger.warn(`Cover generation skipped for ${path.basename(filePath)}: ${(err as Error).message}`);
      return null;
    }
  }

  private async walkDirectory(
    dirPath: string,
    libraryRoot: string,
    library: Library,
    allowedGroups: Set<FileTypeGroup>,
    excludePatterns: string[],
    out: Array<{ filePath: string; libraryRoot: string; size: number; mtimeIso: string }>,
    unreadableFolders: string[],
  ): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      this.logger.warn(`Unreadable folder skipped (preserved in catalog): ${dirPath} (${(err as Error).message})`);
      unreadableFolders.push(normalizePath(dirPath));
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('._') || entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const full = path.join(dirPath, entry.name);
      const norm = normalizePath(full);
      if (excludePatterns.some((pat) => this.matchesExclude(norm, pat))) continue;

      if (entry.isDirectory()) {
        await this.walkDirectory(full, libraryRoot, library, allowedGroups, excludePatterns, out, unreadableFolders);
      } else if (entry.isFile()) {
        const fmt = this.archive.detectFormat(full);
        if (fmt === MangaFormat.Unknown) continue;
        if (library.type === LibraryType.Image && fmt !== MangaFormat.Image) continue;
        if (library.type !== LibraryType.Image && fmt === MangaFormat.Image && KavitaParser.isCoverImage(entry.name)) {
          continue;
        }
        if (allowedGroups.size > 0 && !this.isFormatAllowedByGroups(fmt, allowedGroups)) continue;
        try {
          const stat = await fsp.stat(full);
          out.push({
            filePath: norm,
            libraryRoot: normalizePath(libraryRoot),
            size: stat.size,
            mtimeIso: stat.mtime.toISOString(),
          });
        } catch {
          // ignore transient vanished file
        }
      }
    }
  }

  private matchesExclude(filePath: string, pattern: string): boolean {
    const clean = pattern.replace(/^\*+/, '').replace(/\*+$/, '').toLowerCase();
    return Boolean(clean && filePath.toLowerCase().includes(clean));
  }

  private isFormatAllowedByGroups(fmt: MangaFormat, groups: Set<FileTypeGroup>): boolean {
    if (fmt === MangaFormat.Archive) return groups.has(FileTypeGroup.Archive);
    if (fmt === MangaFormat.Epub) return groups.has(FileTypeGroup.Epub);
    if (fmt === MangaFormat.Pdf) return groups.has(FileTypeGroup.Pdf);
    if (fmt === MangaFormat.Image) return groups.has(FileTypeGroup.Images);
    return false;
  }

  private extractReleaseDate(ci?: ComicInfo, fallback?: string): string {
    if (ci?.year && ci.year > 1900 && ci.year < 2200) {
      const m = String(Math.max(1, Math.min(12, ci.month ?? 1))).padStart(2, '0');
      const d = String(Math.max(1, Math.min(28, ci.day ?? 1))).padStart(2, '0');
      return `${ci.year}-${m}-${d}T00:00:00.000Z`;
    }
    if (fallback && !Number.isNaN(Date.parse(fallback))) {
      return new Date(fallback).toISOString();
    }
    return '0001-01-01T00:00:00.000Z';
  }

  private async recordMediaError(libraryId: number, filePath: string, comment: string): Promise<void> {
    await this.mediaErrorRepo.save(
      this.mediaErrorRepo.create({
        extension: path.extname(filePath).toLowerCase(),
        filePath: normalizePath(filePath),
        comment,
        details: comment,
        libraryId,
      }),
    );
  }

  private async getEncodeFormat(): Promise<EncodeFormat> {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EncodeMediaAs } });
    const v = s?.value?.toUpperCase();
    if (v === 'WEBP') return EncodeFormat.WEBP;
    if (v === 'AVIF') return EncodeFormat.AVIF;
    if (v === 'JPEG' || v === 'JPG') return EncodeFormat.JPEG;
    return EncodeFormat.PNG;
  }

  private async getCoverImageSize(): Promise<CoverImageSize> {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.CoverImageSize } });
    const v = s?.value?.toLowerCase();
    if (v === 'medium') return CoverImageSize.Medium;
    if (v === 'large') return CoverImageSize.Large;
    if (v === 'xlarge') return CoverImageSize.XLarge;
    return CoverImageSize.Default;
  }
}
