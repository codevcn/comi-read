# Documentation Map & Maintenance Guide

> **Audience:** Human contributors and AI coding agents.
> **Purpose:** Single routing map answering *whether*, *where*, and *how* to update documentation during bug fixes, feature updates, and architectural scaling — without bloating context files or letting docs drift from code.
> **Automated check:** Run `node scripts/check-doc-drift.js` from the repository root before finishing doc- or contract-affecting work.

---

## 1. Classify the Change First

Pick the highest tier that applies to your change:

| Tier | Examples | Required Doc Updates |
| :--- | :--- | :--- |
| **No-Doc** | Pure internal refactor, formatting, comment typo, test assertion tweak, dependency patch with zero behavior/API/config change | **None.** Skip `CHANGELOG.md` and living specs. |
| **Fix (Patch)** | Bug fix, UI overflow/layout fix, crash/`NaN`/ACL fix, small doc-drift fix | Add bullet under `## [Unreleased] → ### Fixed` in [../../CHANGELOG.md](../../CHANGELOG.md) if user- or operator-visible. Update the affected spec **only** if documented behavior was wrong. |
| **Update (Feature)** | New/changed user-facing behavior, API route, CLI flag, setting, env var, desktop version bump, new test file, roadmap item completed | Update matching SSOT file(s) from Section 2 + `## [Unreleased]` in [../../CHANGELOG.md](../../CHANGELOG.md) + remove completed items from [../roadmap.md](../roadmap.md). |
| **Scale (Architecture)** | New backend module/subsystem, DB schema/migration, cross-cutting invariant, queue/locking/auth redesign, major perf/infra shift | All **Update** items + create a new ADR in [../decisions/](../decisions/README.md) + refresh [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) + consider splitting a dedicated `docs/features/<topic>.md` spec. |

---

## 2. Change-Type → Exact Target Files (SSOT)

Update **only** the rows touched by your change. Link to the SSOT rather than copying tables across files.

| What Changed | Source of Truth / Files to Update |
| :--- | :--- |
| **Backend controller / module / route** | [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) (module map & controller count), matching `docs/features/*.md`, [../../CHANGELOG.md](../../CHANGELOG.md) |
| **Database entity or migration** | Register migration in **both** `server-nest/src/infrastructure/database/database.module.ts` and `data-source.ts`; update [../specs/architecture.md](../specs/architecture.md) (migration list) and [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) (entity/migration counts & schema notes); [../../CHANGELOG.md](../../CHANGELOG.md) |
| **Environment variable** | `server-nest/src/config/app-config.ts` (code), [../specs/architecture.md](../specs/architecture.md), [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md); add to [../../README.md](../../README.md) only if essential for quick start |
| **`ServerSettingKey` / feature behavior** | Matching file in `docs/features/` (or create a new spec — see Section 3); [../../CHANGELOG.md](../../CHANGELOG.md); [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) only if it changes a durable invariant or route |
| **Auth, RBAC, ACL, SSRF, path safety, upload limits** | [../features/auth-rbac-registration.md](../features/auth-rbac-registration.md) and/or [../features/ingest-and-desktop-client.md](../features/ingest-and-desktop-client.md), [../../SECURITY.md](../../SECURITY.md), [../../PRIVACY.md](../../PRIVACY.md), [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) |
| **Telemetry, public landing exposure, stored user/local data** | [../../PRIVACY.md](../../PRIVACY.md), [../features/analytics-and-metrics.md](../features/analytics-and-metrics.md) (if metrics changed), [../../SECURITY.md](../../SECURITY.md) (if new public endpoint) |
| **External SaaS / IdP / SMTP / unbundled binary (`7z`, `kepubify`)** | [../specs/external-services.md](../specs/external-services.md) — report unconfigured state honestly |
| **Desktop client version bump (`X.Y.Z`)** | Update all in lockstep: `client-desktop/CMakeLists.txt` (code SSOT), `scripts/installer/comi-read.iss`, `UI/Web/src/app/landing/landing-page.component.ts`, [../../client-desktop/README.md](../../client-desktop/README.md), [../../README.md](../../README.md), [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md), [../features/ingest-and-desktop-client.md](../features/ingest-and-desktop-client.md), [./local-development.md](./local-development.md), [../VISION.md](../VISION.md), [../../CHANGELOG.md](../../CHANGELOG.md) |
| **Backend version / upstream Kavita pin** | `server-nest/package.json`, `server-nest/src/config/app-config.ts`, [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md), [../../README.md](../../README.md), [../../CHANGELOG.md](../../CHANGELOG.md) |
| **Desktop CLI flags, JSON output, exit codes, input modes** | [../../client-desktop/README.md](../../client-desktop/README.md) (full SSOT — do **not** duplicate flag tables into `PROJECT_CONTEXT.md`); summarize durable changes in [../features/ingest-and-desktop-client.md](../features/ingest-and-desktop-client.md) |
| **Test file added / renamed / removed** | [./local-development.md](./local-development.md) (list every `e2e/*.spec.ts` file); [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) (total Jest spec count & layout tree) |
| **UI design tokens, theme colors, typography, branding, icons** | [../../DESIGN.md](../../DESIGN.md), [../features/branding-and-attribution.md](../features/branding-and-attribution.md), `brand-kit/brand-kit.json` / [../../brand-kit/README.md](../../brand-kit/README.md) (if assets changed); keep Kavita attribution strictly at `/settings#admin-original-project` and `LICENSE` |
| **Web localization (`UI/Web/src/assets/langs/`)** | Update `en.json` and `vi.json` together; update locale count in [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) only if the number of JSON files changes |
| **VPS deploy, PM2, Nginx, domain, Docker, backup** | [./deployment-and-ops.md](./deployment-and-ops.md), [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) (ops notes if changed), `deploy/vps/*` (never commit host IPs, SSH keys, or `.env`) |
| **Major architectural decision / changed invariant** | New file `docs/decisions/NNNN-<slug>.md` using template in [../decisions/README.md](../decisions/README.md); update ADR index & [../../PROJECT_CONTEXT.md](../../PROJECT_CONTEXT.md) Section 10 |
| **Roadmap milestone started or completed** | Move status in [../roadmap.md](../roadmap.md); once shipped, delete from active tables (and from `PROJECT_CONTEXT.md` Active Backlog) and record in [../../CHANGELOG.md](../../CHANGELOG.md) |
| **Product direction / scope / non-goal changed** | [../VISION.md](../VISION.md) + re-align [../roadmap.md](../roadmap.md) + ADR if architectural |
| **Point-in-time report or superseded plan** | Move to `docs/archive/` with an archive banner and add an entry in [../archive/README.md](../archive/README.md) |

---

## 3. Scaling & Anti-Bloat Rules (By Document Class)

- **`PROJECT_CONTEXT.md` (single-pass onboarding file):**
  - **Replace, do not append:** Overwrite stale facts, versions, counts, and behaviors in place; delete finished items from Active Backlog.
  - **Keep only durable context:** Architecture, module/controller/migration maps, env vars, runtime invariants, security/RBAC/ingest contracts, ADR index, canonical commands, and non-obvious quirks.
  - **Push details out to SSOTs:** Release history/per-run test counts → `CHANGELOG.md`; deep feature behavior → `docs/features/*.md`; CLI flags/JSON/exit codes → `client-desktop/README.md`; deep schema/service specs → `docs/specs/*.md`; rationale → `docs/decisions/*.md`; backlog → `docs/roadmap.md`; history → `docs/archive/`.
  - **Refresh baseline snapshot:** Update branch, full commit hash, timestamp, backend/Kavita pin, and desktop version when auditing/refreshing the file (note dirty tree if uncommitted changes exist).
- **`docs/features/*.md` (living feature specs):**
  - Edit the existing spec when extending an existing feature.
  - **Split a new `docs/features/<slug>.md` file** when a feature introduces its own distinct subsystem (e.g., dedicated controllers + UI area + invariants/config) or when an existing spec grows hard to scan across unrelated areas. Register every new spec in [../README.md](../README.md) and link it from `PROJECT_CONTEXT.md`.
- **`docs/decisions/NNNN-*.md` (ADRs):**
  - **Never delete or rewrite accepted ADRs.** When reversing or replacing a decision, add a new `NNNN` ADR and mark the old ADR `Superseded by ADR-NNNN`.
- **`CHANGELOG.md`:**
  - Group under `## [Unreleased]` (`Added`, `Changed`, `Fixed`, `Removed`). Describe outcomes concisely; do not dump raw terminal logs or internal refactors.
- **Immutable paths (never edit):**
  - `upstream/Kavita/` (read-only upstream reference)
  - `contracts/upstream/` (pinned OpenAPI & parity snapshot)

---

## 4. Pre-Completion Checklist (10 Seconds)

1. Run `node scripts/check-doc-drift.js` from repo root and resolve any `[FAIL]` errors (and check `[WARN]` notes such as a stale commit snapshot).
2. Confirm no secrets, `.env` values, host IPs, private keys, or unverified claims appear in any edited doc.
3. State verification limits honestly (e.g., hosts without `.NET SDK` or `Docker`).
4. Double-check `git diff --stat` contains only files required for the current task.
