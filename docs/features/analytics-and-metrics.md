# Analytics & Popularity Metrics Foundation

> **Applies to:** `server-nest` (`analytics`, `reader`, `integrations`, `catalog`, `scheduler`) and `UI/Web` (`nav/search-typeahead`)
> **Scope:** Collection, buffered rollup storage, retention pruning, and privacy boundaries **only**. Public leaderboard, trending, and stats dashboard APIs/UI are intentionally deferred to a follow-up phase.

## 1. Architecture & Non-Blocking Design

SQLite allows only one writer at a time, and Comi Read targets a single `512M` VPS. Writing raw event logs synchronously on page turns or search keystrokes would cause lock contention (`SQLITE_BUSY`) and unbounded disk growth.

The foundation separates collection from storage behind the `AnalyticsCollector` interface (`server-nest/src/modules/analytics/analytics-collector.service.ts`):

1. **Non-blocking in-memory buffer (`AnalyticsCollectorService`):**
   - Exposes synchronous `O(1)` fire-and-forget methods (`trackChapterOpen`, `trackPagesRead`, `trackWantToReadDelta`, `trackRatingDelta`, `trackSearchEvent`).
   - Request handlers never `await` analytics writes; errors are caught and logged without failing user requests.
   - Buffers coalesce increments per `(dayUtc, seriesId)`, `(dayUtc, seriesId, appUserId)`, and `(dayUtc, normalizedQuery)`.
   - Hard buffer cap (`ANALYTICS_MAX_BUFFER_KEYS`, default `5,000` keys) triggers an early background flush at `80%` and drops overflow keys with a throttled warning to protect the `512M` RAM ceiling.
2. **Periodic batched SQLite flush:**
   - Every `ANALYTICS_FLUSH_INTERVAL_MS` (default `15,000 ms`, disabled when `NODE_ENV=test`) and during `onModuleDestroy()` (PM2 reload/shutdown), buffered maps are swapped atomically in memory and flushed inside a single SQLite transaction using `INSERT ... ON CONFLICT DO UPDATE`.
   - Foreign-key errors caused by a series/user deleted while buffered are skipped per row so one stale entry never rolls back the batch.
3. **Daily rollup + permanent totals + retention:**
   - High-volume breakdowns are stored per UTC day (`YYYY-MM-DD`) and pruned periodically by `SchedulerService` (`system.cleanup`).
   - **All-time totals (`SeriesMetricTotals`) are never pruned**, so lifetime `totalViews`, `totalPagesRead`, `wantToReadCount`, `ratingCount`, `ratingSum`, and `searchClicks` never decrease when old daily rows expire.
4. **Future scalability:**
   - Controllers depend only on `AnalyticsCollectorService` methods. When moving to multi-node deployments or higher traffic, the storage adapter can be replaced with Redis Streams, Postgres, or ClickHouse without changing reader, rating, want-to-read, or search handlers.

## 2. Database Schema (Migration `1700000000004-AnalyticsMetrics.ts`)

| Table | Primary Key | Purpose | Retention |
| :--- | :--- | :--- | :--- |
| **`SeriesDailyMetric`** | `(dayUtc, seriesId)` | Daily per-series counters (`libraryId`, `views`, `pagesRead`, `completedReads`, `wantToReadAdds`, `wantToReadRemoves`, `ratingCount`, `ratingSum`, `searchClicks`). | `ANALYTICS_DAILY_RETENTION_DAYS` (default `365` days) |
| **`SeriesMetricTotals`** | `(seriesId)` | Lifetime all-time totals (`libraryId`, `totalViews`, `totalPagesRead`, `totalCompletedReads`, `wantToReadCount`, `ratingCount`, `ratingSum`, `searchClicks`, `updatedUtc`). | **Permanent** (never pruned; cascades only on series delete) |
| **`SeriesReaderDay`** | `(dayUtc, seriesId, appUserId)` | Exact daily unique reader set (`libraryId`) for computing accurate weekly/monthly unique reader counts later. | `ANALYTICS_READER_DAY_RETENTION_DAYS` (default `90` days) |
| **`SearchTermDailyMetric`** | `(dayUtc, normalizedQuery)` | Anonymous daily search keyword aggregates (`displayQuery`, `searchCount`, `zeroResultCount`, `lastSearchedUtc`). **No `appUserId` stored.** | `ANALYTICS_SEARCH_RETENTION_DAYS` (default `90` days) |

The same migration idempotently adds `createdUtc` to **`AppUserWantToRead`** (matching `AppUserRating.createdUtc` / `lastModifiedUtc`) so want-to-read timestamps stay authoritative as the source of truth.

## 3. Event Collection Rules

- **Library scope:** Metrics are recorded for **all libraries**, tagged with `libraryId` on every row. Future Admin-only stats can inspect all libraries, while future community leaderboards **must** filter to `Library.isShared = 1` and apply `ageRestriction`.
- **`views` & unique readers:** Counted **only when opening a chapter/book to read** (`GET /api/Reader/chapter-info` and `GET /api/Book/:chapterId/book-info`), never on series detail views. `views` are deduped in memory per `(userId, seriesId)` for `ANALYTICS_VIEW_DEDUPE_MS` (default `30` minutes); `SeriesReaderDay` records at most one row per `(dayUtc, seriesId, appUserId)`.
- **`pagesRead` & `completedReads`:** Tracked from positive progress deltas (`max(0, nextPage - prevPage)`) in `ReaderController.saveProgress` and `setChapterReadState`. Rewinding progress never subtracts `pagesRead`. `completedReads` increments once when crossing from `< chapter.pages` to `>= chapter.pages`.
- **Want-to-read (`wantToReadAdds` / `wantToReadRemoves` / `wantToReadCount`):** Recorded in `WantToReadController.addSeries` (only when newly inserted) and `removeSeries` (only for rows that actually existed). `wantToReadCount` is clamped `>= 0`.
- **Ratings (`ratingCount` / `ratingSum`):** Recorded in `RatingController.rateSeries` as deltas (`countDelta = 1` on first rating, `0` on updates; `sumDelta = nextRating - prevRating`).
- **Search keywords & clicks (`POST /api/Analytics/search-event` → `204`):**
  - `GET /api/Search/search` (typeahead while typing) **never** writes analytics.
  - `SearchTypeaheadComponent` fires `recordSearchEvent()` **only** when the user explicitly submits (`Enter` / "Search for ...") or clicks a series result.
  - Keywords are normalized (trim, collapse whitespace, lowercase, `2–80` chars, must contain at least one Unicode letter/digit).
  - If `seriesId` is provided, the controller checks `AccessControlService.hasAccessToSeries()` before crediting `searchClicks` (unauthorized IDs are silently ignored with `204` to avoid leaking existence).

## 4. Configuration (Environment Variables)

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `ANALYTICS_DAILY_RETENTION_DAYS` | `365` | Days to retain `SeriesDailyMetric` rows before `system.cleanup` prunes them. |
| `ANALYTICS_READER_DAY_RETENTION_DAYS` | `90` | Days to retain `SeriesReaderDay` rows. |
| `ANALYTICS_SEARCH_RETENTION_DAYS` | `90` | Days to retain `SearchTermDailyMetric` rows. |
| `ANALYTICS_FLUSH_INTERVAL_MS` | `15000` | Interval between background SQLite flushes. |
| `ANALYTICS_VIEW_DEDUPE_MS` | `1800000` | Per-`(userId, seriesId)` chapter-open view dedupe window (`30` min). |
| `ANALYTICS_MAX_BUFFER_KEYS` | `5000` | Maximum combined buffered keys held in RAM before dropping overflow. |
| `ANALYTICS_MAX_VIEW_DEDUPE_KEYS` | `10000` | Maximum `(userId, seriesId)` entries kept in the dedupe cache. |

## 5. Privacy & Security Notes

- All analytics are **strictly internal to the self-hosted server** (`AllowStatCollection` outbound telemetry remains `false` by default).
- Search term rollups do **not** store `appUserId`.
- Reading activity rows (`SeriesReaderDay`) are pruned after `90` days by default.
- Hard process crashes (`kill -9`) may drop up to one flush interval (`<= 15s`) of buffered counters without affecting primary tables (`AppUserProgress`, `AppUserWantToRead`, `AppUserRating`).

## 6. Key Source Files

- `server-nest/src/infrastructure/database/entities/analytics.entities.ts`
- `server-nest/src/infrastructure/database/migrations/1700000000004-AnalyticsMetrics.ts`
- `server-nest/src/modules/analytics/analytics-collector.service.ts`
- `server-nest/src/modules/analytics/analytics.controller.ts`
- `server-nest/src/modules/reader/reader.controller.ts`
- `server-nest/src/modules/integrations/book.controllers.ts`
- `server-nest/src/modules/catalog/{collections,metadata}.controllers.ts`
- `server-nest/src/modules/scheduler/scheduler.service.ts`
- `UI/Web/src/app/_services/search.service.ts`
- `UI/Web/src/app/nav/_components/search-typeahead/search-typeahead.component.ts`
- `server-nest/test/unit/core.spec.ts` & `server-nest/test/e2e/comi-read.e2e.spec.ts` (`T-042`)
