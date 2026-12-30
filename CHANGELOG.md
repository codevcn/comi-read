# Changelog

All notable changes to **Comi Read** are documented chronologically in this file. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Backend package version tracks the upstream Kavita baseline (`0.9.2-2` in `server-nest/package.json`).

## [Unreleased]

### Added
- **Shared / Community Libraries (`CR-11`):** Added `Library.isShared` (`boolean DEFAULT 0`, migration `1700000000003-LibraryIsShared.ts`) allowing Admins to mark system libraries as read-only community libraries visible to all existing and newly self-registered users (still filtered by `ageRestriction`). Split `AccessControlService` into Read (`getAccessibleLibraryIds`), Upload (`getUploadableLibraryIds` / `canUploadToLibrary` for `/api/ingest/*`, excluding `isShared`-only libraries unless explicitly granted `AppUserLibrary`), and Manage (`canManageLibrary`). Added `Share with community` toggle in `LibrarySettingsModalComponent` (system libraries only), `Community`/`Private`/`Personal` badges and non-admin owned-only filtering in `ManageLibraryComponent`, and i18n keys (`en.json`, `vi.json`). Prevented `copy-settings-from` from leaking `isShared` and synced `data-source.ts` with migrations `0002` & `0003`.
- **Product Vision (`docs/VISION.md`):** Ratified official product direction (hybrid community + personal libraries, public landing page behind `noindex` content boundary, `comiread-cli` + `/api/ingest/*` flagship channel, Kavita v0.9.2.2 frozen baseline, single-VPS local disk with quotas) and re-aligned `docs/roadmap.md`.
- **Windows Inno Setup Installer (`CR-01`) & AI-Ready Client Docs:** Added `scripts/installer/comi-read.iss` producing a single `onedir` installer (`dist/installer/ComiRead-Setup-0.3.0.exe`) containing both `comiread-cli.exe` and `comiread-gui.exe` (shared Qt 6/MinGW/ICU runtime), per-user default install with optional all-users elevation, duplicate-safe `REG_EXPAND_SZ` `PATH` add/remove with `WM_SETTINGCHANGE` broadcast, GUI shortcuts, Restart Manager close handling, and credential preservation. Extended `scripts/package-client-win.ps1` with `-BuildInstaller`, `-SkipBuild`, `-InstallerOutDir`, `-InnoCompiler`, `-AppVersion`, bundle integrity checks, and SHA-256 output. Added `client-desktop/README.md` (staged into `{app}\README.md`) optimized for both human users and AI coding agents.
- **2-Layer Documentation Architecture:** Established `AGENTS.md`, `CHANGELOG.md`, `SECURITY.md`, `PRIVACY.md`, and structured `docs/` (`README.md`, `roadmap.md`, `features/`, `decisions/`, `specs/`, `guides/`, `archive/`). Archived initial port status and migration plan under `docs/archive/`.
- **Mascot Manga Brand System & Native Icons:** Generated transparent Mascot Manga master artwork, dark-surface variant, universal sticker-rim variant, pure 9-path vector `logo.svg`, adaptive `favicon.svg`, multi-size `favicon.ico` / `app-icon.ico`, and refreshed `brand-kit/`. Embedded `app-icon.ico` into both `comiread-gui.exe` and `comiread-cli.exe` via Windows `.rc` resources (`client-desktop/cmake/app.rc.in`) and packaged `app-icon.ico` alongside binaries.

### Changed
- **Production Domain Cutover (`comiread.yangyry.site`) & Desktop Client `0.3.1`:** Migrated production DNS, Nginx reverse proxy, Let's Encrypt TLS certificate, `PUBLIC_URL`, and `deploy/vps/nginx-comi-read.conf.template` from `comiread.codevcn.site` to `comiread.yangyry.site` (old DNS record, Nginx config, and TLS certificate removed). Bumped `client-desktop` unified SemVer to `0.3.1` (`ComiRead-Setup-0.3.1.exe`) with `https://comiread.yangyry.site` as the default/placeholder Server URL in `comiread-gui` and updated `test_core.cpp` URL/issuer fixtures.
- **Desktop Client Unified SemVer (`0.3.0`) & CLI Help:** Unified `client-desktop/CMakeLists.txt`, `comiread-cli.exe`, `comiread-gui.exe`, Win32 PE `VERSIONINFO` (replacing duplicate `src/{cli,gui}/app.rc` with `client-desktop/cmake/app.rc.in`), and installer version to `0.3.0` (decoupled from backend `0.9.2-2`). Expanded `comiread-cli --help` with `COMI_INGEST_KEY`, input formats/modes, URL security notes, and exit codes `0..5`, and replaced hardcoded `https://comiread.codevcn.site` error hints with `https://your-server.example`.
- **Web Branding & Cache Busting:** Replaced all `UI/Web/src/assets/{images,icons}` logo/favicon files (added `512x512` manifest icon and `favicon-48x48.png`), removed unused stale `logo.ai` and `kavita-book-cropped.png`, bumped navbar icon to `28×28` (`logo-64.png?v=2`), added `?v=2` query strings in `index.html`/`dark.scss`, and configured Swagger UI favicon/title.
- **Original Project Attribution Visibility:** Removed leftover `Role.Admin` guard from `Settings → Original Project → About Kavita` (`/settings#admin-original-project`) so all authenticated users can view upstream Kavita attribution and GPL-3.0 license details.

### Fixed
- **SignalR Hub Auth Role Expansion:** Updated `SignalRService.authenticateToken()` to expand direct user roles via `RoleHierarchyService.expandRoles()` before checking `Admin` / `Login`, fixing `401 Invalid hub credentials` on `/hubs/messages/negotiate` for self-registered non-admin `User` accounts (enabling live `LibraryModified` sidebar sync).
- **Vietnamese `manage-library` Edit Aria-Label Typo:** Fixed `UI/Web/src/assets/langs/vi.json` `manage-library.edit-library-by-name` from `"Xóa {{name}}"` to `"Sửa {{name}}"`.
- **Profile Avatar Upload & Caching:** Center-cropped uploaded avatars to `400×400` squares (replacing portrait cover crop), switched avatar `Cache-Control` from `max-age=3600` to `private, no-cache` with `ETag`, added persistent reactive `&v=` cache-busting on avatar URLs, surfaced `hasCoverImage` on user/member DTOs, restored edit/reset controls after reload, and replaced the info toast with loading/success feedback.
- **Login Splash Overflow & Redirect Toast:** Removed `100vw` / `scrollbar-gutter: stable` / negative row margin overflow on `/login` (`100dvh` layout) and removed the premature error toast on unauthenticated redirects.

## [2026-12-29] — RBAC Hierarchy, Public Self-Registration & Multi-Tenant Libraries

### Added
- **DB-Backed Role Hierarchy (`RoleInclusions`):** Added `RoleInclusions` table (migration `1700000000002-RoleHierarchyAndLibraryOwner.ts`), cycle-safe BFS expansion in `RoleHierarchyService`, and admin `/api/Roles` management endpoints.
- **New Roles:** Added `User`, `Library`, `Upload`, and `Assign` roles alongside upstream Kavita roles (`13` total). `Admin` inherits all roles except `Read Only` and `Pleb`.
- **Public Self-Registration:** Added toggleable `AllowPublicRegistration` setting (`GET /api/Settings/registration-status`) assigning the `User` role to newly registered accounts.
- **Multi-Tenant Personal Libraries:** Added `Library.ownerUserId` scoping (`NULL` for system libraries), per-user quota (`MAX_PERSONAL_LIBRARIES_PER_USER = 5`), isolated storage paths under `<librariesRoot>/users/<userId>/<slug>`, and automatic folder creation on library save.
- **Anti-Escalation for `Assign`:** Restricted role modification so `Assign` users cannot grant or revoke privileges exceeding their own effective roles.

### Removed
- **Invite User Flow:** Removed invite/confirmation endpoints (`POST /api/Account/invite`, `GET /api/Account/invite-url`, `POST /api/Account/resend-confirmation-email`, `POST /api/Account/confirm-email`) and corresponding frontend components.

## [2026-12-29] — Ingest Pipeline, Qt 6 Desktop Client & OIDC/PKCE

### Added
- **In-Process Ingest Module (`server-nest/src/modules/ingest/`):** Added chunked upload endpoints (`/api/ingest/*`) supporting `.cbz`, `.zip`, `.epub`, `.pdf` with SHA-256 verification, magic-byte checks, archive entry/size limits, disk free-space guard, and automatic library scan queueing.
- **RFC 8252 + OIDC + PKCE (`S256`) Authentication:** Added `/.well-known/openid-configuration`, `/.well-known/jwks.json`, `/api/ingest/auth/*` (`authorize` gated by `Upload` role, `token`, `exchange`, `revoke`, `userinfo`, `whoami`, `logout`), and Angular `/cli-authorize` approval page.
- **Desktop Client (`client-desktop/`):** Built decoupled C++20 Qt 6 + vendored `miniz` core library, `comiread-cli.exe`, `comiread-gui.exe` (system tray, folder auto-watch, drag-and-drop), Windows Credential Manager storage, and `scripts/package-client-win.ps1`.
- **VPS Deployment Tooling:** Added `scripts/deploy-vps.ps1` (build, tarball upload, release symlink swap, PM2 reload, health check, rollback, pruning), `deploy/vps/ecosystem.config.cjs`, `deploy/vps/nginx-comi-read.conf.template`, and `deploy/vps/setup-vps.sh`.

## [2026-12-29] — Comi Read Rebrand & Standalone Port Baseline (`0.9.2-2`)

### Added
- **Standalone NestJS Backend (`server-nest/`):** Ported Kavita v0.9.2.2 (`7acdd6beb24dac96c775f9f88b48868234e19efe`) to NestJS 11, TypeScript 5.8, TypeORM, `better-sqlite3` (WAL mode, `InitialSchema1700000000001`), Sharp, `yauzl`, `node-unrar-js`, `tar`, `pdf-lib`, `fast-xml-parser`, durable SQLite `JobQueueService`, `chokidar` watcher, strict ASP.NET Core SignalR JSON v1 gateway, OPDS/KOReader/Tachiyomi/Kobo routes, and read-only `migrate:kavita` CLI.
- **Rebranding & `DESIGN.md`:** Extracted `DESIGN.md` from `UI/Web/`, rebranded user-facing UI/metadata from Kavita to **Comi Read**, replaced the Kavita+ settings page with **Settings → Original Project → About Kavita** (`/settings#admin-original-project`, redirecting legacy `#admin-kavitaplus`), and completed Vietnamese localization.
- **Local Dev Tooling:** Added `dev.cmd` and `scripts/dev-runner.js` for non-watch local execution (`r` to restart, `q`/`Ctrl+C` to stop) and disabled Swagger by default unless `ENABLE_SWAGGER=true`.
