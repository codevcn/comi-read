import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface NormalizedSearchTerm {
  normalized: string;
  display: string;
}

export interface SearchEventInput {
  query?: string | null;
  seriesId?: number | null;
  libraryId?: number | null;
  resultCount?: number | null;
}

export interface AnalyticsCollector {
  trackChapterOpen(userId: number, seriesId: number, libraryId: number): void;
  trackPagesRead(userId: number, seriesId: number, libraryId: number, deltaPages: number, completed?: boolean): void;
  trackWantToReadDelta(seriesId: number, libraryId: number, delta: 1 | -1): void;
  trackRatingDelta(seriesId: number, libraryId: number, countDelta: number, sumDelta: number): void;
  trackSearchEvent(input: SearchEventInput): void;
  flush(): Promise<void>;
  cleanupExpired(): Promise<{ dailyDeleted: number; readerDeleted: number; searchDeleted: number }>;
}

export interface AnalyticsRetentionConfig {
  dailyRetentionDays: number;
  readerDayRetentionDays: number;
  searchRetentionDays: number;
  flushIntervalMs: number;
  viewDedupeMs: number;
  maxBufferKeys: number;
  maxViewDedupeKeys: number;
}

interface SeriesDelta {
  dayUtc: string;
  seriesId: number;
  libraryId: number;
  views: number;
  pagesRead: number;
  completedReads: number;
  wantToReadAdds: number;
  wantToReadRemoves: number;
  ratingCount: number;
  ratingSum: number;
  searchClicks: number;
}

interface ReaderDayEntry {
  dayUtc: string;
  seriesId: number;
  appUserId: number;
  libraryId: number;
}

interface SearchTermDelta {
  dayUtc: string;
  normalizedQuery: string;
  displayQuery: string;
  searchCount: number;
  zeroResultCount: number;
  lastSearchedUtc: string;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadAnalyticsRetentionConfig(): AnalyticsRetentionConfig {
  return {
    dailyRetentionDays: readPositiveIntEnv('ANALYTICS_DAILY_RETENTION_DAYS', 365),
    readerDayRetentionDays: readPositiveIntEnv('ANALYTICS_READER_DAY_RETENTION_DAYS', 90),
    searchRetentionDays: readPositiveIntEnv('ANALYTICS_SEARCH_RETENTION_DAYS', 90),
    flushIntervalMs: readPositiveIntEnv('ANALYTICS_FLUSH_INTERVAL_MS', 15_000),
    viewDedupeMs: readPositiveIntEnv('ANALYTICS_VIEW_DEDUPE_MS', 30 * 60 * 1000),
    maxBufferKeys: readPositiveIntEnv('ANALYTICS_MAX_BUFFER_KEYS', 5_000),
    maxViewDedupeKeys: readPositiveIntEnv('ANALYTICS_MAX_VIEW_DEDUPE_KEYS', 10_000),
  };
}

export function toUtcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function subtractDaysUtc(days: number, now: Date = new Date()): string {
  const cutoff = new Date(now.getTime() - Math.max(0, days) * 24 * 60 * 60 * 1000);
  return toUtcDay(cutoff);
}

export function normalizeSearchQuery(raw: unknown): NormalizedSearchTerm | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (collapsed.length < 2 || collapsed.length > 80) return null;
  // Require at least one Unicode letter or digit so punctuation-only input is ignored
  if (!/[\p{L}\p{N}]/u.test(collapsed)) return null;
  return {
    display: collapsed,
    normalized: collapsed.toLowerCase(),
  };
}

function isPositiveInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

function isForeignKeyError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? '');
  return msg.includes('FOREIGN KEY') || msg.includes('SQLITE_CONSTRAINT_FOREIGNKEY');
}

@Injectable()
export class AnalyticsCollectorService implements AnalyticsCollector, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsCollectorService.name);
  private readonly cfg = loadAnalyticsRetentionConfig();

  private seriesBuffer = new Map<string, SeriesDelta>();
  private readerDayBuffer = new Map<string, ReaderDayEntry>();
  private searchBuffer = new Map<string, SearchTermDelta>();
  private readonly viewDedupe = new Map<string, number>();

  private flushTimer: NodeJS.Timeout | null = null;
  private flushInFlight: Promise<void> | null = null;
  private droppedEvents = 0;
  private lastDropLogTs = 0;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.cfg.flushIntervalMs);
    this.flushTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  getRetentionConfig(): AnalyticsRetentionConfig {
    return { ...this.cfg };
  }

  private totalBufferedKeys(): number {
    return this.seriesBuffer.size + this.readerDayBuffer.size + this.searchBuffer.size;
  }

  private noteDrop(): void {
    this.droppedEvents++;
    const now = Date.now();
    if (now - this.lastDropLogTs > 60_000) {
      this.lastDropLogTs = now;
      this.logger.warn(`Analytics buffer reached cap (${this.cfg.maxBufferKeys}); dropped ${this.droppedEvents} events so far`);
    }
  }

  private maybeTriggerBackgroundFlush(): void {
    if (process.env.NODE_ENV === 'test') return;
    if (!this.flushInFlight && this.totalBufferedKeys() >= Math.floor(this.cfg.maxBufferKeys * 0.8)) {
      void this.flush();
    }
  }

  private getOrCreateSeriesDelta(seriesId: number, libraryId: number, dayUtc: string): SeriesDelta | null {
    const key = `${dayUtc}:${seriesId}`;
    const existing = this.seriesBuffer.get(key);
    if (existing) {
      existing.libraryId = libraryId;
      return existing;
    }
    if (this.totalBufferedKeys() >= this.cfg.maxBufferKeys) {
      this.noteDrop();
      return null;
    }
    const created: SeriesDelta = {
      dayUtc,
      seriesId,
      libraryId,
      views: 0,
      pagesRead: 0,
      completedReads: 0,
      wantToReadAdds: 0,
      wantToReadRemoves: 0,
      ratingCount: 0,
      ratingSum: 0,
      searchClicks: 0,
    };
    this.seriesBuffer.set(key, created);
    return created;
  }

  private recordReaderDay(userId: number, seriesId: number, libraryId: number, dayUtc: string): void {
    const key = `${dayUtc}:${seriesId}:${userId}`;
    if (this.readerDayBuffer.has(key)) return;
    if (this.totalBufferedKeys() >= this.cfg.maxBufferKeys) {
      this.noteDrop();
      return;
    }
    this.readerDayBuffer.set(key, { dayUtc, seriesId, appUserId: userId, libraryId });
  }

  private pruneViewDedupe(nowMs: number): void {
    if (this.viewDedupe.size < this.cfg.maxViewDedupeKeys) return;
    for (const [k, ts] of this.viewDedupe.entries()) {
      if (nowMs - ts >= this.cfg.viewDedupeMs) {
        this.viewDedupe.delete(k);
      }
    }
    if (this.viewDedupe.size >= this.cfg.maxViewDedupeKeys) {
      const evictCount = Math.max(1, Math.floor(this.cfg.maxViewDedupeKeys * 0.1));
      let i = 0;
      for (const k of this.viewDedupe.keys()) {
        this.viewDedupe.delete(k);
        if (++i >= evictCount) break;
      }
    }
  }

  trackChapterOpen(userId: number, seriesId: number, libraryId: number): void {
    try {
      if (!isPositiveInt(userId) || !isPositiveInt(seriesId) || !isPositiveInt(libraryId)) return;
      const now = new Date();
      const nowMs = now.getTime();
      const dayUtc = toUtcDay(now);

      // Unique daily reader is always recorded (deduped in-memory + PRIMARY KEY in DB)
      this.recordReaderDay(userId, seriesId, libraryId, dayUtc);

      const dedupeKey = `${userId}:${seriesId}`;
      const lastOpen = this.viewDedupe.get(dedupeKey);
      if (lastOpen !== undefined && nowMs - lastOpen < this.cfg.viewDedupeMs) {
        return;
      }
      this.pruneViewDedupe(nowMs);
      this.viewDedupe.set(dedupeKey, nowMs);

      const entry = this.getOrCreateSeriesDelta(seriesId, libraryId, dayUtc);
      if (!entry) return;
      entry.views += 1;
      this.maybeTriggerBackgroundFlush();
    } catch (err) {
      this.logger.warn(`trackChapterOpen failed: ${(err as Error).message}`);
    }
  }

  trackPagesRead(userId: number, seriesId: number, libraryId: number, deltaPages: number, completed = false): void {
    try {
      if (!isPositiveInt(userId) || !isPositiveInt(seriesId) || !isPositiveInt(libraryId)) return;
      const cleanDelta = Number.isFinite(deltaPages) && deltaPages > 0 ? Math.trunc(deltaPages) : 0;
      if (cleanDelta === 0 && !completed) return;

      const dayUtc = toUtcDay();
      this.recordReaderDay(userId, seriesId, libraryId, dayUtc);

      const entry = this.getOrCreateSeriesDelta(seriesId, libraryId, dayUtc);
      if (!entry) return;
      entry.pagesRead += cleanDelta;
      if (completed) entry.completedReads += 1;
      this.maybeTriggerBackgroundFlush();
    } catch (err) {
      this.logger.warn(`trackPagesRead failed: ${(err as Error).message}`);
    }
  }

  trackWantToReadDelta(seriesId: number, libraryId: number, delta: 1 | -1): void {
    try {
      if (!isPositiveInt(seriesId) || !isPositiveInt(libraryId)) return;
      const entry = this.getOrCreateSeriesDelta(seriesId, libraryId, toUtcDay());
      if (!entry) return;
      if (delta > 0) entry.wantToReadAdds += 1;
      else entry.wantToReadRemoves += 1;
      this.maybeTriggerBackgroundFlush();
    } catch (err) {
      this.logger.warn(`trackWantToReadDelta failed: ${(err as Error).message}`);
    }
  }

  trackRatingDelta(seriesId: number, libraryId: number, countDelta: number, sumDelta: number): void {
    try {
      if (!isPositiveInt(seriesId) || !isPositiveInt(libraryId)) return;
      const safeCount = Number.isFinite(countDelta) ? Math.trunc(countDelta) : 0;
      const safeSum = Number.isFinite(sumDelta) ? sumDelta : 0;
      if (safeCount === 0 && safeSum === 0) return;

      const entry = this.getOrCreateSeriesDelta(seriesId, libraryId, toUtcDay());
      if (!entry) return;
      entry.ratingCount += safeCount;
      entry.ratingSum += safeSum;
      this.maybeTriggerBackgroundFlush();
    } catch (err) {
      this.logger.warn(`trackRatingDelta failed: ${(err as Error).message}`);
    }
  }

  trackSearchEvent(input: SearchEventInput): void {
    try {
      const now = new Date();
      const dayUtc = toUtcDay(now);
      const nowIso = now.toISOString();
      const hasClick = isPositiveInt(input.seriesId) && isPositiveInt(input.libraryId);

      const normalized = normalizeSearchQuery(input.query);
      if (normalized) {
        const key = `${dayUtc}:${normalized.normalized}`;
        let termEntry = this.searchBuffer.get(key);
        if (!termEntry) {
          if (this.totalBufferedKeys() >= this.cfg.maxBufferKeys) {
            this.noteDrop();
          } else {
            termEntry = {
              dayUtc,
              normalizedQuery: normalized.normalized,
              displayQuery: normalized.display,
              searchCount: 0,
              zeroResultCount: 0,
              lastSearchedUtc: nowIso,
            };
            this.searchBuffer.set(key, termEntry);
          }
        }
        if (termEntry) {
          termEntry.displayQuery = normalized.display;
          termEntry.searchCount += 1;
          termEntry.lastSearchedUtc = nowIso;
          if (!hasClick && typeof input.resultCount === 'number' && input.resultCount === 0) {
            termEntry.zeroResultCount += 1;
          }
        }
      }

      if (hasClick) {
        const entry = this.getOrCreateSeriesDelta(input.seriesId!, input.libraryId!, dayUtc);
        if (entry) entry.searchClicks += 1;
      }

      this.maybeTriggerBackgroundFlush();
    } catch (err) {
      this.logger.warn(`trackSearchEvent failed: ${(err as Error).message}`);
    }
  }

  async flush(): Promise<void> {
    if (this.flushInFlight) {
      await this.flushInFlight;
      if (this.totalBufferedKeys() === 0) return;
    }
    if (this.totalBufferedKeys() === 0) return;
    if (!this.dataSource.isInitialized) return;

    const seriesBatch = [...this.seriesBuffer.values()];
    const readerBatch = [...this.readerDayBuffer.values()];
    const searchBatch = [...this.searchBuffer.values()];

    this.seriesBuffer = new Map();
    this.readerDayBuffer = new Map();
    this.searchBuffer = new Map();

    const run = this.persistBatch(seriesBatch, readerBatch, searchBatch);
    this.flushInFlight = run;
    try {
      await run;
    } finally {
      this.flushInFlight = null;
    }
  }

  private async persistBatch(
    seriesBatch: SeriesDelta[],
    readerBatch: ReaderDayEntry[],
    searchBatch: SearchTermDelta[],
  ): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const nowIso = new Date().toISOString();

      for (const row of seriesBatch) {
        try {
          await queryRunner.query(
            `INSERT INTO "SeriesDailyMetric"
              ("dayUtc", "seriesId", "libraryId", "views", "pagesRead", "completedReads", "wantToReadAdds", "wantToReadRemoves", "ratingCount", "ratingSum", "searchClicks")
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT ("dayUtc", "seriesId") DO UPDATE SET
               "libraryId" = excluded."libraryId",
               "views" = "SeriesDailyMetric"."views" + excluded."views",
               "pagesRead" = "SeriesDailyMetric"."pagesRead" + excluded."pagesRead",
               "completedReads" = "SeriesDailyMetric"."completedReads" + excluded."completedReads",
               "wantToReadAdds" = "SeriesDailyMetric"."wantToReadAdds" + excluded."wantToReadAdds",
               "wantToReadRemoves" = "SeriesDailyMetric"."wantToReadRemoves" + excluded."wantToReadRemoves",
               "ratingCount" = MAX(0, "SeriesDailyMetric"."ratingCount" + excluded."ratingCount"),
               "ratingSum" = MAX(0, "SeriesDailyMetric"."ratingSum" + excluded."ratingSum"),
               "searchClicks" = "SeriesDailyMetric"."searchClicks" + excluded."searchClicks"`,
            [
              row.dayUtc,
              row.seriesId,
              row.libraryId,
              row.views,
              row.pagesRead,
              row.completedReads,
              row.wantToReadAdds,
              row.wantToReadRemoves,
              row.ratingCount,
              row.ratingSum,
              row.searchClicks,
            ],
          );

          const wtrDelta = row.wantToReadAdds - row.wantToReadRemoves;
          await queryRunner.query(
            `INSERT INTO "SeriesMetricTotals"
              ("seriesId", "libraryId", "totalViews", "totalPagesRead", "totalCompletedReads", "wantToReadCount", "ratingCount", "ratingSum", "searchClicks", "updatedUtc")
             VALUES (?, ?, ?, ?, ?, MAX(0, ?), MAX(0, ?), MAX(0, ?), ?, ?)
             ON CONFLICT ("seriesId") DO UPDATE SET
               "libraryId" = excluded."libraryId",
               "totalViews" = "SeriesMetricTotals"."totalViews" + excluded."totalViews",
               "totalPagesRead" = "SeriesMetricTotals"."totalPagesRead" + excluded."totalPagesRead",
               "totalCompletedReads" = "SeriesMetricTotals"."totalCompletedReads" + excluded."totalCompletedReads",
               "wantToReadCount" = MAX(0, "SeriesMetricTotals"."wantToReadCount" + ?),
               "ratingCount" = MAX(0, "SeriesMetricTotals"."ratingCount" + ?),
               "ratingSum" = MAX(0, "SeriesMetricTotals"."ratingSum" + ?),
               "searchClicks" = "SeriesMetricTotals"."searchClicks" + excluded."searchClicks",
               "updatedUtc" = excluded."updatedUtc"`,
            [
              row.seriesId,
              row.libraryId,
              row.views,
              row.pagesRead,
              row.completedReads,
              wtrDelta,
              row.ratingCount,
              row.ratingSum,
              row.searchClicks,
              nowIso,
              wtrDelta,
              row.ratingCount,
              row.ratingSum,
            ],
          );
        } catch (err) {
          // Ignore stale metrics for series deleted while buffered
          if (!isForeignKeyError(err)) throw err;
        }
      }

      for (const row of readerBatch) {
        try {
          await queryRunner.query(
            `INSERT OR IGNORE INTO "SeriesReaderDay" ("dayUtc", "seriesId", "appUserId", "libraryId")
             VALUES (?, ?, ?, ?)`,
            [row.dayUtc, row.seriesId, row.appUserId, row.libraryId],
          );
        } catch (err) {
          if (!isForeignKeyError(err)) throw err;
        }
      }

      for (const row of searchBatch) {
        await queryRunner.query(
          `INSERT INTO "SearchTermDailyMetric"
            ("dayUtc", "normalizedQuery", "displayQuery", "searchCount", "zeroResultCount", "lastSearchedUtc")
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT ("dayUtc", "normalizedQuery") DO UPDATE SET
             "displayQuery" = excluded."displayQuery",
             "searchCount" = "SearchTermDailyMetric"."searchCount" + excluded."searchCount",
             "zeroResultCount" = "SearchTermDailyMetric"."zeroResultCount" + excluded."zeroResultCount",
             "lastSearchedUtc" = excluded."lastSearchedUtc"`,
          [
            row.dayUtc,
            row.normalizedQuery,
            row.displayQuery,
            row.searchCount,
            row.zeroResultCount,
            row.lastSearchedUtc,
          ],
        );
      }

      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction().catch(() => {});
      this.logger.warn(`Failed to flush analytics batch: ${(err as Error).message}`);
    } finally {
      await queryRunner.release();
    }
  }

  async cleanupExpired(now: Date = new Date()): Promise<{
    dailyDeleted: number;
    readerDeleted: number;
    searchDeleted: number;
  }> {
    const dailyCutoff = subtractDaysUtc(this.cfg.dailyRetentionDays, now);
    const readerCutoff = subtractDaysUtc(this.cfg.readerDayRetentionDays, now);
    const searchCutoff = subtractDaysUtc(this.cfg.searchRetentionDays, now);

    const countDelete = async (table: string, cutoff: string): Promise<number> => {
      const [{ cnt }] = await this.dataSource.query(
        `SELECT COUNT(*) AS cnt FROM "${table}" WHERE "dayUtc" < ?`,
        [cutoff],
      );
      if (Number(cnt) > 0) {
        await this.dataSource.query(`DELETE FROM "${table}" WHERE "dayUtc" < ?`, [cutoff]);
      }
      return Number(cnt) || 0;
    };

    // Never deletes SeriesMetricTotals (all-time counters stay intact forever)
    const dailyDeleted = await countDelete('SeriesDailyMetric', dailyCutoff);
    const readerDeleted = await countDelete('SeriesReaderDay', readerCutoff);
    const searchDeleted = await countDelete('SearchTermDailyMetric', searchCutoff);
    return { dailyDeleted, readerDeleted, searchDeleted };
  }
}
