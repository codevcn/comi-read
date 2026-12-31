# Privacy Policy & Data Handling

**Comi Read** is a self-hosted platform: operators control where data is stored and which optional external services are enabled.

## Data Stored by Default (Local to the Server)

- **User accounts:** Username, email (optional/operator-managed), PBKDF2 password hash, roles, reading preferences, avatars (`<configDir>/covers/`), API AuthKeys, and reading progress/bookmarks/ratings/reviews/annotations inside SQLite (`<configDir>/comi-read.db`).
- **Internal usage rollups (local only):** Aggregated per-series daily counters (`SeriesDailyMetric`), permanent lifetime totals (`SeriesMetricTotals`), short-lived daily unique reader sets (`SeriesReaderDay`, pruned after `90` days by default), and anonymous submitted/clicked search terms (`SearchTermDailyMetric`, no `appUserId` stored, pruned after `90` days by default). Daily per-series rows are pruned after `365` days by default without reducing lifetime totals. See [docs/features/analytics-and-metrics.md](docs/features/analytics-and-metrics.md).
- **Library media:** Comics, manga, books, EPUBs, PDFs, and generated cover/thumbnail caches inside configured library roots and `<configDir>/cache/`.
- **Ingest staging:** Temporary chunked upload files under `<configDir>/staging/` (sessions expire after 24 hours).
- **Desktop client (`comiread-cli` / `comiread-gui`):** Stores server URL and non-secret profile preferences via `QSettings` (`ComiRead/ComiReadClient`), and stores auth tokens in **Windows Credential Manager** on Windows (`ComiRead/Client/<profile>`).
- **Web browser local state:** Stores session/auth state, UI language/theme preferences, and avatar cache-busting version counters (`localStorage['comiread-user-cover-versions']`).

## Telemetry & Outbound Network Behavior

- **Outbound telemetry is disabled by default:** `AllowStatCollection` defaults to `false` (`allowOutboundTelemetryDefault: false` in `server-nest/src/config/app-config.ts`).
- **No phone-home licensing checks:** Comi Read does not send user credentials, reading history, or library catalogs to third-party services unless an operator explicitly configures optional integrations.
- **Bot indexing disabled:** The server emits `X-Robots-Tag: noindex,nofollow` and `<meta name="robots" content="noindex,nofollow">`.

## Optional External Connections

See [docs/specs/external-services.md](docs/specs/external-services.md) for exact endpoints, credentials, and outbound payloads when optional OIDC, SMTP, or upstream metadata/scrobbling providers are configured by an operator.
