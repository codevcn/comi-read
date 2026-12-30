# Roadmap & Backlog

> Aligned with [VISION.md](./VISION.md) (ratified `2026-12-30`).
> Move items from `backlog` → `planned` → `in-progress` when starting work. After completion, update affected living docs, record notable changes in [../CHANGELOG.md](../CHANGELOG.md), and remove completed items from the active tables.

## Taxonomy

- **Scope:** `scope:server`, `scope:web`, `scope:desktop`, `scope:infra`, `scope:docs`
- **Type:** `type:feature`, `type:bug`, `type:chore`, `type:verify`
- **Status:** `status:backlog`, `status:planned`, `status:in-progress`, `status:parked`

## Phase 1 — Community Foundation & VPS Guardrails

Core features required to make the hybrid self-registering community model safe and welcoming on a single `512M` VPS.

| ID | Planned Work | Scope | Type | Status | Key Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| CR-12 | **Per-user storage & file quotas + disk-space alerts** — enforce byte/file caps on personal library uploads and surface honest usage in UI/API | `scope:server` | `type:feature` | `backlog` | Critical safeguard for single-VPS local disk before expanding open self-registration |
| CR-13 | **Public landing page at `/`** — feature overview, `ComiRead-Setup` download CTA, Sign In / Register buttons (redirects to `/home` when authenticated) | `scope:web` | `type:feature` | `backlog` | Move `/` outside `authGuard`; **all** library/comic content stays authenticated and `X-Robots-Tag: noindex,nofollow` stays enabled |

## Phase 2 — Personal → Community Publishing & CLI / Agent Polish

Complete the publishing bridge from `kannimy` / AI agent / CLI workflows into curated community libraries.

| ID | Planned Work | Scope | Type | Status | Key Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| CR-14 | **Personal → Community promotion & trusted uploader grants** — let users propose personal series/chapters for Admin/Mod review, plus optional direct `Upload` grant to specific Community Libraries | `scope:server` | `type:feature` | `backlog` | Preserve strict ACL isolation for unapproved personal content and anti-escalation rules |
| CR-08 | **Optimize `comiread-cli.exe` & `comiread-gui.exe`** — startup, upload/queue UX, folder recursion options, packaging footprint, and memory/threading efficiency | `scope:desktop` | `type:chore` | `backlog` | `comiread-cli` + `/api/ingest/*` is the flagship AI-agent/translation publishing channel; keep shared `comi_ingest_core` |
| CR-15 | **Lightweight Web Upload UI** — browser drag-and-drop into Personal Libraries backed by existing `/api/ingest/*` | `scope:web` | `type:feature` | `backlog` | Secondary convenience channel for users who do not install the desktop client |

## Phase 3 — Reliability, Performance & Hardening

| ID | Planned Work | Scope | Type | Status | Key Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| CR-09 | Establish a standardized testing system for Comi Read | `scope:server` | `type:verify` | `backlog` | Unify conventions, coverage targets, integration/E2E workflows across backend, web UI, and C++ core |
| CR-10 | Optimize backend `ScannerService` | `scope:server` | `type:chore` | `backlog` | Profile and improve scan throughput, incremental diffing, DB writes, and memory usage under large libraries |
| CR-04 | Medium-scale load benchmark (e.g., 20k pages) for scanner & reader memory bounds | `scope:server` | `type:verify` | `backlog` | Monitor VPS RAM ceiling (`512M` PM2 restart limit) |
| CR-03 | Docker container build & runtime smoke test (`server-nest/Dockerfile` + `compose.yaml`) | `scope:infra` | `type:verify` | `backlog` | Requires Docker engine |
| CR-06 | Align `brand-kit/brand-guide.pdf` dark preview with refined dark-pupil variant and `9`-path vector SVG | `scope:docs` | `type:chore` | `backlog` | Cosmetic doc refresh; shipped PNG/SVG/ICO files are already updated |
| CR-07 | Review whether Vietnamese sidebar label should remain `Giới thiệu Kavita` or match literal `About Kavita` | `scope:web` | `type:chore` | `backlog` | One-line edit in `UI/Web/src/assets/langs/vi.json` if confirmed |

## Parked / Low Priority (per [VISION.md](./VISION.md))

| ID | Item | Scope | Type | Status | Reason Parked |
| :--- | :--- | :--- | :--- | :--- | :--- |
| CR-02 | Live `.NET` differential parity check for remaining endpoints | `scope:server` | `type:verify` | `parked` | Kavita v0.9.2.2 is frozen as historical baseline; 100% `.NET` parity is no longer an active goal |
| CR-05 | Optional external SaaS/IdP verification (OIDC IdP, SMTP, external metadata/scrobbling) | `scope:server` | `type:verify` | `parked` | Optional operator-supplied integrations; not blocking core hybrid community or CLI workflows |

## Explicitly Not Doing (See [VISION.md](./VISION.md))

- Public unauthenticated comic catalogs or reading (`noindex` stays on).
- Standalone MCP server / agent plugin detour while `comiread-cli` (`--json` + bundled `README.md` + `PATH` installer) covers agent workflows.
- Early S3 / Cloudflare R2 object-storage migration.
- Full Angular SPA rewrite from scratch.

## Open Design Questions

- **UI Localization:** Should **Original Project → About Kavita** keep translated Vietnamese (`Dự án gốc → Giới thiệu Kavita`) or render literal `About Kavita` in Vietnamese locale?
- **Quota Defaults:** Default storage cap and max file count per newly self-registered user for `CR-12` (e.g., `2 GiB` vs. `5 GiB`)?
- **Moderation Workflow:** In `CR-14`, should approved Community submissions *copy* files into the Community Library path (clean decoupling) or *move* them from Personal Library?

## Completed Work

Completed milestones and shipped changes are tracked chronologically in [../CHANGELOG.md](../CHANGELOG.md).
