# System Architecture

> **Applies to:** Comi Read (`server-nest`, `UI/Web`, `client-desktop`, `deploy/vps`)
> **Related ADRs:** [ADR-0001](../decisions/0001-nestjs-typeorm-sqlite-port.md) – [ADR-0006](../decisions/0006-scanner-consistency-and-sqlite-scan-lease.md)

## 1. High-Level Topology

```text
Browser (Angular 22 SPA) ──── HTTPS / WSS ────┐
Desktop CLI / GUI (Qt 6) ──── HTTPS / PKCE ───┼──► Nginx Reverse Proxy (TLS, /hubs WS, /api/ingest unbuffered)
OPDS / KOReader / Kobo   ──── HTTPS / Key  ───┘          │
                                                         ▼
                                            server-nest (NestJS 11, port 5000)
                                            ├── REST API + Swagger (opt-in)
                                            ├── SignalR JSON v1 Gateway (/hubs/messages)
                                            ├── Ingest + OIDC/PKCE (/.well-known, /api/ingest/*)
                                            ├── Static SPA (UI/Web/dist/browser)
                                            ├── JobQueueService + Cron + chokidar watcher
                                            └── Optional separate worker (dist/worker.js)
                                                         │
                                     ┌───────────────────┴───────────────────┐
                                     ▼                                       ▼
                         SQLite (WAL, better-sqlite3)              Local Filesystem
                         <configDir>/comi-read.db         <librariesRoot>, covers, staging, backups
```

## 2. Backend Module Layout (`server-nest/src/`)

- **Feature modules (`modules/`):** `admin`, `analytics`, `auth`, `catalog`, `health`, `ingest`, `integrations`, `library`, `reader`, `scanner`, `scheduler`.
- **Infrastructure (`infrastructure/`):**
  - `database/` — TypeORM entities, `database.module.ts` (`synchronize: false`, `migrationsTransactionMode: 'each'`), and explicit migrations (`1700000000001-InitialSchema.ts`, `1700000000002-RoleHierarchyAndLibraryOwner.ts`, `1700000000003-LibraryIsShared.ts`, `1700000000004-AnalyticsMetrics.ts`, `1700000000005-LibrarySeries.ts`, `1700000000006-JobQueueOutcomeAndScanIndexes.ts`).
  - `media/` — `sharp`, `yauzl`, `node-unrar-js`, `tar`, `pdf-lib`, `fast-xml-parser`, `archiver`.
  - `queue/` — Durable SQLite `JobQueueService`.
  - `realtime/` — Strict ASP.NET Core SignalR JSON Protocol v1 gateway.
  - `storage/` — Path containment, symlink checks, and filesystem helpers.
- **API reference baseline:** Immutable upstream snapshot in `contracts/upstream/openapi.json` and `contracts/upstream/parity-manifest.json`. Runtime Swagger (when `ENABLE_SWAGGER=true`) serves live OpenAPI docs at `/swagger`.
- `GET /api/Reader/bookmark-image` supports chapter-relative lookup with `chapterId` and `page`, and bookmark-list lookup with `seriesId` and a zero-based bookmark index in `page`. Series-based lookup checks series access and selects only the caller's bookmarks.

## 3. Environment Variables (`server-nest/src/config/app-config.ts`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | Runtime mode (`production` enables `trust proxy`) |
| `PORT` | `5000` | HTTP listen port |
| `IP_ADDRESSES` | `0.0.0.0` | Listen bind address |
| `BASE_URL` | `/` | Optional sub-path prefix |
| `PUBLIC_URL` / `OIDC_ISSUER` | *(unset)* | Canonical public origin for OIDC discovery/issuer |
| `COMI_CONFIG_DIR` | `./config` | Persistent config, DB, covers, cache, backups, logs, staging |
| `COMI_DB_PATH` | `<configDir>/comi-read.db` | SQLite database file path |
| `COMI_WWWROOT_DIR` | `../UI/Web/dist/browser` | Built Angular SPA static root |
| `COMI_LIBRARIES_ROOT` | `<configDir>/libraries` | Root directory for managed/personal libraries |
| `COMI_INGEST_STAGING_DIR` | `<configDir>/staging` | Temporary chunked upload staging directory |
| `JWT_SECRET` | auto (`<configDir>/.jwt-secret`) | JWT signing secret (`>=32` chars if env-provided) |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_DAYS` | `7d` / `7` | Web JWT access TTL and refresh window |
| `INGEST_API_KEY` | *(unset)* | Optional scoped key valid solely for `/api/ingest/*` |
| `INGEST_MIN_FREE_BYTES` | `3221225472` (`3 GiB`) | Disk free-space floor before accepting uploads |
| `INGEST_MAX_CHUNK_BYTES` | `26214400` (`25 MiB`) | Max chunk body size |
| `INGEST_MAX_FILE_BYTES` | `536870912` (`512 MiB`) | Max single uploaded file size |
| `ENABLE_SWAGGER` | `false` | Enables `/swagger` OpenAPI UI |
| `ALLOW_IFRAMING` | `false` | Disables `frame-ancestors 'none'` / `sameorigin` when `true` |
| `CACHE_SIZE_MB` | `75` | Cache configuration hint |
| `LOG_LEVEL` | `Information` | Server logging verbosity |
| `OIDC_AUTHORITY` / `OIDC_CLIENT_ID` / `OIDC_SECRET` | *(empty)* | Optional external upstream OIDC client login |
| `REDIS_URL` | *(unset)* | Reserved optional config slot |
| `COMI_QUEUE_WORKERS` | `true` | Enables background `JobQueueService` polling in the HTTP process (set `false` on API when running a dedicated `dist/worker.js`) |
| `ANALYTICS_DAILY_RETENTION_DAYS` | `365` | Days to retain `SeriesDailyMetric` rows |
| `ANALYTICS_READER_DAY_RETENTION_DAYS` | `90` | Days to retain `SeriesReaderDay` rows |
| `ANALYTICS_SEARCH_RETENTION_DAYS` | `90` | Days to retain `SearchTermDailyMetric` rows |
| `ANALYTICS_FLUSH_INTERVAL_MS` | `15000` | Interval between buffered analytics SQLite flushes |
| `ANALYTICS_VIEW_DEDUPE_MS` | `1800000` | Per-`(userId, seriesId)` chapter-open view dedupe window |
| `ANALYTICS_MAX_BUFFER_KEYS` | `5000` | Hard cap on in-memory analytics buffer keys |
| `ANALYTICS_MAX_VIEW_DEDUPE_KEYS` | `10000` | Hard cap on in-memory view dedupe entries |

## 4. Persistent Runtime Layout (`<configDir>`)

```text
<configDir>/
├── comi-read.db       # SQLite database (WAL)
├── .jwt-secret        # Auto-generated JWT secret (mode 0600, if JWT_SECRET unset)
├── covers/            # Series/chapter covers and 400x400 user avatars
├── bookmarks/         # Saved reader bookmark images
├── cache/             # Runtime image/media cache, including series-covers/ WebP variants
├── backups/           # Online WAL-safe SQLite backups
├── temp/              # Temporary processing files
├── logs/              # Application & PM2 logs
├── themes/            # Custom operator CSS themes
├── fonts/             # Custom EPUB fonts
├── staging/           # Active chunked ingest sessions (24h TTL)
└── libraries/         # Default root; personal libraries under users/<userId>/<slug>
```
