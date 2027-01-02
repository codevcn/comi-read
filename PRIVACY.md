# Privacy Policy & Data Handling

**Comi Read** is a self-hosted platform: operators control where data is stored and which optional external services are enabled.

## Data Stored by Default (Local to the Server)

- **User accounts:** Username, email (optional/operator-managed), PBKDF2 password hash, roles, reading preferences, avatars (`<configDir>/covers/`), API AuthKeys, and reading progress/bookmarks/ratings/reviews/annotations inside SQLite (`<configDir>/comi-read.db`).
- **Internal usage rollups (local only):** Aggregated per-series daily counters (`SeriesDailyMetric`), permanent lifetime totals (`SeriesMetricTotals`), short-lived daily unique reader sets (`SeriesReaderDay`, pruned after `90` days by default), and anonymous submitted/clicked search terms (`SearchTermDailyMetric`, no `appUserId` stored, pruned after `90` days by default). Daily per-series rows are pruned after `365` days by default without reducing lifetime totals. See [docs/features/analytics-and-metrics.md](docs/features/analytics-and-metrics.md).
- **Library media:** Comics, manga, books, EPUBs, PDFs, and generated cover/thumbnail caches inside configured library roots and `<configDir>/cache/`.
- **Deleted library media:** Files moved to the server trash stay under `.comiread-trash/` in the library root until an operator clears them. Incomplete operations can retain local move journals under `<configDir>/catalog-deletion/`.
- **Ingest staging:** Temporary chunked upload files under `<configDir>/staging/` expire after 24 hours. Active replacement jobs and recovery journals are retained until the job or operator can finish recovery. Previous chapter archives may remain as local rollback copies during this period.
- **Desktop client (`comiread-cli` / `comiread-gui`):** Stores server URL and non-secret profile preferences via `QSettings` (`ComiRead/ComiReadClient`), and stores auth tokens in **Windows Credential Manager** on Windows (`ComiRead/Client/<profile>`).
- **Web browser local state:** Stores session/auth state, UI language/theme preferences, and avatar cache-busting version counters (`localStorage['comiread-user-cover-versions']`).

## Telemetry & Outbound Network Behavior

- **Outbound telemetry is disabled by default:** `AllowStatCollection` defaults to `false` (`allowOutboundTelemetryDefault: false` in `server-nest/src/config/app-config.ts`).
- **No phone-home licensing checks:** Comi Read does not send user credentials, reading history, or library catalogs to third-party services unless an operator explicitly configures optional integrations.
- **Bot indexing disabled:** The server emits `X-Robots-Tag: noindex,nofollow` and `<meta name="robots" content="noindex,nofollow">`.
- **Curated landing showcase (optional, Admin-controlled):** Under **Settings → Administrator → Customize UI**, Admins control what appears publicly on `/`: the Hero continue-reading slot (`/api/public/landing-hero`, max `3` system/admin series exposing cover, title, format, and page count; defaults to 3 showcase titles when unconfigured and falls back to bundled artwork if absent), the curved carousel (`/api/public/landing-carousel`, max `20` system/admin series exposing cover, title, and format), and the 3D most-viewed bookshelf (`/api/public/landing-shelf`, auto-ranked from `isShared = true` community libraries with views > 0 only, omitting raw view counts publicly, exposing cover, title, author, short sanitized synopsis max `320` chars, up to `4` genres, page count, and cover colors; configurable `7d`/`30d`/`all`, limit `1–10`, and optional `17+/18+` hide toggle defaulting to off). All 3 slots use separate cover allowlists and `noindex`; see [docs/features/landing-and-customize-ui.md](docs/features/landing-and-customize-ui.md). All chapters, reading history, and member personal libraries remain strictly behind authentication.

## Optional External Connections

See [docs/specs/external-services.md](docs/specs/external-services.md) for exact endpoints, credentials, and outbound payloads when optional OIDC, SMTP, or upstream metadata/scrobbling providers are configured by an operator.
