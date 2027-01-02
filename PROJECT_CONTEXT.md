# `PROJECT_CONTEXT.md` — Comi Read Single-File AI Context

> **Purpose:** Single-file technical onboarding reference for **Comi Read** (`comi-read`). Read this file once to understand the full architecture, modules, contracts, runtime behavior, guardrails, quirks, build/test workflows, and backlog **without scanning the entire codebase**. Open linked source/spec files only for the subsystem you are asked to modify.
> **Baseline snapshot:**
> - **Repository:** https://github.com/codevcn/comi-read (branch `main`)
> - **Commit:** `09dc9530d5a825cadba7279f4cc44d87b515d5e9` (`2027-01-02T11:52:14+07:00`; plus uncommitted working-tree changes audited `2027-01-02`)
> - **Backend (`server-nest/`):** `0.9.2-2` (`APP_CONFIG.version = '0.9.2.2'`) — pinned to upstream **Kavita** `v0.9.2.2` (https://github.com/Kareadita/Kavita, ref `v0.9.2-5-g7acdd6beb`, commit `7acdd6beb24dac96c775f9f88b48868234e19efe`)
> - **Desktop client (`client-desktop/`):** unified `0.4.2` (`COMIREAD_CLIENT_VERSION` in `CMakeLists.txt`) — `comiread-cli.exe` `0.4.2`, `comiread-gui.exe` `0.4.2`

---

## 1. Project Identity & Origin

- **Product:** **Comi Read** (`comi-read`) — self-hosted **hybrid reading community & publishing destination** (shared community libraries + isolated personal libraries, with `comiread-cli` + `/api/ingest/*` as the flagship channel for translation workflows like `kannimy` and AI agent tools; see [docs/VISION.md](docs/VISION.md)).
- **License:** **GNU GPL-3.0** ([LICENSE](LICENSE), `GPL-3.0-only` in [server-nest/package.json](server-nest/package.json)). Vendored `miniz` under `client-desktop/third_party/miniz/` is **MIT**.
- **Upstream Baseline:** Ported from **Kavita v0.9.2.2** (`commit 7acdd6beb24dac96c775f9f88b48868234e19efe`, ref `v0.9.2-5-g7acdd6beb`).
  - `server-nest/` replaces the ASP.NET Core / C# Kavita backend with a standalone **Node.js `>=22` / NestJS 11 / TypeScript 5.8** server requiring **zero .NET runtime**.
  - `contracts/upstream/parity-manifest.json` tracks `593` upstream items (`575` API operations + `18` non-API items; baseline audit counts `29 VERIFIED`, `521 IMPLEMENTED`, `43 BLOCKED` without live .NET oracle).
- **Stack Summary:**
  - **Backend (`server-nest/`):** NestJS 11 (`@nestjs/platform-express` / Express 5), TypeORM `0.3.25`, `better-sqlite3` `12` (WAL), custom `ws` SignalR JSON v1 gateway, `@nestjs/schedule` cron, `chokidar` folder watcher, `sharp`/`yauzl`/`node-unrar-js`/`tar`/`pdf-lib`/`fast-xml-parser`/`archiver`.
  - **Web UI (`UI/Web/`):** Angular `22.1` **zoneless** SPA (`provideZonelessChangeDetection()`), standalone components, signals, Bootstrap `5.3.8`, `@ng-bootstrap/ng-bootstrap` `21`, `@jsverse/transloco` (`43` locales), `@microsoft/signalr` `10`, `ngx-extended-pdf-viewer`, `echarts`, `gsap`, `three`.
  - **Desktop Client (`client-desktop/`):** C++20 static core `comi_ingest_core` + `comiread-cli.exe` + `comiread-gui.exe` (unified SemVer **`0.4.2`** in `CMakeLists.txt`, propagated via `COMIREAD_CLIENT_VERSION` & `cmake/app.rc.in` `VERSIONINFO`), built with **Qt 6** (`Core`, `Network`, `Widgets`, `Test`) + vendored `miniz` via MSYS2 UCRT64 (`Ninja` + `g++`) and Windows SChannel TLS. Packaged as `onedir` bundle + Inno Setup 6 installer (`ComiRead-Setup-0.4.2.exe`) with built-in GitHub Releases self-update (`SHA-256` verified).

---

## 2. Hard Guardrails & Non-Negotiable Conventions

Also enforced by [AGENTS.md](AGENTS.md):

1. **Immutable directories:** NEVER modify `upstream/Kavita/` (read-only .NET reference) or `contracts/upstream/` (pinned OpenAPI/parity baseline).
2. **Zero secrets in files, logs, or commits:** NEVER read, commit, or echo `.env`, `.jwt-secret`, `.oidc-rsa-key.pem`, `INGEST_API_KEY`, SSH keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`), production SQLite DBs, or user credentials. `scripts/deploy-vps.ps1` intentionally has **no** hardcoded VPS host or SSH key path—values resolve in order: CLI flags (`-VpsHost` / `-VpsUser` / `-KeyPath`) → process env (`COMI_VPS_HOST` / `COMI_VPS_USER` / `COMI_VPS_KEY_PATH`) → gitignored repo-root `.env` (optional `COMI_VPS_SERVER_ALIVE_INTERVAL` / `COMI_VPS_SERVER_ALIVE_COUNT_MAX`).
3. **Keep `dev.cmd` non-watch:** `.\dev.cmd` launches [scripts/dev-runner.js](scripts/dev-runner.js), which runs `npm run dev` (`nest start`, **not** `--watch`) in `server-nest/` (`deleteOutDir: false` in `server-nest/nest-cli.json` preserves incremental build cache; Swagger disabled unless `ENABLE_SWAGGER=true`). Press `r` to restart, `q` or `Ctrl+C` to stop.
4. **Rebranding & Attribution SSOT:** All user-facing product strings/icons use **Comi Read** and the **Mascot Manga** logo. Upstream **Kavita** attribution lives **exclusively** under **Settings -> Original Project -> About Kavita** (`/settings#admin-original-project`, visible to **all** authenticated users; legacy `#admin-kavitaplus` redirects there) plus legal `LICENSE` notices.
5. **Honest unconfigured integrations:** Never spoof Kavita+ licenses (`GET /api/License/valid-license` returns `false`), unconfigured OIDC IdP, SMTP, `7z`, or `kepubify` (`EnableKepubify` stays `false`).
6. **Doc & code sync rules:** Update matching files when changing behavior: `docs/features/*.md` (features), `CHANGELOG.md` (notable changes), `docs/decisions/NNNN-*.md` (major architecture decisions — never delete accepted ADRs), `docs/specs/{architecture,external-services}.md` (contracts/schema/env), `SECURITY.md` / `PRIVACY.md` (trust/data boundaries), and this file.

---

## 3. Repository Layout & Entry-Point Anchors

```text
comi-read/
├── server-nest/          # NestJS 11 API + worker (`src/main.ts`, `src/worker.ts`, `src/app.module.ts`)
│   ├── src/common/       # `constants.ts`, `enums.ts`, `exceptions.ts`, `pagination.ts`, `password-hasher.ts`, `path-safety.ts`, `safe-fetch.ts`
│   ├── src/config/       # `app-config.ts` (`AppConfig`, `loadAppConfig`, `ensureRuntimeDirectories`)
│   ├── src/infrastructure/
│   │   ├── database/     # `database.module.ts`, `data-source.ts`, `seed.service.ts`, `entities/` (74 entities), `migrations/` (6)
│   │   ├── media/        # `archive.service.ts`, `image.service.ts`
│   │   ├── queue/        # `job-queue.service.ts` (SQLite durable queue)
│   │   ├── realtime/     # `signalr.service.ts` (ASP.NET Core SignalR JSON v1 over WS + SSE)
│   │   └── storage/      # `storage.service.ts`
│   ├── src/modules/      # `admin/`, `analytics/`, `auth/`, `catalog/`, `health/`, `ingest/`, `integrations/`, `library/`, `reader/`, `scanner/`, `scheduler/`
│   ├── src/scripts/      # `migrate-from-kavita.ts` (read-only SQLite migrator with SHA-256 verification), `benchmark-scanner.ts`
│   └── test/             # `unit/core.spec.ts`, `contract/manifest-audit.spec.ts`, `e2e/{comi-read,community-libraries,ingest,landing-carousel,library-series,rbac-registration-upload,scanner-consistency}.e2e.spec.ts`
├── UI/Web/               # Angular 22 SPA (`src/main.ts`, `src/app/app-routing.module.ts`, `admin/manage-landing-carousel/`, `landing/{landing-cover-carousel,landing-book-shelf}/`, `nav/`, `_resolvers/resolver-utils.ts`, `_services/{landing-carousel.service,series-pages}.ts`, `dashboard/_components/dashboard-stream-viewport.directive.ts`, `proxy.conf.json`)
├── client-desktop/       # C++20 Qt 6 + vendored `miniz` (`CMakeLists.txt`, `CMakePresets.json`, `src/{core,cli,gui}/`, `tests/test_core.cpp`)
├── brand-kit/            # Mascot Manga master PNG/SVG/fav/ICO artifacts (`brand-kit.json`, `logos/`, `favicons/`, `installer/`)
├── contracts/upstream/   # Immutable `openapi.json` + `parity-manifest.json`
├── deploy/vps/           # `setup-vps.sh`, `ecosystem.config.cjs` (PM2), `nginx-comi-read.conf.template`
├── scripts/              # `dev-runner.js`, `deploy-vps.ps1`, `package-client-win.ps1`
├── docs/                 # Living specs, ADRs (0001-0007), guides, `roadmap.md`, and `archive/`
├── upstream/Kavita/      # Read-only upstream C# reference repository (separate git clone)
├── compose.yaml          # Docker Compose (`comi-read` + optional `comi-read-worker` profile)
├── dev.cmd               # Windows local launcher
├── AGENTS.md / DESIGN.md / CHANGELOG.md / SECURITY.md / PRIVACY.md / README.md
```

---

## 4. Architecture, Runtime Topology & Configuration

```text
Browser (Angular 22 SPA) ── HTTPS / WSS ──┐
CLI / GUI (Qt 6 + miniz) ── HTTPS / PKCE ─┼──► Nginx Reverse Proxy (TLS; /hubs WS Upgrade; /api/ingest buffering off)
OPDS / KOReader / Kobo   ── HTTPS / Key  ─┘           │
                                                      ▼
                                         server-nest (NestJS 11, HTTP :5000)
                                         ├── REST API (/api/*) + Swagger (/swagger if enabled)
                                         ├── SignalR JSON v1 (/hubs/messages)
                                         ├── Ingest & OIDC/PKCE (/.well-known/*, /api/ingest/*)
                                         ├── Static Angular SPA (UI/Web/dist/browser)
                                         └── JobQueue + Cron + chokidar (or standalone dist/worker.js)
                                                      │
                                      ┌───────────────┴───────────────┐
                                      ▼                               ▼
                         SQLite (WAL, better-sqlite3)       Local Filesystem
                         <configDir>/comi-read.db       <configDir>/ & <librariesRoot>/
```

### Runtime Layout (`<configDir>` = `COMI_CONFIG_DIR`, default `./config`)
- `comi-read.db` (SQLite WAL), `.jwt-secret` (`0600`, auto-generated if `JWT_SECRET` unset), `.oidc-rsa-key.pem` (`0600`, auto-generated 2048-bit RSA key for RS256 `id_token`), optional `appsettings.json`.
- Subdirectories created by `ensureRuntimeDirectories`: `covers/`, `bookmarks/`, `cache/`, `backups/`, `temp/`, `logs/`, `themes/`, `fonts/`, `staging/` (ingest chunks, `24h` TTL). Default library root: `<configDir>/libraries/` (**not** created by `ensureRuntimeDirectories`; created on demand when saving a library; non-admin personal libraries live strictly under `<librariesRoot>/users/<userId>/<slug>`).

### Environment Variables ([server-nest/src/config/app-config.ts](server-nest/src/config/app-config.ts))

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `production` enables Express `trust proxy = 1` & strict CORS (`origin: false`) |
| `PORT` / `IP_ADDRESSES` | `5000` / `0.0.0.0` | HTTP bind port & host (`''` normalized to `0.0.0.0` at listen) |
| `BASE_URL` | `/` | Sub-path prefix |
| `PUBLIC_URL` / `OIDC_ISSUER` | *(unset)* | Canonical public origin for OIDC discovery/issuer |
| `COMI_CONFIG_DIR` / `COMI_DB_PATH` | `./config` / `<configDir>/comi-read.db` | Persistent state dir & SQLite path |
| `COMI_WWWROOT_DIR` | `../UI/Web/dist/browser` | Static Angular build root served when present |
| `COMI_LIBRARIES_ROOT` | `<configDir>/libraries` | Root for managed & personal libraries |
| `COMI_INGEST_STAGING_DIR` | `<configDir>/staging` | Chunked upload staging directory |
| `JWT_SECRET` | auto (`<configDir>/.jwt-secret`) | Must be `>=32` chars if env-provided |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_DAYS` | `7d` / `7` | Web JWT lifetime & refresh expiry window |
| `INGEST_API_KEY` | *(unset)* | Optional static key valid **solely** on `/api/ingest/*` |
| `INGEST_MIN_FREE_BYTES` | `3221225472` (`3 GiB`) | Free-disk floor before creating ingest sessions |
| `INGEST_MAX_CHUNK_BYTES` | `26214400` (`25 MiB`) | Max chunk payload |
| `INGEST_MAX_FILE_BYTES` | `536870912` (`512 MiB`) | Max single uploaded file |
| `ENABLE_SWAGGER` / `ALLOW_IFRAMING` | `false` / `false` | Enables `/swagger`; `ALLOW_IFRAMING=false` enforces `frame-ancestors 'none'` |
| `CACHE_SIZE_MB` / `LOG_LEVEL` | `75` / `Information` | Cache hint & server log level |
| `OIDC_AUTHORITY` / `OIDC_CLIENT_ID` / `OIDC_SECRET` | `""` | Optional external upstream SSO IdP (`REDIS_URL` is reserved/optional) |
| `COMI_QUEUE_WORKERS` | `true` | Enables `JobQueueService` polling in API process (set `false` when running dedicated `dist/worker.js`) |
| `ANALYTICS_DAILY_RETENTION_DAYS` / `ANALYTICS_READER_DAY_RETENTION_DAYS` / `ANALYTICS_SEARCH_RETENTION_DAYS` | `365` / `90` / `90` | Retention windows (days) in `analytics-collector.service.ts` (`readPositiveIntEnv`) |
| `ANALYTICS_FLUSH_INTERVAL_MS` / `ANALYTICS_VIEW_DEDUPE_MS` / `ANALYTICS_MAX_BUFFER_KEYS` / `ANALYTICS_MAX_VIEW_DEDUPE_KEYS` | `15000` / `1800000` / `5000` / `10000` | In-memory analytics buffer flush, chapter-open dedupe window, and key caps |

---

## 5. Backend Architecture (`server-nest/`)

### Bootstrap, Middleware & Request Lifecycle ([main.ts](server-nest/src/main.ts), [app.module.ts](server-nest/src/app.module.ts), [worker.ts](server-nest/src/worker.ts))
- **Global Guard (`APP_GUARD` -> `JwtOrAuthKeyGuard`):** Deny-by-default unless `@Public()`. Extracts API key (`?apiKey=`, header `x-api-key`, or route `:apiKey`) or Bearer token (`Authorization: Bearer ...` or `?access_token=`). Expands direct roles via `RoleHierarchyService` and requires `Login` effective role. If JWT carries `sid` (`OIDC` session), verifies `RefreshToken` row is active/unrevoked. Checks `@RequireRoles(...)` / `@DisallowRoles(...)` strictly against expanded effective roles (never a hardcoded `isAdmin` bypass).
- **Global Interceptor (`JsonPrimitiveInterceptor`):** Serializes raw `boolean` handler returns (`true`/`false`) as JSON strings (`Content-Type: application/json; charset=utf-8`) for Angular/Kavita parity.
- **Pipes, Filters & Security:** Global `ValidationPipe({ transform: true, whitelist: false, forbidUnknownValues: false })`, `GlobalExceptionFilter`, `compression`, `cookieParser`, `express.json({ limit: '10mb' })`, `helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false })`, `X-Robots-Tag: noindex,nofollow`. SPA `index.html` (`Cache-Control: no-cache`) excludes `/api`, `/hubs`, `/oidc`, `/kobo`, `/signin-oidc`, `/signout-callback-oidc`, `/swagger`, `/.well-known`.
- **Optional Worker Process (`src/worker.ts`):** ApplicationContext without HTTP listener (`JobQueueService.setWorkersEnabled(true)`).

### Controller & Module Map (`61` controllers across `11` modules + `realtime`)

| Module / Area | Controllers & Route Prefixes |
| :--- | :--- |
| **`auth`** | `AccountController` (`api/Account`), `UsersController` (`api/Users`), `RoleController` (`api/Roles`), `PluginController` (`api/Plugin`) |
| **`admin`** | `AdminController` (`api/Admin`), `ActivityController` (`api/Activity`), `PanelsController` (`api/Panels`), `SettingsController` (`api/Settings`), `ServerController` (`api/Server`), `StatsController` (`api/Stats`), `ThemeController` (`api/Theme`), `EmailController` (`api/Email`), `ManageController` (`api/Manage`), `AdminLandingHeroController` (`api/admin/landing-hero`), `AdminLandingCarouselController` (`api/admin/landing-carousel`), `AdminLandingShelfController` (`api/admin/landing-shelf`), `PublicLandingHeroController` (`api/public/landing-hero`), `PublicLandingCarouselController` (`api/public/landing-carousel`), `PublicLandingShelfController` (`api/public/landing-shelf`) |
| **`analytics`** | `AnalyticsController` (`api/Analytics`) |
| **`library`** | `LibraryController` (`api/Library`) |
| **`catalog`** | `SeriesController` (`api/Series`), `VolumeController` (`api/Volume`), `ChapterController` (`api/Chapter`), `SearchController` (`api/Search`), `FilterController` (`api/Filter`), `StreamController` (`api/Stream`), `CollectionController` (`api/Collection`), `ReadingListController` (`api/ReadingList`), `WantToReadController` (`api/want-to-read`), `CblController` (`api/Cbl`), `MetadataController` (`api/Metadata`), `PersonController` (`api/Person`), `RatingController` (`api/Rating`), `ReviewController` (`api/Review`). The first three share [recoverable catalog and media deletion](docs/features/libraries-scanner-reader.md#1-behavior--user-experience). |
| **`reader`** | `ReaderController` (`api/Reader`), `ReadingProfileController` (`api/reading-profile`), `ImageController` (`api/Image`), `ColorScapeController` (`api/ColorScape`), `DownloadController` (`api/Download`) |
| **`ingest`** | `IngestController` (`api/ingest`), `IngestAuthController` (`api/ingest/auth`), `WellKnownOidcController` (`.well-known`) |
| **`integrations`** | `BookController` (`api/Book`), `AnnotationController` (`api/Annotation`), `FontController` (`api/Font`), `OpdsController` (`api/Opds/:apiKey`), `KoreaderController` (`api/Koreader/:apiKey`), `TachiyomiController` (`api/Tachiyomi`), `KoboController` (`Kobo/:apiKey/v1`), `KoboAnnotationController` (`api/v3/content`), `OidcController` (`Oidc`), `OAuthController` (`api/OAuth`), `DeviceController` (`api/Device`), `LicenseController` (`api/License`), `ScrobblingController` (`api/Scrobbling`), `KavitaPlusAuditController` (`api/kavita-plus-audit`), `UploadController` (`api/Upload`) |
| **`health`** | `HealthController` (`api/Health`), `LocaleController` (`api/Locale`) |
| **`realtime`** | `SignalRController` (`hubs/messages`) + `SignalRService` |
| **Background Services** | `ScannerService`, `FolderWatchService`, `SchedulerService` (`@Cron` at 1AM auth-key check & 3AM cleanup; library scan reconciled dynamically via `SchedulerRegistry` from `ServerSettingKey.TaskScan`; disabled in `NODE_ENV=test`), `JobQueueService`, `StorageService`, `ArchiveService`, `ImageService`, `SeedService` |

### Database Schema (`74` TypeORM Entities, Explicit Migrations)
- **Entities (`server-nest/src/infrastructure/database/entities/`):** `catalog.entities.ts` (11, incl. `LibrarySeries`), `metadata.entities.ts` (14), `user.entities.ts` (28), `reading.entities.ts` (8), `system.entities.ts` (9), `analytics.entities.ts` (4) -> `ALL_ENTITIES` = **74 entities** in `database.module.ts`.
- **SQLite Pragmas & Migration Config:** `synchronize: false`, `migrationsRun: true`, `migrationsTransactionMode: 'each'`, `foreign_keys = ON`, `busy_timeout = 5000`, `journal_mode = WAL`, `synchronous = NORMAL`.
- **Migrations:**
  1. `1700000000001-InitialSchema.ts` — baseline Kavita-compatible SQLite schema (preserving ASP.NET Identity PBKDF2 v2/v3 compatibility).
  2. `1700000000002-RoleHierarchyAndLibraryOwner.ts` — creates `RoleInclusions` DAG table (`CHECK (parentRoleId <> childRoleId)`, `ON DELETE CASCADE`), adds `Library.ownerUserId` (with `transaction = false` to toggle `PRAGMA foreign_keys = OFF` during SQLite table rebuild), and creates separate unique indexes `IX_Library_System_Name` and `IX_Library_Owner_Name`.
  3. `1700000000003-LibraryIsShared.ts` — adds `Library.isShared` (`boolean NOT NULL DEFAULT 0`) + partial index `IX_Library_Shared` (`WHERE "ownerUserId" IS NULL AND "isShared" = 1`).
  4. `1700000000004-AnalyticsMetrics.ts` — creates `SeriesDailyMetric`, `SeriesMetricTotals`, `SeriesReaderDay`, `SearchTermDailyMetric` and idempotently adds `AppUserWantToRead.createdUtc`.
  5. `1700000000005-LibrarySeries.ts` — creates virtual N–N `LibrarySeries` join table backfilled from `Series.libraryId`.
  6. `1700000000006-JobQueueOutcomeAndScanIndexes.ts` — adds `outcome`, `resultJson`, `pendingPayloadJson`, `workerId`, and `heartbeatAtUtc` to `JobQueueItem` plus scanner lookup indexes (`Volume`, `Chapter`, `MangaFile`, `JobQueueItem`). All 6 migrations are registered in both `database.module.ts` and `data-source.ts`.
- **CRITICAL TypeORM + `better-sqlite3` `jsonTransformer` Quirk:** Entities storing JSON arrays (e.g. `AppUserReadingProfile.seriesIds`, `libraryIds`, `deviceIds`) with `jsonTransformer([])` can have a 1-element array `[1]` mutated into scalar `1` on the object returned by `repo.save()`, even though SQLite writes `"[1]"`. Always reload after `.save()` (see `saveAndReload()` in [reading-profile.controller.ts](server-nest/src/modules/reader/reading-profile.controller.ts)) and normalize arrays defensively in `toDto()`.

### Domain Rules & Behavioral Invariants
1. **Dynamic RBAC (`RoleHierarchyService`, `RoleController`):**
   - `13` valid roles in `PolicyConstants`: `Admin`, `Pleb`, `Download`, `Change Password`, `Bookmark`, `Change Restriction`, `Login`, `Read Only`, `Promote`, `User`, `Library`, `Upload`, `Assign`.
   - Direct roles in `AspNetUserRoles` expand via cycle-safe BFS over `RoleInclusions` (snapshot cached in memory, invalidated on `/api/Roles` writes). Initial `SeedRoleInclusionsV1` seeds once in `ManualMigrationHistory` so admin customizations survive restarts:
     - `User` -> `Login`, `Download`, `Bookmark`, `Change Password`, `Change Restriction`, `Promote`, `Library`, `Upload`.
     - `Admin` -> `User`, `Library`, `Upload`, `Assign`, `Login`, `Download`, `Bookmark`, `Change Password`, `Change Restriction`, `Promote` (explicitly excludes `Read Only` & `Pleb`).
   - `GET /api/Roles`, `POST /api/Roles` (1–48 chars), `POST /api/Roles/inclusions` (400 on self-loop or cycle), `DELETE /api/Roles/inclusions`.
   - **`Assign` anti-escalation:** Holders of `Assign` can inspect users (`GET /api/Users` returns sanitized `libraries: []` for non-admins) and manage roles **strictly within their own effective role set**.
2. **Self-Registration & Removed Invite Flow:**
   - First-user setup or public self-registration (`POST /api/Account/register`, rate-limited `20 / 15m` per IP) depends on `AllowPublicRegistration` (`GET /api/Settings/registration-status` -> `{ enabled }`). New self-registered users get `User`. Password lockouts after `5` failed attempts (`10m`).
   - Legacy invite/confirm endpoints (`Account/invite`, `invite-url`, `resend-confirmation-email`, `confirm-email`) and UI views were **permanently removed** and return `404`.
3. **System, Community & Personal Libraries (`LibraryController`, `AccessControlService`):**
   - `Admin` creates system libraries (`ownerUserId = NULL`) and can opt-in `isShared = true` for read-only Community Libraries visible to all users (filtered by `ageRestriction`). `copy-settings-from` never copies `isShared`.
   - Non-admins with `Library` role create personal libraries (`ownerUserId = userId`, `isShared = false`), capped at **`MAX_PERSONAL_LIBRARIES_PER_USER = 5`**, stored strictly under `<librariesRoot>/users/<userId>/<slug>`, and ACL-isolated.
   - `AccessControlService` separates Read (`getAccessibleLibraryIds`: explicit `AppUserLibrary` grants ∪ owned ∪ shared community), Upload (`getUploadableLibraryIds` / `canUploadToLibrary` for `/api/ingest/*`: explicit grants ∪ owned, excluding `isShared`-only), and Manage (`canManageLibrary`: Admin or owner).
   - `GET /api/Users/has-library-access` delegates to `AccessControlService.hasAccessToLibrary()`, and `GET /api/Stream/sidenav` projects accessible libraries as virtual `SideNavStreamType.Library` entries (`id: -lib.id`).
   - Saving a library in the UI modal **automatically creates missing folders on disk** (within path containment rules).
   - **Virtual `LibrarySeries` (N–N) & Add Comic:** Decouples library membership from physical disk ownership (`Series.libraryId` stays the scanner home library & analytics root). `LibraryController` exposes `GET /api/Library/:libraryId/addable-series`, `POST /api/Library/:libraryId/series` (idempotent link), and `DELETE /api/Library/:libraryId/series/:seriesId` (unlink without deleting files; rejects home library with `400`). `AccessControlService.resolveEffectiveLibraryMap()` / `resolveEffectiveLibraryForSeries()` resolves accessible library context and sets `SeriesDto.isVirtualLink`.
4. **Parser, Scanner & Folder Watcher (`KavitaParser`, `ScannerService`, `FolderWatchService`):**
   - Supports 6 library types (`Manga`, `Comic`, `ComicVine`, `Image`, `Book`, `LightNovel`), multilingual volume markers (incl. Thai, Russian, Japanese, Korean), decimal/range/special numbers, and `ComicInfo.xml` precedence.
   - Parser sentinel constants: `DefaultChapter = '-100000'`, `LooseLeafVolume = '-100000'`, `SpecialVolume = '100000'`.
   - `ScannerService` runs serialized via in-process `scanChain` + atomic cross-process SQLite `JobQueueService` lease (`15s` heartbeat, `90s` stale recovery), supports multi-folder `scanSeries` (dynamic `folderPath`/`lowestFolderPath`, sibling-series isolation, Kavita-safe abort when 0 files remain), `POST /api/Library/scan-folder` longest boundary match + `abortOnNoSeriesMatch`, post-cleanup page/cover recalculation (`coverFileWriteTimeUtc` invalidation), per-root empty safeguards, non-`ENOENT` `stat` preservation, `libraryId`-scoped `MangaFile` lookup, single-pass `ArchiveService.inspectArchive()` + single-handle EPUB parsing, batched DB writes inside short per-series transactions, and `JobQueueItem` outcome/follow-up propagation (`pendingPayloadJson`; `RootMissing`/`RootEmpty` → `failed`).
   - `FolderWatchService` (`chokidar`, `30s` quiet debounce / `10m` max cap, incl. `unlinkDir`) and `IngestService` dispatch scoped folder scans (upgrading to full library scan above `20` folders or at root level); disabled when `NODE_ENV=test`. `SchedulerService` dynamically reconciles `ServerSettingKey.TaskScan` (`daily`, `weekly`, `disabled`, or custom cron) via `SchedulerRegistry`.
5. **Reader, Reading Profiles & Avatars:**
   - `ReaderController` serves CBZ/ZIP (`yauzl`), CBR/RAR (`node-unrar-js` WASM; CB7 needs optional host `7z`), CBT (`tar`), raw images, PDF Range `206` (`pdf-lib`), and sanitized EPUB (`<script>`/`<iframe>`/inline event handlers stripped in `BookController`).
   - `GET /api/Reader/chapter-info?includeDimensions=true` returns the current user's `pagesRead`, sampled `pageDimensions` at their original chapter offsets, and `doublePairs` (`bookmark-info` also returns pairing data). Dimension results use a file-versioned cache of up to 50 chapters. CBZ dimension probes share one open handle per file, and image requests reuse a bounded, versioned archive index after checking access.
   - `GET /api/Reader/bookmark-image` serves bookmark positions by `seriesId` and original page numbers by `chapterId`.
   - `ReadingProfileController` resolves precedence: `Implicit` (per-series auto-profile unless `skipImplicit`) -> `User` (series) -> `User` (library) -> `Default`. `widthOverride: null` (`Off`) and integer `disableWidthOverride` breakpoints (`0, 768, 1280, 1440`) are valid.
   - User avatars (`UploadController` -> `ImageService` -> `ImageController`) are center-cropped to `400×400` PNG squares, return HTTP `404` when absent (expected frontend fallback icon trigger), and serve `Cache-Control: private, no-cache` + `ETag`.
6. **Realtime (`SignalRService`), Path Safety (`path-safety.ts`) & SSRF Guard (`safe-fetch.ts`):**
   - `/hubs/messages/negotiate?negotiateVersion=1` -> WebSocket or SSE using `\x1e` framing; filters outbound events by `hasAccessToLibrary` / `hasAccessToSeries`.
   - `resolveContainedPath` enforces lexical + `realpathSync` symlink containment; `isSafeArchiveEntryName` blocks Zip Slip; `fast-xml-parser` disables entity expansion (`processEntities: false`).
   - `fetchRemoteImageSafe()` (`server-nest/src/common/safe-fetch.ts`, used by Admin-only `POST /api/Upload/upload-by-url`) blocks private/loopback/link-local/metadata IPv4+IPv6, allows only ports `80`/`443`, and rejects `text/*`, `application/json`, `application/javascript`, `application/xml`, `application/xhtml`, and `image/svg`.
7. **Analytics & Popularity Metrics (`AnalyticsCollectorService`, `AnalyticsController`):**
   - Synchronous `O(1)` in-memory buffering (`30m` chapter-open dedupe, `5,000`-key buffer cap, `15s` + shutdown flush, FK-safe skip, `SchedulerService` retention cleanup that keeps permanent `SeriesMetricTotals` intact) — see [docs/features/analytics-and-metrics.md](docs/features/analytics-and-metrics.md).
   - `POST /api/Analytics/search-event` (`204`, ACL-checked `seriesId`) records only explicit Enter submits or series clicks.
8. **Catalog & Detail Contract Guards:**
   - `GET /api/Rating/overall-series` and `overall-chapter` return `RatingDto` (`averageScore` `0–100`, excluding current user).
   - `PersonController` uses resilient lookup (`PersonAlias`, `series-known-for`, `chapters-by-role`, returning `200 null` when absent). `ColorScapeController` and detail controllers (`Volume`, `Chapter`, `Collection`, `ReadingList`) guard `NaN`/non-positive IDs (`{ primary: '', secondary: '' }` / `404`).

---

## 6. Chunked Ingest & RFC 8252 + OIDC/PKCE Auth Contract

- **OIDC Discovery & Desktop Auth ([ingest-auth.controller.ts](server-nest/src/modules/ingest/ingest-auth.controller.ts), [ingest-auth.service.ts](server-nest/src/modules/ingest/ingest-auth.service.ts)):**
  - `GET /.well-known/openid-configuration`, `GET /.well-known/jwks.json`.
  - `authorization_endpoint`: `${issuer}/auth/cli-authorize` (Angular approval page). Allowed `client_id`: `comiread-cli`, `comiread-gui`. Only loopback `http://127.0.0.1:<1024-65535>/callback` + `response_type=code` + `code_challenge_method=S256` + `openid` scope are accepted.
  - `POST /api/ingest/auth/authorize` requires JWT + effective **`Upload`** role (`2m` auth code TTL).
  - `POST /api/ingest/auth/token` (and `/exchange` alias) issues `1h` JWT access token + RS256 signed `id_token` + `90d` rotating `RefreshToken` (`sid` tracked in DB). Also `POST /revoke` (RFC 7009), `GET /userinfo`, `GET /whoami`, `POST /logout`.
- **Ingest Endpoints & Limits ([ingest.controller.ts](server-nest/src/modules/ingest/ingest.controller.ts), [ingest.service.ts](server-nest/src/modules/ingest/ingest.service.ts), [ingest.guard.ts](server-nest/src/modules/ingest/ingest.guard.ts)):**
  - All `/api/ingest/*` routes use `IngestAuthGuard` (accepts timing-safe SHA-256 `x-ingest-key` or non-JWT Bearer matching `INGEST_API_KEY`, OR principal with `Upload` role).
  - Routes: `GET capabilities`, `GET libraries`, `POST sessions`, `GET sessions/:id`, `PUT sessions/:id/chunks/:index` (optional `x-chunk-sha256`), `POST sessions/:id/complete`, `DELETE sessions/:id`, `GET jobs/:jobId`.
  - Validation & caps: extensions `.cbz`, `.zip`, `.epub`, `.pdf`; session TTL `24h`; max archive entries `10,000`; max uncompressed `2 GiB`; max single entry `128 MiB`; magic-byte + SHA-256 checks. Hash-addressed CBZ commits run in the scan queue and retain rollback copies until the catalog confirms replacement. See the [ingest spec](docs/features/ingest-and-desktop-client.md).

---

## 7. Frontend (`UI/Web/`) & Branding System

- **Angular 22 Patterns ([UI/Web/src/main.ts](UI/Web/src/main.ts), [UI/Web/src/app/app-routing.module.ts](UI/Web/src/app/app-routing.module.ts)):**
  - Uses `provideZonelessChangeDetection()` — write reactive UI state with Angular `signal`/`computed`, `ChangeDetectionStrategy.OnPush`, and avoid relying on Zone.js monkey-patching.
  - Localization (`43` languages in `UI/Web/src/assets/langs/`, including `en.json` and `vi.json`): run `npm run cache-locale` before `ng build` or `ng serve`.
  - Interceptors (`UI/Web/src/app/_interceptors/`): `jwtInterceptor`, `clientInfoInterceptor`, `errorInterceptor` (handles 401 refresh; suppresses bogus error toast on initial unauthenticated redirect to `/login`; login splash uses `100dvh` overflow-clean layout).
  - Avatar cache busting (`ImageService`): appends `&v=` tracked in `localStorage['comiread-user-cover-versions']`.
  - **Public Landing Page `/` & Admin Customize UI (`/settings#admin-customize-ui`):** Lazy-loaded outside `authGuard` (authenticated users → `/home`), bilingual VI/EN, `noindex,nofollow`, backed by `ServerSettingKey` `49`/`51`/`52` (`50` legacy/unused) and 6 `api/{admin,public}/landing-{hero,carousel,shelf}` endpoints with shared Three.js backdrop (`hero` & `ambient` on 6 auth screens) and `ComiRead-Setup-0.4.2.exe` download card — see [docs/features/landing-and-customize-ui.md](docs/features/landing-and-customize-ui.md).
  - **Detail Resolvers & Reader Overlay:** All detail resolvers & `libraryAccessGuard` use `_resolvers/resolver-utils.ts` and Angular 22 `RedirectCommand` for invalid/null entities. `MangaReaderComponent` adds scaling-mode cycle & width-override popover controls in the bottom overlay bar (persisted to Reading Profile).
  - Landing load sequence: guest navigation skips Angular route preloading, hero content paints before ScrollTrigger and the WebGL scene initialize, and the featured carousel requests cover images on viewport entry. Signed-in navigation retains route preloading.
  - Catalog lists scope and paginate series in SQLite before loading progress and effective libraries. Library and All Series virtual grids fetch the next page near the end of loaded results. Dashboard rows and cards load near their viewports. Series cards use cached 160/320 px WebP covers.
  - Shared inline SVGs (from `iconify-cli`, no standalone icon asset files) are used for the landing language switcher and `src/app/nav/_components/nav-menu-icon/` (shared by desktop dropdown and mobile `NavLinkModalComponent`).
  - Settings & attribution: `preference-nav.component.ts` & `settings.component.html` expose `/settings#admin-original-project` to **all** authenticated users; `#admin-kavitaplus` redirects automatically.
- **Design & Branding ([DESIGN.md](DESIGN.md), [brand-kit/](brand-kit/)):**
  - Dark-first theme (`UI/Web/src/theme/themes/dark.scss`): `--bs-body-bg: #1f2020`, live body `#212529`, navbar `#000000`, primary emerald `#4ac694` (`#3B9E76`/`#338A67`/`#25624A`), secondary `#6c757d` / alt `#424c72`, ColorScape cover-derived ambient RGB variables.
  - Mascot Manga assets (`brand-kit/`, `24` entries in `brand-kit.json` `artifacts`; `27` files total): transparent master (`logo-transparent.png`), dark-surface variant (`logo-on-dark-transparent.png`), white-outlined sticker-rim (`logo-sticker-transparent.png`), circular white README badge (`logo-circle-white.png`), pure 9-path geometric vector `logo.svg`, adaptive `favicon.svg`, `favicon.ico`, `app-icon.ico` (`16..256`), cache-busted `?v=2` in `index.html`, `site.webmanifest` (`192`/`256`/`512`), navbar `28×28`, Swagger favicon.

---

## 8. Desktop Client (`client-desktop/`)

- **Build System:** CMake `>=3.21` + `Ninja` + MSYS2 UCRT64 (`client-desktop/CMakePresets.json` assumes `D:/Programs-ver-Later/msys64/ucrt64` unless updated). Static lib `comi_ingest_core` (zero GUI dependency) + `comiread-cli.exe` (`0.4.2`) + `comiread-gui.exe` (WIN32) + Qt Test (`test_comi_core`). Uses Windows native SChannel TLS (`qschannelbackend`; OpenSSL DLL explicitly pruned).
- **Security & Storage ([browser_auth.cpp](client-desktop/src/core/browser_auth.cpp), [config_store.cpp](client-desktop/src/core/config_store.cpp)):**
  - RFC 8252 + OIDC + PKCE (`S256`) loopback listener on `127.0.0.1:0`, non-loopback servers require HTTPS (`isSecureServerUrl`), cryptographic RS256 `id_token` + JWKS verification (`exp`/`iat`/`iss`/`aud`/`nonce`), OS credential storage in **Windows Credential Manager** (`ComiRead/Client/<profile>`, falling back to `QSettings` `ComiRead/ComiReadClient` on non-Windows).
  - **CRITICAL Win32 / MinGW Quirks:** (1) MinGW-w64 `wincred.h` defines legacy `CRED_MAX_CREDENTIAL_BLOB_SIZE = 512`, which silently truncated Admin OIDC tokens — `config_store.cpp` enforces `2560` bytes (`5 * 512`) and `ConfigStore::save()` returns `bool` + `errorOut`; (2) Qt `QFileInfo::canonicalFilePath()` does not resolve NTFS junctions (`mklink /J`) on Windows — `input_adapter.cpp` uses `CreateFileW(FILE_FLAG_BACKUP_SEMANTICS)` + `GetFinalPathNameByHandleW()` + `FILE_ATTRIBUTE_REPARSE_POINT`.
- **Input Modes & Folder Conventions ([input_adapter.cpp](client-desktop/src/core/input_adapter.cpp)):**
  - File inputs: `.cbz`, `.zip`, `.epub`, `.pdf`. Directory inputs (`auto | cbz | images | kannimy`): `kannimy` requires `series.json` (`kannimy-series/`), reads `output/<chapter>/[variant/]translated/`, parses underscore decimals (`chapter_12_5` → `12.5`), prefers `chapters/<ch>/chapter.json` `chapter_number` unless `--chapter` overrides, supports fail-closed `--chapter-dir <name>`, and enforces canonical containment on `cover_filename`, `chapter.json`, and `output/<chapter-dir>`.
- **CLI, GUI, Updater & Installer:**
  - `comiread-cli.exe` (`auth`, `capabilities`, `libraries`, `pack`, `upload`, `resume`, `config`, `update`) — see [client-desktop/README.md](client-desktop/README.md) as the SSOT for all flags, JSON shapes, `COMI_INGEST_KEY`, and exit codes `0..5`/`10` (do not duplicate the flag table here).
  - `comiread-gui.exe` (`main_window.cpp`): default server placeholder `https://comiread.yangyry.site`, login gate -> workspace, live library dropdown, drag-and-drop queue, folder auto-watch (`5s` debounce), tray with `forceQuit()`, status-bar version + `24h` background update check + pre-login/workspace update banners.
  - Self-updater (`app_updater.cpp`) & Inno Setup 6 (`scripts/installer/comi-read.iss`): GitHub Releases API (`codevcn/comi-read`) with `ETag`/TTL cache, HTTPS host allowlist, mandatory `SHA-256` from `assets[].digest`, `installed | portable | dev` detection, UAC elevation, detached `/RELAUNCHGUI=1` relaunch; `ComiRead-Setup-0.4.2.exe` (`onedir`, per-user default, duplicate-safe `PATH`, preserves credentials).

---

## 9. Canonical Commands, Verification & Operations

```powershell
# Local Windows dev runner (repo root; non-watch nest start, press r/q)
.\dev.cmd

# Backend typecheck, build & tests (cwd: server-nest/)
npm run typecheck
npm run build
npx jest --config jest.config.cjs --runInBand
npm run test:unit        # test/unit/core.spec.ts
npm run test:contract    # test/contract/manifest-audit.spec.ts
npm run test:e2e         # test/e2e/{comi-read,community-libraries,ingest,landing-carousel,library-series,rbac-registration-upload,scanner-consistency}.e2e.spec.ts
npm run migration:show

# Angular production bundle & hot-reload dev proxy (cwd: UI/Web/)
npm run cache-locale
npx ng build --configuration production
npm run start-proxy      # proxies /api, /hubs, /oidc to http://localhost:5000

# Windows desktop client build, ctest & packaging (PowerShell, repo root)
.\scripts\package-client-win.ps1                    # outputs dist/comi-read-client/ (~83 MB)
.\scripts\package-client-win.ps1 -BuildInstaller    # also builds dist/installer/ComiRead-Setup-0.4.2.exe
.\scripts\package-client-win.ps1 -SkipBuild -BuildInstaller

# VPS deploy & rollback (PowerShell, repo root; PM2 app 'comi-read' + Nginx + Certbot)
# Precedence: CLI flags -> process env (COMI_VPS_*) -> gitignored root .env (required even for -DryRun)
.\scripts\deploy-vps.ps1
.\scripts\deploy-vps.ps1 -SkipBuild
.\scripts\deploy-vps.ps1 -Rollback
.\scripts\deploy-vps.ps1 -DryRun
.\scripts\deploy-vps.ps1 -VpsHost <host> -VpsUser <user> -KeyPath <path-to-pem>

# Legacy Kavita DB migration (cwd: server-nest/, ALWAYS use a copy)
npm run migrate:kavita -- --source ./kavita-copy.db --target ./config/comi-read.db --dry-run
```

- **Production / VPS Ops Notes (`deploy/vps/`):** Public production domain is `https://comiread.yangyry.site` (no host IP/SSH key committed). PM2 (`ecosystem.config.cjs`) runs `/opt/node22/bin/node` (`max_memory_restart: '512M'`) with host-only `.env` (`0600`), health-checks `GET http://127.0.0.1:5000/api/Health` -> `Ok`, keeps `3` releases, and leaves any co-hosted services (e.g. separate PM2 apps on other ports) untouched. Nginx (`nginx-comi-read.conf.template`) disables buffering (`proxy_request_buffering off`, `client_max_body_size 32m`, `300s` timeouts) on `/api/ingest/` and upgrades WebSockets (`3600s`) on `/hubs/`. Always hard-refresh open browser tabs after deploying new hashed Angular bundles.
- **Verification Limits:** Local dev hosts without `.NET SDK` or `Docker` cannot execute a live upstream `.NET` differential oracle or container build (`compose.yaml` / `server-nest/Dockerfile`) — report those gaps explicitly. Test suites: `9` Jest spec files (`server-nest/test/`) and `test_comi_core` Qt Test (`client-desktop/tests/test_core.cpp`); see [CHANGELOG.md](CHANGELOG.md) or run them directly for current counts.

---

## 10. Architectural Decisions & Active Backlog

- **Accepted ADRs ([docs/decisions/](docs/decisions/README.md)):**
  - **ADR-0001:** NestJS 11 + TypeORM + SQLite (WAL) port, zero .NET runtime, explicit migrations, `allowOutboundTelemetryDefault: false`.
  - **ADR-0002:** Strict ASP.NET Core SignalR JSON Protocol v1 gateway (`/hubs/messages`) rather than rewriting frontend to Socket.IO.
  - **ADR-0003:** In-process `ingest` module (VPS RAM efficiency) + decoupled C++20 Qt 6 + vendored `miniz` desktop core/CLI/GUI.
  - **ADR-0004:** RFC 8252 browser login + OIDC (`id_token` RS256) + PKCE (`S256`) + Windows Credential Manager (`ComiRead/Client/<profile>`).
  - **ADR-0005:** DB-backed `RoleInclusions` DAG, `Assign` anti-escalation, public registration, invite removal, isolated multi-tenant personal libraries (`max 5`).
  - **ADR-0006:** Scanner consistency fixes, atomic SQLite scan lease (`JobQueueItem` outcome/follow-up), dynamic `TaskScan`, and single-pass `ArchiveService.inspectArchive()`.
  - **ADR-0007:** [Recoverable library media deletion through the scan queue](docs/decisions/0007-recoverable-media-deletion.md).
- **Active Backlog ([docs/roadmap.md](docs/roadmap.md), aligned with [docs/VISION.md](docs/VISION.md)):**
  - *Phase 1 (Community & VPS):* `CR-12` Per-user storage/file quotas + disk alerts (`CR-13` public landing page `/` shipped).
  - *Phase 2 (Publishing & CLI):* `CR-14` Personal → Community promotion & trusted uploader grants · `CR-08` Optimize `comiread-cli.exe` & `comiread-gui.exe` · `CR-15` Lightweight Web Upload UI.
  - *Phase 3 (Hardening):* `CR-09` Standardized test suite · `CR-10` Optimize `ScannerService` (initial pass shipped in `ADR-0006` + `benchmark-scanner.ts`; confirm remaining scope in roadmap) · `CR-04` Load benchmark (20k pages) · `CR-03` Docker smoke test · `CR-06` `brand-kit/brand-guide.pdf` alignment · `CR-07` `Giới thiệu Kavita` vs. `About Kavita` label.
  - *Parked:* `CR-02` Live `.NET` differential parity (Kavita v0.9.2.2 frozen as baseline) · `CR-05` Optional external SaaS/IdP verification.

---

## Further Reading (Read On-Demand Only)

- Product vision & roadmap: [docs/VISION.md](docs/VISION.md) · [docs/roadmap.md](docs/roadmap.md)
- Feature specs: [docs/features/analytics-and-metrics.md](docs/features/analytics-and-metrics.md) · [auth-rbac-registration.md](docs/features/auth-rbac-registration.md) · [libraries-scanner-reader.md](docs/features/libraries-scanner-reader.md) · [ingest-and-desktop-client.md](docs/features/ingest-and-desktop-client.md) · [branding-and-attribution.md](docs/features/branding-and-attribution.md) · [landing-and-customize-ui.md](docs/features/landing-and-customize-ui.md)
- Detailed architecture, UI tokens, ops & history: [docs/README.md](docs/README.md) · [docs/specs/architecture.md](docs/specs/architecture.md) · [docs/specs/external-services.md](docs/specs/external-services.md) · [DESIGN.md](DESIGN.md) · [docs/guides/local-development.md](docs/guides/local-development.md) · [docs/guides/deployment-and-ops.md](docs/guides/deployment-and-ops.md) · [CHANGELOG.md](CHANGELOG.md)

---

## Editing `PROJECT_CONTEXT.md`

Follow [docs/guides/documentation-map.md](docs/guides/documentation-map.md) for the full Change-Type → SSOT map and anti-bloat rules. Key rules for **this file**: **replace, do not append**; keep only durable context (move details to SSOT docs and link); refresh the Baseline snapshot; verify counts directly via `node scripts/check-doc-drift.js`; never record secrets, host IPs, or credentials.
