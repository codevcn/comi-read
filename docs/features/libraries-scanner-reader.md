# Libraries, Scanner, Reader & Realtime

> **Applies to:** `server-nest` (`library`, `scanner`, `reader`, `catalog`, `integrations`, `scheduler`) and `UI/Web`
> **Related ADRs:** [ADR-0001](../decisions/0001-nestjs-typeorm-sqlite-port.md), [ADR-0002](../decisions/0002-signalr-json-v1-compat.md), [ADR-0005](../decisions/0005-rbac-hierarchy-and-personal-libraries.md), [ADR-0006](../decisions/0006-scanner-consistency-and-sqlite-scan-lease.md)

## 1. Behavior & User Experience

- **System, Community & Personal Libraries:**
  - `Admin` libraries have `ownerUserId = NULL` (system-scoped). Setting **`isShared = true`** (opt-in, default `false`, migration `1700000000003-LibraryIsShared.ts`) turns a system library into a **Community Library** readable immediately by all existing and newly self-registered users (still filtered by `ageRestriction`).
  - Non-admin users with the `Library` role can create isolated personal libraries (`ownerUserId = <userId>`, always `isShared = false`), capped at **`MAX_PERSONAL_LIBRARIES_PER_USER = 5`** per account, stored strictly under `<librariesRoot>/users/<userId>/<slug>`.
  - **Read vs. Upload vs. Manage ACL:** `AccessControlService.getAccessibleLibraryIds()` grants **read** access to explicit `AppUserLibrary` grants, owned personal libraries, and shared community libraries; `getUploadableLibraryIds()` / `canUploadToLibrary()` (used by `/api/ingest/*`) **exclude** `isShared`-only libraries so community members cannot upload directly unless explicitly granted `AppUserLibrary` by an Admin; `canManageLibrary()` restricts Edit/Delete/Scan/Refresh to Admin or owner.
  - `GET /api/Users/has-library-access` delegates to `AccessControlService.hasAccessToLibrary()`, and `GET /api/Stream/sidenav` projects accessible libraries as virtual `SideNavStreamType.Library` entries (`id: -library.id`) so changes to `isShared` reflect immediately over `LibraryModified` SignalR events without leaving orphaned sidebar rows.
  - In **Settings → Libraries**, non-admins see only their owned personal libraries; Admins see `Community` / `Private` / `Personal` badges and the `Share with community` toggle under **Advanced** (for system libraries only). Sidebar `⋮` menu hides management actions on unowned libraries while keeping reading-profile shortcuts.
  - `copy-settings-from` explicitly preserves `isShared` so copying settings never accidentally exposes a private Admin library.
  - Saving a new library in the modal automatically creates the target directory on disk if it does not yet exist.
  - Unique library names are indexed independently for system libraries (`IX_Library_System_Name`) and per-owner personal libraries (`IX_Library_Owner_Name`).
- **Virtual `LibrarySeries` (N–N) & Add Comic to Library:**
  - Migration `1700000000005-LibrarySeries.ts` introduces the `LibrarySeries` join table (`PRIMARY KEY ("libraryId", "seriesId")`, `addedByUserId`, `addedUtc`) backfilled idempotently from existing `Series.libraryId` rows. `Series.libraryId` remains the physical home library for scanner roots, analytics attribution, and disk ownership.
  - All read/browse/access/search/filter/jump-bar/empty-state/OPDS membership queries resolve through `LibrarySeries` (`AccessControlService.hasAccessToSeries`, `getSeriesIdsInLibraries`, `getSeriesMembershipMap`), while `ScannerService` upserts `(library.id, series.id)` on scan.
  - Response DTOs resolve an **accessible effective `libraryId` / `libraryName` / `libraryType`** via `AccessControlService.resolveEffectiveLibraryMap()` / `resolveEffectiveLibraryForSeries()` (preferring the filtered library when valid, then the home library if accessible, else the lowest-ID linked accessible library) and emit `isVirtualLink` on `SeriesDto` so non-admin users are never routed to a private home library (`libraryAccessGuard` redirect to `/home`) while preserving physical `Series.libraryId` for scanner/analytics and Admin/owner **Remove from Library** actions.
  - **Add Comic endpoints (`LibraryController`, guarded by `Role.Library` + `canManageLibrary`):**
    - `GET /api/Library/:libraryId/addable-series?pageNumber=1&pageSize=10&query=&seed=` — returns paginated candidates (`Pagination` header), strictly scoped identically for both default list and search: regular users see only their own home libraries (`ownerUserId = userId`, age-rating filtered); Admins see only system/Admin libraries (`ownerUserId IS NULL OR ownerUserId = userId`). Ranked by `SeriesMetricTotals` (`totalViews DESC`, `wantToReadCount DESC`, `searchClicks DESC`) with a deterministic Murmur3 finalizer tie-break on `(seriesId, seed)` for duplicate-free infinite scroll. Already-linked comics remain visible with `alreadyInLibrary: true` (`isHomeLibrary` flag included).
    - `POST /api/Library/:libraryId/series` (`{ seriesId }`) — idempotently links a comic into the target library (re-checking target manage rights + source scope + age rating) and emits `SeriesAdded`.
    - `DELETE /api/Library/:libraryId/series/:seriesId` — unlinks a virtually added comic without deleting source files (rejects unlinking the primary home library with `400 Bad Request`) and emits `SeriesRemoved`. Deleting a target library only cascades its virtual link rows.
  - **Web UI:** `AddComicToLibraryModalComponent` (`ngx-infinite-scroll`, `pageSize = 10`, debounced search, per-open random `seed`, `Added` badge + disabled button on existing entries), **Add Comic** button on `LibraryDetailComponent` (with `canManageLibraryAction` applied to the menu so non-admins cannot see management actions on shared libraries), `Action.AddComicToLibrary`, and contextual `Action.RemoveFromLibrary` on linked series cards.
- **Media Formats & Parsing:** Supports all 6 Kavita library types (`Manga`, `Comic`, `ComicVine`, `Image`, `Book`, `LightNovel`), decimal/range/special chapter numbering, multilingual volume markers (incl. Thai/Russian/Japanese/Korean), `ComicInfo.xml` precedence, and metadata locks.
- **Scanner, Queue & Folder Watcher:** Durable SQLite-backed `JobQueueService` (`1700000000006-JobQueueOutcomeAndScanIndexes.ts`) with atomic cross-process queue leasing (`heartbeatAtUtc` `15s`, stale recovery `90s`), payload coalescing (`force` OR-merge, `scopedFolders` union/upgrade to full scan), follow-up rescan queueing via `pendingPayloadJson` when a matching job is already `running`, and business outcome propagation (`RootMissing`/`RootEmpty`/`RootUnreadable`/`Failed` → `status: 'failed'` + `outcome` + `lastError` + `resultJson`). `ScannerService` computes multi-folder `folderPath`/`lowestFolderPath` across all series files, keeps `scanSeries` Kavita-safe (aborts without deleting when 0 files remain), honors `abortOnNoSeriesMatch` on `POST /api/Library/scan-folder`, isolates `MangaFile` lookups strictly per `libraryId` (warning on overlapping roots), preserves entries on non-`ENOENT` `stat` failures and per-root empty anomalies, cleans up before recalculating page totals/covers (refreshing unlocked covers when `coverFileWriteTimeUtc` changes), uses single-pass `ArchiveService.inspectArchive()` + single-handle EPUB parsing, batches metadata dictionaries/inserts/deletes inside short per-series transactions, and logs stage timing + peak RSS. `FolderWatchService` (`chokidar`, `30s` debounce / `10m` cap, incl. `unlinkDir`) and `IngestService` dispatch scoped folder scans (upgrading to full library scan above `20` folders or at root level); `SchedulerService` dynamically reconciles `ServerSettingKey.TaskScan` via `SchedulerRegistry` (`daily`, `weekly`, `disabled`, or custom cron).
- **Reader & Catalog:** `Reader/image` (CBZ/ZIP via `yauzl`, CBR/RAR via WASM `node-unrar-js`, CBT/tar via `tar`, raw images), `Reader/pdf` (HTTP Range `206` streaming via `pdf-lib`), sanitized EPUB reader (`<script>`/`<iframe>`/inline handlers stripped), reading progress, bookmarks, `DownloadRole`-gated ZIP downloads, smart filters, collections, reading lists (CBL export), ratings, reviews, and annotations.
- In the **chapter reader**, `chapter-info` provides the saved page and sampled dimensions for Double layout and Webtoon sizing. Archive offsets account for every page, including pages outside the dimension sample. The server reads CBZ dimensions through one handle and reuses a bounded page index keyed by file version. Each image request checks access before resolving the page. Bookmark loading runs independently. Paged reading prioritizes the visible image and prefetches a small, direction-aware window. Webtoon keeps measured placeholders for distant panels to retain scroll position and reloads their images as the reader returns.
- The **bookmark reader** addresses an image by `seriesId` and its zero-based position among the user's bookmarks ordered by chapter ID and page. The image endpoint also supports `chapterId` and the original zero-based page number.
- **Manga/Webtoon Reader Overlay Scaling & Width Override:** Bottom overlay bar provides a quick `Height` / `Width` / `Original` cycle button (auto-resets `widthSlider` to `0` when active, marks `fittingOptionTouched` so `scalingOption` persists to the Reading Profile even without opening Settings) and a width-override trigger (`0%–100%` floating popover sharing `formModel.widthSlider`, quick reset to `0%`, `disableWidthOverride` hint, and pinned `autoCloseMenu` while open). Both controls work in Single and Webtoon modes without leaving Webtoon (`pageSplitOption` stays locked in Webtoon/Double). Webtoon `Original` uses `max-width: none` with horizontal scroll for wide pages; `.has-width-override` enforces `height: auto; max-height: none; max-width: 100%;` in both renderers to avoid distortion/cropping.
- **Integrations & Realtime:** OPDS Atom XML (ACL-filtered), KOReader sync, Tachiyomi progress sync, Kobo routes, and strict **SignalR JSON Protocol v1** (`/hubs/messages/negotiate`, WebSocket + SSE fallback, `\x1e` framing).

## 2. Contracts, Configuration & Constraints

- **ACL enforcement:** Per-library access and age-rating restrictions apply across REST, covers, reader pages, search, OPDS, and SignalR events.
- **Large catalogs:** Library and All Series grids fetch additional pages near the end of the loaded results. The jump bar and bulk selection operate on loaded results. The dashboard fetches rows as they approach the viewport and mounts cards around the visible area of each carousel.
- **Series covers:** Cards request 160 px or 320 px WebP variants. The server caches those variants on disk and revalidates the original source after checking access. The full-size endpoint remains available to the series detail and cover chooser.
- **Special parser sentinels:** Default chapter / loose-leaf volume = `-100000`; special volume = `100000` (`ParserConstants`).
- **Unbundled formats / external features:** CB7 requires an optional external `7z` binary; `kepubify` is not bundled (`EnableKepubify = false`). See [../specs/external-services.md](../specs/external-services.md).
- **Key env vars:** `COMI_LIBRARIES_ROOT`, `COMI_CONFIG_DIR`, `CACHE_SIZE_MB` (default `75`).

## 3. Key Source Files

- `server-nest/src/modules/library/library.controller.ts`
- `server-nest/src/modules/auth/{auth.guards,auth.controllers}.ts`
- `server-nest/src/modules/ingest/ingest.service.ts`
- `server-nest/src/modules/catalog/catalog.controllers.ts` (`StreamController.sidenav`)
- `server-nest/src/infrastructure/database/migrations/1700000000003-LibraryIsShared.ts`
- `server-nest/src/infrastructure/database/migrations/1700000000005-LibrarySeries.ts`
- `server-nest/src/modules/scanner/scanner.service.ts`
- `server-nest/src/modules/reader/`
- `server-nest/src/modules/catalog/`
- `server-nest/src/modules/integrations/external.controllers.ts`
- `server-nest/src/infrastructure/media/`
- `server-nest/src/infrastructure/queue/job-queue.service.ts`
- `server-nest/src/infrastructure/realtime/signalr.service.ts`
- `UI/Web/src/app/admin/manage-library/`
- `UI/Web/src/app/sidenav/{_components/side-nav,_modals/library-settings-modal}/`
- `UI/Web/src/app/library-detail/` (`_modals/add-comic-to-library-modal/`)
- `server-nest/test/e2e/{comi-read,community-libraries,library-series}.e2e.spec.ts`
