# Roadmap & Backlog

> Managed in this file (no external issue tracker linked).
> Move items from `backlog` → `planned` → `in-progress` when starting work. After completion, update affected living docs, record notable changes in [../CHANGELOG.md](../CHANGELOG.md), and remove completed items from the active table.

## Taxonomy

- **Scope:** `scope:server`, `scope:web`, `scope:desktop`, `scope:infra`, `scope:docs`
- **Type:** `type:feature`, `type:bug`, `type:chore`, `type:verify`
- **Status:** `status:backlog`, `status:planned`, `status:in-progress`

## Active Backlog

| ID | Planned Work | Scope | Type | Status | Key Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| CR-01 | Windows installer script (e.g., Inno Setup / NSIS / WiX) using `app-icon.ico` | `scope:desktop` | `type:feature` | `backlog` | Icons are already embedded in both `.exe` files and staged at `dist/comi-read-client/app-icon.ico` |
| CR-02 | Live `.NET` differential parity check for remaining endpoints | `scope:server` | `type:verify` | `backlog` | Requires a host with .NET SDK or Docker (`BLOCKED_ORACLE` on current dev host) |
| CR-03 | Docker container build & runtime smoke test (`server-nest/Dockerfile` + `compose.yaml`) | `scope:infra` | `type:verify` | `backlog` | Requires Docker engine |
| CR-04 | Medium-scale load benchmark (e.g., 20k pages) for scanner & reader memory bounds | `scope:server` | `type:verify` | `backlog` | Monitor VPS RAM ceiling (`512M` PM2 restart limit) |
| CR-05 | Optional external SaaS/IdP verification (OIDC IdP, SMTP, external metadata/scrobbling) | `scope:server` | `type:verify` | `backlog` | Requires operator-supplied external credentials |
| CR-06 | Align `brand-kit/brand-guide.pdf` dark preview with refined dark-pupil variant and `9`-path vector SVG | `scope:docs` | `type:chore` | `backlog` | Cosmetic doc refresh; shipped PNG/SVG/ICO files are already updated |
| CR-07 | Review whether Vietnamese sidebar label should remain `Giới thiệu Kavita` or match literal `About Kavita` | `scope:web` | `type:chore` | `backlog` | One-line edit in `UI/Web/src/assets/langs/vi.json` if confirmed |
| CR-08 | Optimize Comi Read CLI (`comiread-cli.exe`) and GUI (`comiread-gui.exe`) | `scope:desktop` | `type:chore` | `backlog` | Review startup, upload/queue UX, packaging footprint, and memory/threading efficiency |
| CR-09 | Establish a standardized testing system for Comi Read | `scope:server` | `type:verify` | `backlog` | Unify conventions, coverage targets, integration/E2E workflows across backend, web UI, and C++ core |
| CR-10 | Optimize backend `ScannerService` | `scope:server` | `type:chore` | `backlog` | Profile and improve scan throughput, incremental diffing, DB writes, and memory usage under large libraries |

## Open Design Questions

- **UI Localization:** Should **Original Project → About Kavita** keep translated Vietnamese (`Dự án gốc → Giới thiệu Kavita`) or render literal `About Kavita` in Vietnamese locale?
- **Desktop Installer:** Preferred packaging format (portable `.zip` vs. Inno Setup `.exe` installer vs. MSIX/WiX)?
- **Public Libraries:** Should administrators be able to mark specific system libraries as auto-shared with newly self-registered `User` accounts?

## Completed Work

Completed milestones and shipped changes are tracked chronologically in [../CHANGELOG.md](../CHANGELOG.md).
