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
# Docs drift check (repo root, read-only)
node scripts/check-doc-drift.js
```

See [docs/guides/local-development.md](docs/guides/local-development.md), [docs/guides/deployment-and-ops.md](docs/guides/deployment-and-ops.md), and [docs/guides/documentation-map.md](docs/guides/documentation-map.md) for full details and parameters.

## Verification Limits

- Hosts without the **.NET SDK** or **Docker** cannot run a live upstream `.NET` differential oracle or container image build; report those gaps honestly instead of assuming parity.
- Ingest/RBAC/avatar/UI changes should be verified with both automated tests (`jest` / `ctest`) and live browser checks when a server instance is running.
- Remember to hard-refresh open browser tabs after deploying new hashed Angular bundles.

## Documentation Sync Rules

Follow the single routing map in [docs/guides/documentation-map.md](docs/guides/documentation-map.md) for **No-Doc / Fix / Update / Scale** classification, exact SSOT target files (including version bumps, migrations, env vars, tests, security/privacy, and ADRs), and anti-bloat rules.

- Never delete accepted ADRs in `docs/decisions/` (mark superseded ones `Superseded by ADR-NNNN`).
- Keep `PROJECT_CONTEXT.md` concise (**replace, do not append**; link to SSOTs instead of copying).
- Run `node scripts/check-doc-drift.js` after doc-, version-, schema-, test-, or route-affecting changes.
