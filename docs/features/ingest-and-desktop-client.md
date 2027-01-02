# Ingest Pipeline & Desktop Client (`comiread-cli` / `comiread-gui`)

> **Applies to:** `server-nest/src/modules/ingest/`, `UI/Web/src/app/registration/_components/cli-authorize/`, and `client-desktop/`
> **Related ADRs:** [ADR-0003](../decisions/0003-ingest-module-and-qt6-client.md), [ADR-0004](../decisions/0004-oidc-pkce-desktop-auth.md)

## 1. Behavior & User Experience

- For `<sha256>/<sha256>.cbz` uploads with ComicInfo metadata, the scan queue installs the verified file and replaces managed archives for the exact library, series, volume, and chapter number. Chapter digits after the decimal point are significant. A different digest without `--overwrite` returns HTTP 409 at completion, when ComicInfo is available. An installed file with the same digest remains an idempotent duplicate. Wait for the returned job before reading the replacement. Old files are quarantined until the catalog confirms one archive, with a rollback journal in the staging session. See [repairing existing duplicate archives](../guides/deployment-and-ops.md#repairing-duplicate-ingest-chapters).

- **Server-side chunked ingest:** Accepts `.cbz`, `.zip`, `.epub`, and `.pdf` uploads via resumable chunked sessions, writes into `<ingestStagingDir>/<uploadId>`, verifies per-chunk and full-file SHA-256 checksums, validates magic bytes and archive safety limits, moves verified files atomically into the target library folder, and queues a scan job.
- **Browser login for CLI & GUI (RFC 8252 + OIDC + PKCE):**
  - Users run `comiread-cli auth login` or click login inside `comiread-gui.exe`.
  - The app starts a loopback HTTP callback on an ephemeral port, opens the OS default browser to the web approval screen (`/cli-authorize`), completes PKCE (`S256`) code exchange, verifies RS256 `id_token`, and persists tokens in **Windows Credential Manager**.
  - Headless automation can alternatively authenticate against `/api/ingest/*` using the scoped `INGEST_API_KEY` env var.
  - **Desktop client (`client-desktop/`, unified SemVer `0.4.2`):**
    - Single version source of truth in `client-desktop/CMakeLists.txt` (`COMIREAD_CLIENT_VERSION`, `COMIREAD_UPDATE_REPO="codevcn/comi-read"`, and Win32 `VERSIONINFO` via `client-desktop/cmake/app.rc.in` embedded into both executables).
    - Shared static library `comi_ingest_core` (Qt 6 `Core` + `Network` + vendored `miniz`; zero GUI dependency) supports natural sorting, `ComicInfo.xml` generation, CBZ packing, SHA-256 hashing, input adapters (`auto | cbz | images | kannimy` — supporting underscore decimal chapter names like `chapter_12_5` → `12.5`, `chapters/<ch>/chapter.json` `chapter_number` precedence, `--chapter-dir` single-chapter filtering in `kannimy` mode, and fail-closed containment checks for `cover_filename`, `chapter.json`, and `output/<chapter-dir>`), chunked uploads, resume, and built-in GitHub Releases self-update (`app_updater.{hpp,cpp}` with `ETag`/TTL cache in INI `[updates]`, strict HTTPS host allowlist across manual redirects, mandatory `SHA-256` verification from `assets[].digest`, `installed | portable | dev` detection, UAC elevation via `runas`, and detached Inno Setup launcher).
    - **`comiread-cli.exe`:** Commands `auth` (`login | status | logout`), `capabilities`, `libraries`, `pack`, `upload`, `resume`, `config` (`set | show | clear`), and `update` (`--check`, `--yes`, `--download-only`, `--to`, `--include-prerelease`, `--no-cache`, `--interactive`, `--close-gui`, `--keep-installer`, `--exit-code`), with `--chapter`, `--chapter-dir`, `--variant`, `--json`, `--dry-run`, `--wait-scan`, `--overwrite`, `--no-browser`, and `--profile`. `--help` documents `COMI_INGEST_KEY`, input modes, chapter flags, URL security rules, update notes, and exit codes `0..5`/`10` (generic `https://your-server.example` placeholder in error hints).
    - **`comiread-gui.exe`:** Qt 6 Widgets desktop shell with dark Comi Read styling, drag-and-drop uploads, target library selector (fetched live from server), optional folder auto-watch (5s debounce), system tray menu, clean exit (`forceQuit`), bottom-right status-bar version label (`v<COMIREAD_CLIENT_VERSION>`) + **Kiểm tra cập nhật** button (`24h` silent background check on startup + manual uncached check), and pre-login/workspace update banners (**Cập nhật ngay** shown only when an update is available, with download progress bar, cancel support, SHA-256 verification, and `/RELAUNCHGUI=1` auto-relaunch).
    - **Windows installer (`scripts/installer/comi-read.iss`):** Inno Setup 6 (`onedir`, shared Qt 6/MinGW/ICU DLLs, `ComiRead-Setup-0.4.2.exe`). Installs both CLI & GUI plus `README.md` (AI-agent and human CLI reference), defaults to per-user install (`%LOCALAPPDATA%\Programs\Comi Read`) with optional all-users elevation, adds `{app}` to `HKCU`/`HKLM` `Path` (`REG_EXPAND_SZ`, duplicate-safe, `WM_SETTINGCHANGE` broadcast) by default, removes the exact `Path` segment on uninstall, preserves Windows Credential Manager tokens and INI config across upgrades/uninstall, supports optional `/RELAUNCHGUI=1` silent relaunch for GUI self-updates, and requires opening a new terminal/AI agent session for updated `PATH` visibility.

## 2. Contracts, Configuration & Constraints

- **Ingest API (`/api/ingest/*`, guarded by `IngestAuthGuard`):**
  - `GET /api/ingest/capabilities`
  - `GET /api/ingest/libraries`
  - `POST /api/ingest/sessions`
  - `GET /api/ingest/sessions/:id`
  - `PUT /api/ingest/sessions/:id/chunks/:index` (optional `x-chunk-sha256` header)
  - `POST /api/ingest/sessions/:id/complete`
  - `DELETE /api/ingest/sessions/:id`
  - `GET /api/ingest/jobs/:jobId`
- **OIDC / Ingest Auth API:**
  - `GET /.well-known/openid-configuration`, `GET /.well-known/jwks.json`
  - `POST /api/ingest/auth/authorize` (requires `Upload` role)
  - `POST /api/ingest/auth/token` (and `/exchange` alias), `POST /api/ingest/auth/revoke`
  - `GET /api/ingest/auth/userinfo`, `GET /api/ingest/auth/whoami`, `POST /api/ingest/auth/logout`
- **Hard safety limits (`ingest.service.ts` & `app-config.ts`):**
  - Allowed extensions: `.cbz`, `.zip`, `.epub`, `.pdf`
  - Session TTL: `24h`
  - Max archive entries: `10,000`
  - Max uncompressed archive size: `2 GiB`; max single entry: `128 MiB`
  - Env-configurable defaults: `INGEST_MIN_FREE_BYTES` (`3 GiB`), `INGEST_MAX_CHUNK_BYTES` (`25 MiB`), `INGEST_MAX_FILE_BYTES` (`512 MiB`), `COMI_INGEST_STAGING_DIR`, `INGEST_API_KEY`, `PUBLIC_URL`.
- **Reverse proxy:** Nginx disables request buffering (`proxy_request_buffering off`) on `/api/ingest/` with `client_max_body_size 32m` and `300s` read/send timeouts.

## 3. Key Source Files

- `server-nest/src/modules/ingest/{ingest,ingest-auth}.{controller,service}.ts`
- `server-nest/src/modules/ingest/ingest.guard.ts`
- `UI/Web/src/app/registration/_components/cli-authorize/`
- `client-desktop/CMakeLists.txt`
- `client-desktop/cmake/app.rc.in`
- `client-desktop/README.md`
- `client-desktop/src/core/`
- `client-desktop/src/cli/main.cpp`
- `client-desktop/src/gui/{main,main_window,settings_dialog,tray_controller}.cpp`
- `client-desktop/tests/test_core.cpp`
- `server-nest/test/e2e/ingest.e2e.spec.ts`
- `scripts/installer/comi-read.iss`
- `scripts/package-client-win.ps1`
