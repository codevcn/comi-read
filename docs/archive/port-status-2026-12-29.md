> **ARCHIVED (Historical Reference Only — 2026-12-29)**
> This document is a point-in-time snapshot from the initial Kavita → NestJS port baseline and predates later additions (chunked ingest, Qt 6 desktop client, OIDC/PKCE, RBAC hierarchy, public self-registration, personal libraries, avatar fixes, and Mascot Manga branding).
> See current documentation at [../README.md](../README.md), [../specs/architecture.md](../specs/architecture.md), and [../../CHANGELOG.md](../../CHANGELOG.md).
# Comi Read — Kavita → NestJS Port Status

> **Product:** Comi Read (standalone NestJS/TypeScript backend serving Kavita-compatible Angular 22 Web UI)
> **License:** GNU GPL-3.0 (preserved from upstream Kavita `LICENSE`)
> **Date:** 2026-12-29

## Baseline Reference (P00-T01)

| Field | Value |
|---|---|
| Upstream Repo | `https://github.com/Kareadita/Kavita.git` (immutable read-only at `upstream/Kavita/`) |
| Commit SHA | `7acdd6beb24dac96c775f9f88b48868234e19efe` |
| Git Ref / Describe | `v0.9.2-5-g7acdd6beb` (`Release changes for 0.9.2.2`, 2026-12-28) |
| Spec Version | `0.9.2.2` (OpenAPI 3.0.4) |
| OpenAPI Snapshot | `contracts/upstream/openapi.json` |
| OpenAPI SHA-256 | `BB71406F96D0572889CA19607226501E09DD047ED7E300AE0095A8AB44282B80` |
| Parity Manifest | `contracts/upstream/parity-manifest.json` (`593` items: `575` API ops + `18` non-API protocol/job items; `0` UNMAPPED) |
| Upstream Status | Clean except untracked `PROJECT_CONTEXT.md` (verified untouched) |
| Live Oracle Status | **BLOCKED_ORACLE**: Host has Node.js `v24.23.0`, npm `11.21.3`, Python `3.12`, .NET runtimes (6/8/10) **without .NET SDK** and **without Docker**. |

## Technical Decisions (P00-T04 / T05 / T06)

- **D01–D04**: NestJS 11 + TypeScript 5.8 strict + Express adapter + npm lockfile in `server-nest/`.
- **D05**: Modular monolith (`src/main.ts`) with separate worker entrypoint (`src/worker.ts`).
- **D06**: TypeORM + `better-sqlite3` (`sqlite 3.53.2`), WAL mode, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, explicit migration `InitialSchema1700000000001` (`synchronize: false`).
- **D07**: Local filesystem storage with canonical containment & symlink defense (`resolveContainedPath`).
- **D08**: `sharp` (`libvips 8.17.3`, `limitInputPixels`, bounded concurrency), `yauzl` (random-access CBZ/ZIP with Zip Slip/size limits), `node-unrar-js` (pure WASM CBR/RAR), `tar` (CBT), `fast-xml-parser` (`processEntities: false` XXE-safe), `archiver` (ZIP streaming/backups), `pdf-lib` (PDF metadata/count + HTTP Range 206 streaming), EPUB OPF/spine/TOC parser with `<script>`/`<iframe>`/inline-event sanitization.
- **D09**: Durable SQLite-backed `JobQueueService` (`JobQueueItem` table with crash recovery, single-concurrency `scan` queue mutex, dedup/coalescing, retry backoff) + `@nestjs/schedule` + `chokidar` folder watcher (`Automatic`/`FileWatcher`/`Polling`/`Off`, 30s debounce / 10m cap).
- **D10–D11**: Exact upstream REST route surface (`575/575` OpenAPI operations registered on Express router) + unmodified Angular 22 `UI/Web/` production build served by `server-nest`.
- **D12**: Option A **strict ASP.NET Core SignalR JSON Protocol v1 gateway** (`POST /hubs/messages/negotiate`, WebSocket + SSE fallback, `\x1e` framing, JWT auth, per-user/admin/library access filtering).
- **D13–D15**: `upstream/Kavita/` untouched; GPL-3.0 `LICENSE` retained; no guest access, sidecar JSON, or new manga upload ingestion added (deferred to P14).
- **Privacy (P09-T04)**: Outbound telemetry (`AllowStatCollection`) defaults to `false`.

## Manifest Status (`contracts/upstream/parity-manifest.json`)

| State | Count | Notes |
|---|---|---|
| `VERIFIED` | `29` | Verified directly in E2E + contract route audit + production smoke |
| `IMPLEMENTED` | `521` | Registered on NestJS Express router (`575/575`) with DB/service handler; pending live `.NET` differential oracle |
| `BLOCKED` | `43` | `BLOCKED_EXTERNAL`: Kavita+ licensing, Scrobbling, Audit, OAuth, OIDC (honest unconfigured state, no fake entitlements) |
| `UNMAPPED` | `0` | Every discovered operation & capability owned |

## Phase & Verification Evidence

| Phase | Status | Evidence |
|---|---|---|
| P00 Baseline / G0 | PASS (disclosed `BLOCKED_ORACLE`) | SHA pinned, OpenAPI SHA-256 recorded, `parity-manifest.json` (593 items, 0 UNMAPPED) |
| P01 Foundation | PASS | `npm run typecheck` (0 errors), `npm run build` (0 errors), prod smoke `Health=Ok` |
| P02 Database & Domain | PASS | 67 TypeORM SQLite entities + explicit `InitialSchema1700000000001` migration (`synchronize: false`) |
| P03 Auth & Authz / G1 | PASS | Race-safe first-run admin (`409` duplicate), JWT rotation, PBKDF2 v2/v3 compatibility, `x-api-key` + `Plugin/authenticate`, deny-by-default guard, library/age ACL isolation |
| P04 Storage & Media | PASS | `sharp`, `yauzl`, `node-unrar-js`, `tar`, `pdf-lib`, `fast-xml-parser` (`processEntities: false`), traversal & Zip Slip unit tests |
| P05 Scanner & Metadata | PASS | `KavitaParser` (all 6 library types + Thai/RU/JA/KO markers + `ComicInfo.xml` precedence + Image folder contract), mutex-serialized scanner, incremental skip, metadata lock preservation, missing-root safeguard |
| P06 Reader & Progress / G2 | PASS | `Reader/image` real PNG streaming, out-of-range `404`, `Reader/pdf` Range `206`, isolated progress & bookmarks, `DownloadRole` gating (`403` vs `200` attachment) |
| P07 Catalog & Lists | PASS | `Series/all-v2` with `Pagination` header, `series-by-collection`, `series-with-annotations`, `related`/`update-related`, `Search`, `Filter`, `Stream`, `Collection`, `ReadingList` + CBL export, `WantToRead`, `Rating`, `Review` |
| P08 Jobs, Watcher, SignalR | PASS | Durable SQLite `JobQueueService`, `chokidar` watcher, **SignalR JSON v1 WS handshake** (`{"protocol":"json","version":1}\x1e` -> `{}\x1e` + `OnlineUsers`) verified in E2E |
| P09 Admin, Settings, Stats / G3 | PASS | Secrets masked, cron validated, WAL-safe online SQLite backup (`POST /api/Server/backup-db`), `Stats` DB aggregations, `logs` listing |
| P10 EPUB, PDF, OPDS, Sync, OIDC | PASS (external `BLOCKED_EXTERNAL`) | EPUB `<script>` sanitizer verified, PDF Range `206` verified, OPDS Atom XML ACL verified, KOReader/Tachiyomi/Kobo routes built, OIDC/OAuth/License honestly report unconfigured |
| P11 UI Integration | PASS (build + SPA smoke) | Unmodified Angular 22 `UI/Web` built with `ng build --configuration production` (`UI/Web/dist/browser`), full-stack SPA smoke verified (note: Playwright browser click-through not executed) |
| P12 Migration, Packaging, Security | PASS (no Docker run) | `migrate-from-kavita.ts` read-only CLI verified source SHA-256 unchanged; `server-nest/Dockerfile` & `compose.yaml` created; Docker engine not installed on host to execute image build |
| P13 Final Parity Audit | **PARTIAL / STANDALONE RC** | `575/575` OpenAPI routes registered, **3/3 Jest suites (18/18 tests) PASS**, `node dist/main.js` runs standalone with **zero .NET runtime**. Full G6 sign-off remains open strictly for live `.NET` differential oracle, Playwright browser E2E, Docker image build, and external SaaS/OIDC credentials. |

## Test Commands & Results

```text
cd server-nest
npm run typecheck                             -> exit 0 (0 errors)
npm run build                                 -> exit 0 (nest build)
npx jest --config jest.config.cjs --runInBand -> exit 0 (3/3 suites, 18/18 tests PASS)
  - test/unit/core.spec.ts                    -> PASS (10/10)
  - test/contract/manifest-audit.spec.ts      -> PASS (575/575 OpenAPI routes matched, missing: 0)
  - test/e2e/comi-read.e2e.spec.ts            -> PASS (7/7: T-001..T-037 vertical slice)

cd UI/Web
npm install --no-audit --no-fund              -> exit 0 (623 packages)
npm run cache-locale                          -> exit 0
npx ng build --configuration production       -> exit 0 (output: UI/Web/dist)
```

## Known Differences & Remaining Blockers

1. **Live `.NET` oracle (`BLOCKED_ORACLE`)**: Host lacks .NET SDK and Docker; differential runtime comparison against live Kavita binary was not run.
2. **External SaaS & IdP (`BLOCKED_EXTERNAL`)**: Kavita+ license verification, external metadata matching, scrobbling, OAuth, live OIDC IdP, and live SMTP require operator credentials.
3. **Browser E2E & Load Benchmark**: Playwright click-through across UI-01..UI-13, medium-scale (20k page) benchmark, and Docker container runtime build were not run on this host (no Docker/Playwright preinstalled).
4. **CB7/7z & `kepubify`**: CB7 requires an optional external `7z` binary; `kepubify` is not bundled (`EnableKepubify = false` honestly).
5. **Privacy default**: `AllowStatCollection` defaults to `false`.
