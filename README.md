<p align="center">
  <img alt="Comi Read Mascot Manga logo" src="./brand-kit/logos/logo-circle-white.png" width="120">
</p>

<h1 align="center">Comi Read</h1>

<p align="center">
  Self-hosted digital manga, comic, light novel, EPUB, and PDF reading platform.<br>
  Standalone <strong>NestJS / TypeScript</strong> backend · <strong>Angular 22</strong> web UI · <strong>C++ Qt 6 + miniz</strong> desktop uploader
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#desktop-client">Desktop Client</a> ·
  <a href="#deployment-and-migration">Deployment</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="LICENSE">License (GPL-3.0)</a>
</p>

---

**Comi Read** replaces the ASP.NET Core / C# Kavita backend (pinned baseline **v0.9.2.2**, commit `7acdd6beb24dac96c775f9f88b48868234e19efe`) with a standalone **Node.js / NestJS 11** server requiring **zero .NET runtime**. It serves an Angular 22 web client and adds multi-tenant personal libraries, a dynamic DB-backed RBAC hierarchy, public self-registration, a chunked upload ingest pipeline, and a decoupled Windows CLI/GUI uploader authenticated via RFC 8252 + OIDC + PKCE (`S256`).

## Highlights

- **Standalone Reading Server:** Supports `Manga`, `Comic`, `ComicVine`, `Image`, `Book`, and `LightNovel` libraries across CBZ/ZIP, CBR/RAR (pure WASM), CBT/tar, raw images, sanitized EPUB, and HTTP Range `206` PDF streaming, plus OPDS, KOReader, Tachiyomi, and Kobo routes.
- **Realtime Compatibility:** Strict ASP.NET Core **SignalR JSON Protocol v1** gateway (`/hubs/messages/negotiate`, WebSocket + SSE fallback) powering live updates in `@microsoft/signalr`.
- **RBAC Hierarchy & Self-Registration:** Database-backed `RoleInclusions` graph (`13` roles including `User`, `Library`, `Upload`, and `Assign`), cycle-safe BFS expansion, toggleable `AllowPublicRegistration`, and `Assign` anti-escalation.
- **Isolated Personal Libraries:** Non-admin users with `Library` can manage up to `5` personal libraries strictly isolated under `<librariesRoot>/users/<userId>/<slug>`, with directories created automatically on save.
- **Chunked Ingest & Desktop Client:** In-process `/api/ingest/*` upload pipeline (SHA-256 verification, magic-byte validation, Zip Slip and archive-size guards) paired with `comiread-cli.exe` and `comiread-gui.exe` storing tokens in Windows Credential Manager.
- **Privacy by Default:** Outbound telemetry (`AllowStatCollection`) defaults to `false`, `X-Robots-Tag: noindex,nofollow` is enabled, and external integrations report unconfigured status honestly instead of spoofing entitlements.

For full capability specs, see [docs/features/](docs/README.md#feature-specifications-docsfeatures).

## Repository Layout

```text
comi-read/
├── server-nest/          # NestJS 11 backend, worker entrypoint & Jest tests (package version: 0.9.2-2)
├── UI/Web/               # Angular 22 web client (local notes: UI/Web/README.md)
├── client-desktop/       # C++20 Qt 6 + vendored miniz core, CLI & GUI (unified SemVer: 0.4.2; client-desktop/README.md)
├── brand-kit/            # Mascot Manga master logo, SVGs, favicons & ICOs (brand-kit/README.md)
├── contracts/upstream/   # Immutable Kavita v0.9.2.2 OpenAPI snapshot & parity manifest
├── deploy/vps/           # PM2 ecosystem, Nginx reverse-proxy template & VPS setup script
├── scripts/              # dev-runner.js, deploy-vps.ps1 & package-client-win.ps1
├── docs/                 # Living specs, ADRs, guides, roadmap & historical archive
├── DESIGN.md             # Web UI design system documentation
├── compose.yaml          # Docker Compose definition (API + optional worker profile)
├── dev.cmd               # Windows non-watch local launcher
└── upstream/Kavita/      # Immutable upstream Kavita reference clone (read-only)
```

## Quick Start

### Prerequisites

- **Node.js `>=22.0.0`** (declared in `server-nest/package.json`) and **npm**. No .NET SDK, Docker, or Redis is required for standalone local execution.
- **Windows desktop client (optional):** MSYS2 UCRT64 toolchain (`cmake`, `ninja`, `gcc`/`g++`, `windres`, `qt6-base`, `qt6-tools`, `windeployqt6`).

### 1. Build & Run Locally (Backend + Built Web UI)

First build the Angular SPA once (so `server-nest` can serve `UI/Web/dist/browser` on `http://localhost:5000`), then build and start the backend:

**Bash / PowerShell:**

```bash
# Terminal 1 — build static web UI (cwd: UI/Web)
cd UI/Web
npm ci
npm run cache-locale
npx ng build --configuration production

# Build & run backend (cwd: server-nest)
cd ../server-nest
npm ci
npm run build
npm start
```

Server listens on `http://localhost:5000` by default. `GET /api/Health` returns plain text `Ok`.

**Windows shortcut (non-watch dev runner):**

```powershell
# cwd: repo root
.\dev.cmd
```

Runs `npm run dev` (`nest start`, without `--watch`) inside `server-nest/`. Press **`r`** to restart after edits, or **`q` / `Ctrl+C`** to stop.

### 2. Optional Angular Hot-Reload Dev Server

```bash
# Terminal 2 (cwd: UI/Web, while backend runs on port 5000)
cd UI/Web
npm run start-proxy
```

Proxies `/api` and `/hubs` to `http://localhost:5000`.

### 3. Essential Configuration

Most settings work out of the box with zero `.env` file (`JWT_SECRET` auto-generates at `<configDir>/.jwt-secret` with mode `0600`). Common overrides:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `5000` | HTTP listen port |
| `PUBLIC_URL` | *(unset)* | Canonical public origin for OIDC discovery/issuer |
| `COMI_CONFIG_DIR` | `./config` | Persistent DB (`comi-read.db`), covers, cache, backups, logs & staging |
| `COMI_LIBRARIES_ROOT` | `<configDir>/libraries` | Root directory for managed and personal libraries |
| `INGEST_API_KEY` | *(unset)* | Optional key scoped strictly to `/api/ingest/*` for headless automation |
| `ENABLE_SWAGGER` | `false` | Enables Swagger OpenAPI UI at `/swagger` when `true` |

See the complete environment variable table in [docs/specs/architecture.md](docs/specs/architecture.md) and optional external integrations in [docs/specs/external-services.md](docs/specs/external-services.md).

## Desktop Client

`client-desktop/` compiles a shared headless core (`comi_ingest_core`) plus two Windows executables with embedded Mascot Manga icons:

- **`comiread-cli.exe`:** Scriptable CLI supporting `auth` (`login | status | logout`), `capabilities`, `libraries`, `pack`, `upload`, `resume`, `config` (`set | show | clear`), and `update` (GitHub Releases + SHA-256 check/download/silent upgrade), with `--json`, `--dry-run`, `--wait-scan`, `--overwrite`, and `--no-browser`.
- **`comiread-gui.exe`:** Qt 6 Widgets app featuring browser login, drag-and-drop uploads, live target library selector, folder auto-watch, system tray controls, bottom-right version badge, and built-in GitHub Releases updater (silent `24h` check + manual button + pre-login update banner).

Build and package (PowerShell, repo root):

```powershell
# Portable onedir folder -> dist/comi-read-client/
.\scripts\package-client-win.ps1

# Single Inno Setup 6 Windows installer -> dist/installer/ComiRead-Setup-0.4.2.exe
.\scripts\package-client-win.ps1 -BuildInstaller
```

Outputs `dist/comi-read-client/` (binaries, Qt/MinGW DLLs, `client-desktop/README.md`, `app-icon.ico`, and bundled licenses) and optionally `dist/installer/ComiRead-Setup-0.4.2.exe` (installs both CLI & GUI, adds install dir to `PATH` by default). See [client-desktop/README.md](client-desktop/README.md) and [docs/features/ingest-and-desktop-client.md](docs/features/ingest-and-desktop-client.md) for usage, AI-agent workflow, API contracts, and safety limits.

## Architecture

```text
Browser (Angular 22)   ── HTTPS / WSS ──┐
CLI / GUI (Qt 6)       ── HTTPS / PKCE ─┼──► Reverse Proxy (TLS, WS /hubs/, unbuffered /api/ingest/)
OPDS / KOReader / Kobo ── HTTPS / Key  ─┘            │
                                                     ▼
                                     server-nest (NestJS 11, port 5000)
                                     ├── REST API, SignalR v1, Ingest & OIDC/PKCE
                                     ├── Static SPA (UI/Web/dist/browser)
                                     └── JobQueue + Cron + chokidar (or worker.js)
                                                     │
                                 ┌───────────────────┴───────────────────┐
                                 ▼                                       ▼
                     SQLite (WAL, better-sqlite3)              Local Filesystem
```

Detailed module boundaries and persistent layout: [docs/specs/architecture.md](docs/specs/architecture.md) · Design choices: [docs/decisions/](docs/decisions/README.md).

## Verification & Testing

```bash
# Backend checks (cwd: server-nest)
npm run typecheck
npm run build
npx jest --config jest.config.cjs --runInBand
npm run test:unit
npm run test:e2e
npm run test:contract
npm run migration:show
```

C++ core tests run inside `client-desktop/`: `ctest --preset ucrt64-release --output-on-failure`.

**Verification limits:** Hosts without the **.NET SDK** or **Docker** cannot execute a live upstream `.NET` differential oracle or container image build. See [docs/roadmap.md](docs/roadmap.md) for open verification and optimization items.

## Deployment and Migration

- **VPS (PM2 + Nginx, operator action):** `scripts/deploy-vps.ps1` builds `UI/Web` and `server-nest`, uploads a versioned release tarball, swaps the `current` symlink, reloads PM2, checks `/api/Health`, and supports `-Rollback` and `-DryRun`. Store host secrets outside the repo in `<remoteBase>/config/.env` (`chmod 0600`). See [docs/guides/deployment-and-ops.md](docs/guides/deployment-and-ops.md).
- **Docker Compose:** `compose.yaml` configures `comi-read` (`127.0.0.1:5000`) and optional `comi-read-worker` (`--profile worker`) using `server-nest/Dockerfile`. Build `UI/Web/dist/browser` first before `docker compose up -d --build`. *(Container builds have not been run on Docker-less dev hosts.)*
- **Legacy Kavita SQLite migration (operator action — always work on a copy):**

  ```bash
  # cwd: server-nest
  npm run migrate:kavita -- --source ./kavita-copy.db --target ./config/comi-read.db --dry-run
  npm run migrate:kavita -- --source ./kavita-copy.db --target ./config/comi-read.db --path-map /manga=<local-manga-path>
  ```

  Opens source strictly read-only, verifies SHA-256 unchanged, and preserves numeric IDs and PBKDF2 password hashes.

## Documentation & Guardrails

- **Product Vision & Direction:** [docs/VISION.md](docs/VISION.md)
- **Documentation Index:** [docs/README.md](docs/README.md)
- **Design System:** [DESIGN.md](DESIGN.md)
- **Roadmap & Backlog:** [docs/roadmap.md](docs/roadmap.md)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Security & Privacy:** [SECURITY.md](SECURITY.md) · [PRIVACY.md](PRIVACY.md)
- **AI Agent / Contributor Rules:** [AGENTS.md](AGENTS.md)

## License & Attribution

- **Comi Read (`server-nest/`, root):** Licensed under **GNU General Public License v3.0** (`GPL-3.0-only` in `server-nest/package.json`). See [LICENSE](LICENSE).
- **Vendored `miniz` (`client-desktop/third_party/miniz/`):** Licensed under the **MIT License**. See [client-desktop/third_party/miniz/LICENSE](client-desktop/third_party/miniz/LICENSE).
- **Upstream Attribution:** Comi Read is derived from the pinned **Kavita v0.9.2.2** open-source baseline (`https://github.com/Kareadita/Kavita`, kept read-only at `upstream/Kavita/`). Full in-app attribution is available to all authenticated users under **Settings → Original Project → About Kavita** (`/settings#admin-original-project`).
