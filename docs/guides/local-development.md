# Local Development Guide

> **Applies to:** Local Windows/Linux development for `server-nest/`, `UI/Web/`, and `client-desktop/`

## 1. Prerequisites

- **Node.js 22+** and **npm 11+** (backend & Angular frontend; zero .NET SDK required).
- **Windows desktop client (`client-desktop/`, optional):** MSYS2 UCRT64 toolchain with `cmake`, `ninja`, `gcc`/`g++`, `windres`, and Qt 6 (`qt6-base`, `qt6-tools`, `windeployqt6`). Update compiler/prefix paths in `client-desktop/CMakePresets.json` and `scripts/package-client-win.ps1` if MSYS2 is installed at a different location.

## 2. Running Locally

### Backend + Built Web UI (`http://localhost:5000`)

```bash
cd server-nest
npm ci
npm run build
npm start
```

On Windows, run the non-watch launcher from the repository root:

```powershell
.\dev.cmd
```

`dev.cmd` invokes `scripts/dev-runner.js`, which runs `npm run dev` (`nest start`, no watch mode) in `server-nest/`. Press **`r`** to restart after code edits, or **`q` / `Ctrl+C`** to stop.

To enable Swagger API docs at `/swagger` during development, set `ENABLE_SWAGGER=true` before starting the server.

### Angular Frontend Dev Server (Optional Hot Reload)

```bash
cd UI/Web
npm ci
npm run start-proxy
```

Proxies `/api` and `/hubs` to `http://localhost:5000`. To build static production assets served directly by `server-nest`:

```bash
cd UI/Web
npm run cache-locale
npx ng build --configuration production
```

## 3. Building & Packaging the Desktop Client (Windows)

From the repository root in PowerShell:

```powershell
# Build + ctest + windeployqt6 portable folder -> dist/comi-read-client/
.\scripts\package-client-win.ps1

# Also compile single Inno Setup 6 installer -> dist/installer/ComiRead-Setup-0.4.2.exe
.\scripts\package-client-win.ps1 -BuildInstaller

# Recompile installer from an existing dist/comi-read-client/ bundle (no MSYS2 rebuild)
.\scripts\package-client-win.ps1 -SkipBuild -BuildInstaller
```

This script reads the unified SemVer (`0.4.2`) from `client-desktop/CMakeLists.txt`, configures and builds the `ucrt64-release` preset (embedding `app-icon.ico` and PE `VERSIONINFO` into both `comiread-cli.exe` and `comiread-gui.exe`), runs `ctest`, deploys Qt/MinGW runtime DLLs with `windeployqt6`, copies `app-icon.ico`, `client-desktop/README.md`, and licenses to `dist/comi-read-client/`, and with `-BuildInstaller` invokes Inno Setup 6 (`ISCC.exe`) on `scripts/installer/comi-read.iss` to produce `dist/installer/ComiRead-Setup-0.4.2.exe` (with SHA-256 checksum).

- Optional Inno Setup 6 prerequisite (only for `-BuildInstaller`): auto-detected on `PATH`, `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`, or `Program Files`, or passed via `-InnoCompiler <path>`.

## 4. Verification & Test Commands

```bash
# Backend checks (server-nest/)
npm run typecheck
npm run build
npx jest --config jest.config.cjs --runInBand
npm run test:unit
npm run test:e2e
npm run test:contract
npm run migration:show
```

Included Jest suites (`server-nest/test/`):
- `unit/core.spec.ts`
- `contract/manifest-audit.spec.ts` (checks routes against `contracts/upstream/parity-manifest.json`)
- `e2e/comi-read.e2e.spec.ts`
- `e2e/community-libraries.e2e.spec.ts`
- `e2e/ingest.e2e.spec.ts`
- `e2e/landing-carousel.e2e.spec.ts`
- `e2e/library-series.e2e.spec.ts`
- `e2e/rbac-registration-upload.e2e.spec.ts`
- `e2e/scanner-consistency.e2e.spec.ts`

For C++ core tests alone, run `ctest --preset ucrt64-release --output-on-failure` inside `client-desktop/`.
