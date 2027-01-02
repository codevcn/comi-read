# Documentation Index (`docs/`)

Master navigation for **Comi Read**. Current source-of-truth documents are separated strictly from historical/archived snapshots.

## Living Documentation (Current Source of Truth)

- **Overview & Quick Start:** [../README.md](../README.md)
- **Product Vision & Direction:** [VISION.md](./VISION.md)
- **Single-File AI Context:** [../PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md)
- **Design System (UI SSOT):** [../DESIGN.md](../DESIGN.md)
- **Roadmap & Backlog:** [roadmap.md](./roadmap.md)
- **Release History:** [../CHANGELOG.md](../CHANGELOG.md)
- **AI Agent Instructions:** [../AGENTS.md](../AGENTS.md)
- **Security Policy:** [../SECURITY.md](../SECURITY.md)
- **Privacy Policy:** [../PRIVACY.md](../PRIVACY.md)

### Feature Specifications (`docs/features/`)

| Document | Scope |
| :--- | :--- |
| [auth-rbac-registration.md](./features/auth-rbac-registration.md) | Authentication, DB-backed `RoleInclusions` graph (`13` roles), public self-registration, `Assign` anti-escalation, invite removal |
| [libraries-scanner-reader.md](./features/libraries-scanner-reader.md) | System vs. personal libraries (max `5`), parser/scanner, reader streaming, OPDS/sync routes, SignalR realtime |
| [ingest-and-desktop-client.md](./features/ingest-and-desktop-client.md) | `/api/ingest/*` chunked upload pipeline, validation, `comiread-cli.exe` / `comiread-gui.exe` (Qt 6 + miniz), OIDC + PKCE |
| [branding-and-attribution.md](./features/branding-and-attribution.md) | Mascot Manga logo/icon system, brand-kit outputs, and `Original Project → About Kavita` attribution SSOT |
| [analytics-and-metrics.md](./features/analytics-and-metrics.md) | Non-blocking buffered analytics collector, daily rollups, permanent totals, unique daily readers, anonymous search terms, and retention cleanup |
| [landing-and-customize-ui.md](./features/landing-and-customize-ui.md) | Public landing page (`/`), shared Three.js backdrop, dynamic Hero/Carousel/3D bookshelf slots, and Admin Customize UI (`/settings#admin-customize-ui`) |

### Architecture Decisions (`docs/decisions/`)

See the full index and template at [decisions/README.md](./decisions/README.md).

### Technical Specifications (`docs/specs/`)

- [architecture.md](./specs/architecture.md) — System architecture, module layout, runtime storage, environment variables, and API groups.
- [external-services.md](./specs/external-services.md) — Optional external services, unbundled binaries, credentials, and outbound data boundaries.

### Guides & Runbooks (`docs/guides/`)

- [local-development.md](./guides/local-development.md) — Running `dev.cmd`, `server-nest`, `UI/Web`, `client-desktop` (CMake/MSYS2), and test suites.
- [deployment-and-ops.md](./guides/deployment-and-ops.md) — VPS deployment/rollback (`scripts/deploy-vps.ps1`), Nginx, PM2, Docker Compose, legacy Kavita DB migration, and backups.
- [documentation-map.md](./guides/documentation-map.md) — Change-Type → SSOT routing map, Fix/Update/Scale rules, anti-bloat guardrails, and `scripts/check-doc-drift.js` workflow.

### Package-Local Documentation

- [../UI/Web/README.md](../UI/Web/README.md) — Angular CLI notes for `UI/Web/`.
- [../brand-kit/README.md](../brand-kit/README.md) — Generated brand-kit asset overview.

## Historical / Archived (Reference Only)

See [archive/README.md](./archive/README.md).

- [archive/port-status-2026-12-29.md](./archive/port-status-2026-12-29.md) — Initial Kavita → NestJS port completion snapshot (`2026-12-29`, superseded by living docs).
- [archive/kavita-to-nestjs-migration-plan.md](./archive/kavita-to-nestjs-migration-plan.md) — Original Vietnamese migration plan executed for `server-nest/`.
