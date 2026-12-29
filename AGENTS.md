# AGENTS.md — Contributor & AI Agent Guardrails

Operational rules for working in the **Comi Read** repository. Keep this file concise; link into `docs/` instead of duplicating specs.

## Non-Negotiable Boundaries

1. **Do not modify `upstream/Kavita/`** — it is the immutable upstream behavior reference.
2. **Do not modify `contracts/upstream/`** — OpenAPI/parity snapshots are pinned baseline artifacts.
3. **Never read, commit, or echo secrets** (`.env`, `.jwt-secret`, `INGEST_API_KEY`, SSH keys, `*.pem`, production SQLite databases, or personal account credentials).
4. **Keep `dev.cmd` non-watch** (`npm run dev` runs `nest start` without `--watch` via `scripts/dev-runner.js`).
5. **Respect attribution policy:** Comi Read branding stays consistent across the UI/apps; upstream Kavita attribution lives exclusively under **Settings → Original Project → About Kavita** (`/settings#admin-original-project`, visible to all authenticated users) plus mandatory legal `LICENSE` notices.
6. **Do not fabricate entitlements or unconfigured states:** External SaaS, OIDC IdP, SMTP, `7z`, and `kepubify` integrations must honestly report unconfigured status when absent.

## Canonical Commands

```bash
# Backend (server-nest/)
npm run typecheck
npm run build
npx jest --config jest.config.cjs --runInBand
npm run test:unit
npm run test:e2e
npm run test:contract
npm run migration:show

# Frontend (UI/Web/)
npm run cache-locale
npx ng build --configuration production

# Windows Desktop Client (PowerShell, repo root)
.\scripts\package-client-win.ps1

# VPS Deploy (PowerShell, repo root — requires configured SSH target)
.\scripts\deploy-vps.ps1
.\scripts\deploy-vps.ps1 -Rollback
```

See [docs/guides/local-development.md](docs/guides/local-development.md) and [docs/guides/deployment-and-ops.md](docs/guides/deployment-and-ops.md) for full details and parameters.

## Verification Limits

- Hosts without the **.NET SDK** or **Docker** cannot run a live upstream `.NET` differential oracle or container image build; report those gaps honestly instead of assuming parity.
- Ingest/RBAC/avatar/UI changes should be verified with both automated tests (`jest` / `ctest`) and live browser checks when a server instance is running.
- Remember to hard-refresh open browser tabs after deploying new hashed Angular bundles.

## Documentation Sync Rules

Update only the authoritative documents affected by a change:

- **Feature behavior changed:** update the matching spec in `docs/features/`.
- **Notable release/change:** add an entry to [CHANGELOG.md](CHANGELOG.md).
- **Major architectural decision changed:** add a new ADR in `docs/decisions/` (never delete accepted ADRs; mark superseded ones `Superseded by ADR-NNNN`).
- **Contract, schema, or env var changed:** update [docs/specs/architecture.md](docs/specs/architecture.md) and/or [docs/specs/external-services.md](docs/specs/external-services.md).
- **Privacy/security boundary changed:** update [PRIVACY.md](PRIVACY.md) and/or [SECURITY.md](SECURITY.md).
- **Historical plans/reports:** place in `docs/archive/` with an archive banner rather than mixing with living docs.
- **Core architecture, modules, routes, env vars, or guardrails changed:** update [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) alongside affected `docs/` specs.
