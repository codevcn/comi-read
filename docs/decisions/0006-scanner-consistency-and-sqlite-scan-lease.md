# ADR-0006: Scanner Consistency, SQLite Atomic Scan Lease & Single-Pass Archive Inspection

- **Status:** Accepted
- **Date:** 2027-01-01

## Context

Verification of `ScannerService` and `JobQueueService` revealed four consistency bugs and several performance bottlenecks inherited from the initial port simplifications:

1. Single-series scans (`scanSeries`) read only the immutable initial `Series.folderPath` and skipped missing-file cleanup; `POST /api/Library/scan-folder` ignored `abortOnNoSeriesMatch` and scanned entire libraries.
2. Full library scans recalculated `series.pages` before cleanup and only for series with newly analyzed files, leaving stale page counts after deletions and stale unlocked covers after source file modifications (`coverFileWriteTimeUtc` was never compared).
3. `JobQueueService` dropped `force: true` upgrades and changes arriving while a job was `running`, and reported `status: 'completed'` even when `scanInfo` recorded `RootMissing` / `RootEmpty`.
4. `walkDirectory` swallowed non-`ENOENT` `stat` failures, Safeguard 2 checked only whole-library emptiness (missing single empty roots in multi-root libraries), prefix matching lacked segment boundaries, and `MangaFile` fallback lookup was not scoped by `libraryId`.

Meanwhile, `CR-10` tracked performance gaps (full-library watcher scans, repeated archive opens for CBZ/RAR/TAR/EPUB, N+1 DB lookups, and in-memory-only `activeQueues`/`scanChain` locks if `--profile worker` is enabled alongside the API process).

## Decision

- Keep the **SQLite-backed `JobQueueService`** (`ADR-0001`, zero Redis dependency) and add migration `1700000000006-JobQueueOutcomeAndScanIndexes.ts` introducing `outcome`, `resultJson`, `pendingPayloadJson`, `workerId`, and `heartbeatAtUtc` on `JobQueueItem` plus scanner lookup indexes (`Volume`, `Chapter`, `MangaFile`, `JobQueueItem`).
- Serialize queue execution across processes via an **atomic single-statement SQLite lease** (`heartbeatAtUtc` every `15s`, stale recovery after `90s` or dead local PID), keeping `COMI_QUEUE_WORKERS=true` by default for single-node VPS (`ecosystem.config.cjs`) and offering `COMI_QUEUE_WORKERS=false` when deploying a dedicated `worker.ts`.
- Coalesce matching `dedupKey` payloads on `queued` jobs (`force` OR-merge, `scopedFolders` union/upgrade to full scan) and persist follow-up work in `pendingPayloadJson` when a matching job is `running`.
- Persist business scan outcomes onto `JobQueueItem` (`RootMissing`, `RootEmpty`, `RootUnreadable`, `Failed` → `status: 'failed'` with `lastError` and `resultJson`).
- Compute `Series.folderPath` / `Series.lowestFolderPath` dynamically across all files of a series; keep `scanSeries` Kavita-safe (abort without deleting the series when 0 of its files remain on disk); honor `abortOnNoSeriesMatch` on `scan-folder`; isolate `MangaFile` lookups strictly to `libraryId` and allow overlapping library roots with a warning log.
- Use single-pass `ArchiveService.inspectArchive()` (and single-handle EPUB parsing), preloaded metadata dictionaries, batched inserts/deletes, and short per-series DB transactions kept strictly outside filesystem/archive/sharp I/O.
- Dynamically reconcile `ServerSettingKey.TaskScan` via `SchedulerRegistry` (`daily` → `0 2 * * *`, `weekly` → `0 2 * * 0`, `disabled` → stopped, or custom cron).

## Alternatives Considered

- **Adding Redis + BullMQ:** Rejected to preserve single-node, low-RAM (`512M` VPS) deployment simplicity (`ADR-0001`).
- **Blocking overlapping library roots with `400 Bad Request`:** Rejected so operators can intentionally keep nested sub-libraries (e.g., `/manga/18plus`) or migrate directories; `libraryId`-scoped `MangaFile` lookups and segment-boundary matching eliminate cross-library corruption.
- **Deleting a series immediately during `scanSeries` when all files vanish:** Rejected to avoid accidental data loss on a transient missing series subfolder (matching upstream Kavita safety).

## Consequences

- **Benefits:** Consistent page counts, covers, multi-folder series scans, honest job failure reporting for desktop clients/ops, safe multi-root & transient-`stat` handling, dramatically reduced I/O and DB round-trips, and safe optional worker separation.
- **Trade-offs / Risks:** `RootMissing`/`RootEmpty` jobs now report `status: 'failed'` instead of `completed` (intentional fix aligned with `ingest_client.cpp`); `COMI_QUEUE_WORKERS=false` must be set on the API container if operators want dedicated worker-only execution.
- **Follow-ups:** Run medium-scale `20k`-page load test (`CR-04`) under VPS memory bounds to decide whether `ImageService.writeCoverThumbnail` encoding concurrency or cover color extraction needs further tuning.
