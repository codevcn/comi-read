import { BadRequestException, HttpException, Inject, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { DataSource, EntityManager, In } from 'typeorm';
import { MessageFactory, TaskSchedulerConstants } from '../../common/constants';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { Chapter, FolderPath, JobQueueItem, LibrarySeries, MangaFile, Series, Volume } from '../../infrastructure/database/entities';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { SignalRMessageDto, SignalRService } from '../../infrastructure/realtime/signalr.service';
import { computeSeriesFolderLayout, ScannerService } from '../scanner/scanner.service';
import { CatalogDeletionFiles, DeletionSource } from './catalog-deletion-files';

const SQLITE_ID_BATCH = 400;
const DELETE_JOB = 'catalog.delete-media';
type ChapterTarget = Pick<Chapter, 'id' | 'volumeId' | 'coverImageFileId'>;
type DeletionRequest =
  | { seriesIds: number[]; allowMissing: boolean }
  | { chapterIds: number[]; volumeIds: number[]; expectedSeriesId?: number; allowMissing: boolean };
type DeletionStage = (sources: DeletionSource[]) => Promise<void>;
interface DeletionResult {
  events: SignalRMessageDto[];
  refreshCovers: number[];
}

function* batches(ids: number[]): Generator<number[]> {
  for (let offset = 0; offset < ids.length; offset += SQLITE_ID_BATCH) {
    yield ids.slice(offset, offset + SQLITE_ID_BATCH);
  }
}

function validateIds(values: unknown, label: string): number[] {
  if (!Array.isArray(values) || values.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new BadRequestException(label + ' must be an array of positive integer IDs');
  }
  return [...new Set(values)];
}

@Injectable()
export class CatalogDeletionService implements OnModuleInit {
  private readonly logger = new Logger(CatalogDeletionService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly scanner: ScannerService,
    private readonly signalR: SignalRService,
    private readonly queue: JobQueueService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.queue.registerHandler<DeletionRequest>(DELETE_JOB, async (request, job) => {
      const files = new CatalogDeletionFiles(this.config.configDir, job.id);
      const clearJournal = async () => files.clear().catch(err => {
        this.logger.warn(`Could not clear deletion journal #${job.id}: ${err.message}`);
      });
      if (job.resultJson) {
        // The catalog and receipt committed together before a previous worker exited.
        await clearJournal();
        return { result: JSON.parse(job.resultJson) };
      }
      return this.scanner.serializeCatalogWrite(async () => {
        try {
          await files.restore();
          const result = await this.dataSource.transaction(async manager => {
            const stage: DeletionStage = async sources => files.stage(await files.plan(manager, sources));
            const outcome = 'seriesIds' in request
              ? await this.deleteSeriesRows(manager, request.seriesIds, request.allowMissing, stage)
              : await this.deletePartRows(manager, request, stage);
            const receipt = await manager.getRepository(JobQueueItem).update(
              { id: job.id, workerId: job.workerId!, status: 'running' },
              { resultJson: JSON.stringify(outcome) },
            );
            if (receipt.affected !== 1) throw new Error('Catalog deletion lost its job lease');
            return outcome;
          });
          await clearJournal();
          return { result: { ...result } };
        } catch (err) {
          try {
            await files.restore();
          } catch (restoreError) {
            this.logger.error(`Could not restore deletion #${job.id}: ${(restoreError as Error).message}`);
            return {
              status: 'failed', error: `Could not restore source files. See deletion journal #${job.id}.`, result: { httpStatus: 500 },
            };
          }
          if (err instanceof HttpException) {
            return { status: 'failed', error: err.message, result: { httpStatus: err.getStatus() } };
          }
          throw err;
        }
      });
    });
  }

  async deleteSeries(rawIds: unknown, allowMissing = false): Promise<boolean> {
    const ids = validateIds(rawIds, 'seriesIds');
    if (!ids.length) throw new BadRequestException('seriesIds is required');
    return this.run({ seriesIds: ids, allowMissing });
  }

  private async deleteSeriesRows(manager: EntityManager, ids: number[], allowMissing: boolean, stage: DeletionStage): Promise<DeletionResult> {
    const series = manager.getRepository(Series);
    const links = manager.getRepository(LibrarySeries);
    const affected: Array<{ id: number; libraryIds: number[] }> = [];
    for (const group of batches(ids)) {
      const rows = await series.find({ where: { id: In(group) }, select: { id: true, libraryId: true } });
      if (!allowMissing && rows.length !== group.length) throw new NotFoundException('Series not found');
      const memberships = await links.find({ where: { seriesId: In(group) }, select: { seriesId: true, libraryId: true } });
      const libraryIdsBySeries = new Map(rows.map(row => [row.id, new Set([row.libraryId])]));
      for (const link of memberships) libraryIdsBySeries.get(link.seriesId)?.add(link.libraryId);
      for (const [id, libraryIds] of libraryIdsBySeries) affected.push({ id, libraryIds: [...libraryIds] });
    }
    const seriesIds = affected.map(row => row.id);
    await stage(await this.sourceFiles(manager, 'volume.seriesId', seriesIds));
    for (const group of batches(seriesIds)) await series.delete({ id: In(group) });

    return {
      events: affected.flatMap(row => row.libraryIds.map(libraryId => ({
        name: MessageFactory.SeriesRemoved, body: { seriesId: row.id, libraryId, catalogDeleted: true },
      }))),
      refreshCovers: [],
    };
  }

  async deleteParts(
    rawChapterIds: unknown,
    rawVolumeIds: unknown,
    expectedSeriesId?: number,
    allowMissing = false,
  ): Promise<boolean> {
    const chapterIds = validateIds(rawChapterIds, 'chapterIds');
    const volumeIds = validateIds(rawVolumeIds, 'volumeIds');
    if (!chapterIds.length && !volumeIds.length) throw new BadRequestException('chapterIds or volumeIds is required');
    if (expectedSeriesId !== undefined) validateIds([expectedSeriesId], 'seriesId');
    return this.run({ chapterIds, volumeIds, expectedSeriesId, allowMissing });
  }

  private async deletePartRows(
    manager: EntityManager,
    { chapterIds, volumeIds, expectedSeriesId, allowMissing }: Extract<DeletionRequest, { chapterIds: number[] }>,
    stage: DeletionStage,
  ): Promise<DeletionResult> {
    const chapters = manager.getRepository(Chapter);
    const volumes = manager.getRepository(Volume);
    const selected: ChapterTarget[] = [];
    for (const group of batches(chapterIds)) {
      selected.push(...await chapters.find({
        where: { id: In(group) },
        select: { id: true, volumeId: true, coverImageFileId: true },
      }));
    }
    const targetedVolumes = [...new Set([...volumeIds, ...selected.map(chapter => chapter.volumeId)])];
    const parents: Volume[] = [];
    for (const group of batches(targetedVolumes)) {
      parents.push(...await volumes.find({
        where: { id: In(group) },
        select: { id: true, seriesId: true, coverImageFileId: true, coverImageLocked: true },
      }));
    }
    if (!allowMissing && (selected.length !== chapterIds.length || parents.length !== targetedVolumes.length)) {
      throw new NotFoundException('Chapter or volume not found');
    }
    if (expectedSeriesId !== undefined && parents.some(volume => volume.seriesId !== expectedSeriesId)) {
      throw new BadRequestException('Every selected chapter and volume must belong to the requested series');
    }

    const explicit = new Set(volumeIds);
    const removedVolumes = new Set(parents.filter(volume => explicit.has(volume.id)).map(volume => volume.id));
    const removedChapters = new Map(selected.map(chapter => [chapter.id, chapter]));
    for (const group of batches([...removedVolumes])) {
      const descendants = await chapters.find({
        where: { volumeId: In(group) },
        select: { id: true, volumeId: true, coverImageFileId: true },
      });
      for (const chapter of descendants) removedChapters.set(chapter.id, chapter);
    }
    await stage(await this.sourceFiles(manager, 'file.chapterId', [...removedChapters.keys()]));
    for (const group of batches([...removedVolumes])) {
      await volumes.delete({ id: In(group) });
    }
    for (const group of batches(selected.filter(chapter => !explicit.has(chapter.volumeId)).map(chapter => chapter.id))) {
      await chapters.delete({ id: In(group) });
    }

    const changesBySeries = new Map<number, { chapterIds: number[]; volumeIds: number[]; refreshCover: boolean }>();
    const parentById = new Map(parents.map(volume => [volume.id, volume]));
    for (const volume of parents) {
      if (!changesBySeries.has(volume.seriesId)) {
        changesBySeries.set(volume.seriesId, { chapterIds: [], volumeIds: [], refreshCover: false });
      }
    }
    for (const chapter of removedChapters.values()) {
      const parent = parentById.get(chapter.volumeId);
      if (parent) changesBySeries.get(parent.seriesId)!.chapterIds.push(chapter.id);
    }

    const removedCoverIds = new Set([...removedChapters.values()].flatMap(row => row.coverImageFileId ?? []));
    const now = new Date().toISOString();
    const surviving = new Map<number, { pages: number; words: number; coverId: number | null }>();
    for (const group of batches(parents.filter(volume => !explicit.has(volume.id)).map(volume => volume.id))) {
      const totals: Array<{ volumeId: number; pages: number; words: number; coverId: number | null }> =
        await manager.query(
          'SELECT c.volumeId, SUM(c.pages) AS pages, SUM(c.wordCount) AS words, ' +
          '(SELECT first.coverImageFileId FROM Chapter first WHERE first.volumeId = c.volumeId ' +
          'AND first.coverImageFileId IS NOT NULL ORDER BY first.sortOrder, first.minNumber, first.id LIMIT 1) AS coverId ' +
          'FROM Chapter c WHERE c.volumeId IN (' + group.map(() => '?').join(',') + ') GROUP BY c.volumeId',
          group,
        );
      for (const row of totals) surviving.set(row.volumeId, row);
    }
    const empty = parents.filter(volume => !explicit.has(volume.id) && !surviving.has(volume.id));
    for (const group of batches(empty.map(volume => volume.id))) {
      await volumes.delete({ id: In(group) });
    }
    for (const volume of empty) removedVolumes.add(volume.id);
    for (const volume of parents) {
      if (removedVolumes.has(volume.id) && volume.coverImageFileId != null) removedCoverIds.add(volume.coverImageFileId);
    }
    for (const volume of parents) {
      const change = changesBySeries.get(volume.seriesId)!;
      if (removedVolumes.has(volume.id)) {
        change.volumeIds.push(volume.id);
        continue;
      }
      const totals = surviving.get(volume.id)!;
      const refreshCover = !volume.coverImageLocked &&
        (volume.coverImageFileId == null || removedCoverIds.has(volume.coverImageFileId));
      const coverImageFileId = refreshCover ? totals.coverId : volume.coverImageFileId;
      await volumes.update(volume.id, { pages: totals.pages ?? 0, wordCount: totals.words ?? 0, coverImageFileId, lastModifiedUtc: now });
      change.refreshCover ||= refreshCover && coverImageFileId == null;
    }

    for (const [seriesId, change] of changesBySeries) {
      change.refreshCover = await this.updateSeries(manager, seriesId, removedCoverIds, now) || change.refreshCover;
    }
    const result: DeletionResult = { events: [], refreshCovers: [] };
    for (const [seriesId, change] of changesBySeries) {
      if (change.chapterIds.length) {
        result.events.push({ name: MessageFactory.ChapterRemoved, body: {
          seriesId, chapterId: change.chapterIds[0], chapterIds: change.chapterIds, volumeIds: change.volumeIds,
        } });
      }
      if (change.volumeIds.length) {
        result.events.push({ name: MessageFactory.VolumeRemoved, body: { seriesId, volumeId: change.volumeIds[0], volumeIds: change.volumeIds } });
      }
      if (change.refreshCover) result.refreshCovers.push(seriesId);
    }
    return result;
  }

  private async sourceFiles(manager: EntityManager, scope: 'volume.seriesId' | 'file.chapterId', ids: number[]): Promise<DeletionSource[]> {
    const files: DeletionSource[] = [];
    for (const group of batches(ids)) {
      files.push(...await manager.getRepository(MangaFile).createQueryBuilder('file')
        .innerJoin('file.chapter', 'chapter').innerJoin('chapter.volume', 'volume').innerJoin('volume.series', 'series')
        .where(scope + ' IN (:...ids)', { ids: group })
        .select('file.id', 'id').addSelect('file.filePath', 'filePath').addSelect('series.libraryId', 'libraryId')
        .getRawMany<DeletionSource>());
    }
    return files;
  }

  private async updateSeries(manager: EntityManager, seriesId: number, removedCoverIds: Set<number>, now: string) {
    const series = await manager.getRepository(Series).findOneByOrFail({ id: seriesId });
    const [totals]: Array<{ pages: number; words: number; count: number }> = await manager.query(
      'SELECT COALESCE(SUM(pages), 0) AS pages, COALESCE(SUM(wordCount), 0) AS words, COUNT(*) AS count FROM Volume WHERE seriesId = ?',
      [seriesId],
    );
    const files = await manager.getRepository(MangaFile).createQueryBuilder('file')
      .innerJoin('file.chapter', 'chapter').innerJoin('chapter.volume', 'volume')
      .where('volume.seriesId = :seriesId', { seriesId })
      .select('file.filePath', 'filePath').getRawMany<{ filePath: string }>();
    const folders = await manager.getRepository(FolderPath).findBy({ libraryId: series.libraryId });
    const layout = computeSeriesFolderLayout(folders.map(folder => folder.path), files.map(file => file.filePath));
    const [latest]: Array<{ createdUtc: string | null }> = await manager.query(
      'SELECT MAX(c.createdUtc) AS createdUtc FROM Chapter c JOIN Volume v ON v.id = c.volumeId WHERE v.seriesId = ?',
      [seriesId],
    );
    const refreshCover = !series.coverImageLocked &&
      (series.coverImageFileId == null || removedCoverIds.has(series.coverImageFileId));
    const first = refreshCover ? await manager.getRepository(Volume).createQueryBuilder('volume')
      .where('volume.seriesId = :seriesId AND volume.coverImageFileId IS NOT NULL', { seriesId })
      .select('volume.coverImageFileId', 'id').orderBy('volume.minNumber', 'ASC').addOrderBy('volume.id', 'ASC')
      .limit(1).getRawOne<{ id: number }>() : undefined;
    const coverImageFileId = refreshCover ? first?.id ?? null : series.coverImageFileId;
    await manager.getRepository(Series).update(seriesId, {
      pages: totals.pages,
      wordCount: totals.words,
      folderPath: layout.folderPath,
      lowestFolderPath: layout.lowestFolderPath,
      coverImageFileId,
      lastChapterAdded: latest.createdUtc ?? series.created,
      lastChapterAddedUtc: latest.createdUtc ?? series.createdUtc,
      lastModifiedUtc: now,
    });
    return refreshCover && coverImageFileId == null && totals.count > 0;
  }

  private async run(request: DeletionRequest): Promise<boolean> {
    const { id } = await this.queue.enqueue(DELETE_JOB, request, { queue: TaskSchedulerConstants.ScanQueue });
    const deadline = Date.now() + 25_000;
    for (;;) {
      const job = await this.queue.getJob(id);
      if (!job || job.status === 'cancelled') throw new ServiceUnavailableException('Catalog deletion was cancelled');
      if (job.status === 'failed') {
        const status = job.resultJson ? JSON.parse(job.resultJson).httpStatus : undefined;
        throw new HttpException(status ? job.lastError! : 'Could not delete catalog media', status ?? 500);
      }
      if (job.status === 'completed') {
        // Publish from the API process even when a separate worker committed the change.
        const result = JSON.parse(job.resultJson!) as DeletionResult;
        for (const event of result.events) await this.notify(event.name, event.body);
        for (const seriesId of result.refreshCovers) {
          try {
            await this.scanner.enqueueSeriesCoverRefresh(seriesId);
          } catch (err) {
            this.logger.warn('Could not queue cover refresh for series ' + seriesId + ': ' + (err as Error).message);
          }
        }
        return true;
      }
      if (job.status === 'queued' && job.attempts === 0 && Date.now() >= deadline) {
        const cancelled = await this.dataSource.getRepository(JobQueueItem).update(
          { id, status: 'queued', attempts: 0 },
          { status: 'cancelled', updatedUtc: new Date().toISOString() },
        );
        if (cancelled.affected) throw new ServiceUnavailableException('The scan queue is busy. Catalog deletion was cancelled');
      }
      await delay(100);
    }
  }

  private async notify(name: string, body: SignalRMessageDto['body']): Promise<void> {
    try {
      await this.signalR.sendMessage(name, { name, body }, false);
    } catch (err) {
      this.logger.warn('Catalog deletion notification failed: ' + (err as Error).message);
    }
  }
}
