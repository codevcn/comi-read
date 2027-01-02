# Comi Read — Product Vision & Strategic Direction

> **Status:** Active North Star (ratified `2026-12-30`)
> **Scope:** Governs feature prioritization in [roadmap.md](./roadmap.md), UX boundaries, and architectural trade-offs across `server-nest/`, `UI/Web/`, and `client-desktop/`.

## 1. One-Line Positioning

**Comi Read** is a lightweight, self-hosted **hybrid reading community and publishing destination** for small self-registering communities — combining shared community libraries with isolated personal libraries powered by translation workflows (e.g., `kannimy`) and AI-agent-friendly CLI tools (`comiread-cli`).

## 2. Two Core Pillars

1. **Multi-User Community Reading Platform (Small, Self-Registering):**
   - Anyone registering on the instance lands on a welcoming experience with immediate access to **Community / Shared Libraries** while retaining private, isolated **Personal Libraries** for their own reading and translations.
2. **Publishing Destination for Translation Workflows & AI Agent Tools:**
   - **`comiread-cli` + standardized `/api/ingest/*` API** form the flagship automation interface (`--json`, `--dry-run`, exit codes `0..5` / `10`, `README.md`, OIDC/PKCE, self-updater, Windows `PATH` installer `ComiRead-Setup-0.4.2.exe`).
   - **`comiread-gui`** serves regular desktop users who prefer drag-and-drop and folder auto-watch.

## 3. Core Product Decisions

| Area | Chosen Direction | Rationale |
| :--- | :--- | :--- |
| **Library Model** | **Hybrid** — Shared Community Libraries + isolated Personal Libraries (`max 5` / user) | Connects both pillars: newcomers have content to read immediately, while translators keep private workspaces. |
| **Public vs. Private Boundary** | **Public landing page at `/`** (product intro, optional Admin-curated cover carousel of system/admin series, `ComiRead-Setup` download, Sign In / Register); **all libraries, chapters, and reading require login** (`X-Robots-Tag: noindex,nofollow` retained) | Gives visitors a welcoming front door while limiting public exposure strictly to covers and titles an Admin explicitly selects. |
| **Personal → Community Publishing** | **Personal-first + curated promotion** — users upload to their Personal Library by default, then submit/propose items to Community Libraries for Admin/Mod approval *(trusted members may also be granted direct `Upload` access to a Community Library)* | Keeps community catalog quality high without blocking individuals from testing or reading their own translations immediately. |
| **Primary Publishing Channel** | **`comiread-cli` + `/api/ingest/*`** flagship for AI agents & `kannimy`; `comiread-gui` for regular users; lightweight Web Upload later | Focuses engineering effort on one rock-solid, scriptable ingest core (`comi_ingest_core` + server ingest module) rather than fragmenting across multiple stacks. |
| **Upstream Kavita Relationship** | **Freeze Kavita v0.9.2.2 as historical baseline** — stop chasing 100% `.NET` differential parity; preserve reading formats & OPDS / KOReader / Tachiyomi / Kobo compatibility, then evolve UX and domain features freely | Eliminates endless upstream oracle overhead while keeping `upstream/Kavita/` and `contracts/upstream/` intact as immutable reference. |
| **Scale & Infrastructure** | **Single VPS, local disk, `512M` PM2 RAM ceiling** (tens of users) — add per-user storage/file quotas and disk warnings instead of migrating early to S3/R2 | Matches real community scale with minimal ops cost and predictable hosting bills. |

## 4. Core User & Creator Loop

```text
Visitor hits / (Public Landing Page, noindex)
  ├── Downloads ComiRead-Setup-0.4.2.exe (optional)
  └── Registers / Signs In
        ├── Reads immediately from Community Libraries (OPDS / KOReader / Kobo / Web)
        ├── Uploads personal translations via comiread-cli (AI agent / kannimy) or comiread-gui
        │     └── Lands in Personal Library (isolated, quota-checked)
        └── Optionally proposes series/chapters → Admin/Mod approves → Published to Community Library
```

## 5. Non-Goals (Explicitly Not Doing Now)

- **No public unauthenticated catalog or reading** (all library/series/reader endpoints remain authenticated; `noindex` stays on).
- **No 100% live `.NET` differential parity chase** against Kavita v0.9.2.2 (`CR-02` parked).
- **No standalone MCP server / agent plugin detour** while `comiread-cli` (`--json` + bundled `README.md` + `PATH` installer) already covers AI coding agent workflows cleanly.
- **No early S3 / Cloudflare R2 object-storage migration** before single-VPS local disk quotas prove insufficient.
- **No full Angular frontend rewrite** from scratch — improve Comi Read's UX iteratively inside the existing Angular 22 SPA.
- **No fabricated external entitlements or branding drift** — Kavita attribution stays strictly in `/settings#admin-original-project` and `LICENSE`.

## 6. Feature Evaluation Filter

Before committing to a new feature or refactor, check:
1. Does it strengthen **reading experience**, **safe community sharing**, or the **translation/AI-agent CLI → Personal Library publishing loop**?
2. Does it fit comfortably inside a **single VPS (`512M` RAM, local disk)** with explicit safety/quota bounds?
3. If it conflicts with Kavita v0.9.2.2 conventions (outside reading protocols), favor **Comi Read's product direction** and document the decision as an ADR under [decisions/](./decisions/README.md).
