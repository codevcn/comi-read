# Security Policy & Trust Boundaries

This document summarizes **Comi Read**'s implemented security boundaries and responsible reporting guidance. It contains no secret values or deployment credentials.

## Reporting a Vulnerability

If you discover a security issue in a deployment or in this codebase, do **not** open a public issue containing exploit payloads, tokens, or user data. Contact the repository maintainer privately with:

- Affected component (`server-nest/`, `UI/Web/`, `client-desktop/`, or `deploy/`).
- Steps to reproduce or proof-of-concept request/response (with credentials redacted).
- Expected vs. actual security impact.

## Implemented Security Boundaries

| Boundary | Control | Source Anchor |
| :--- | :--- | :--- |
| **Authentication & Passwords** | Deny-by-default global guard; JWT access + refresh token rotation; ASP.NET Core Identity PBKDF2 v2/v3 compatibility; `x-api-key` AuthKeys | `server-nest/src/modules/auth/` |
| **Authorization & RBAC** | DB-backed `RoleInclusions` graph with cycle protection; per-library ACL and age-rating filters across REST, covers, pages, search, OPDS, and SignalR; `Assign` anti-escalation | `server-nest/src/modules/auth/role-hierarchy.service.ts` |
| **Multi-Tenant Library Isolation** | Non-admin personal libraries (`Library.ownerUserId`) are strictly confined to `<librariesRoot>/users/<userId>/<slug>` with per-account quota (`5`) | `server-nest/src/modules/library/library.controller.ts` |
| **Desktop OAuth / OIDC** | RFC 8252 browser Authorization Code Flow with **PKCE (`S256`)**, loopback redirect only, fresh `state`/`code_verifier`, RS256 `id_token`, revocation endpoint (`/api/ingest/auth/revoke`), and OS storage via **Windows Credential Manager** | `server-nest/src/modules/ingest/ingest-auth.controller.ts`, `client-desktop/src/core/config_store.cpp` |
| **Scoped Ingest API** | Optional `INGEST_API_KEY` env var is scoped solely to `/api/ingest/*` (never valid for general admin routes); `authorize` requires the `Upload` role | `server-nest/src/modules/ingest/ingest.guard.ts` |
| **Filesystem & Archive Safety** | Canonical path containment and symlink checks (`resolveContainedPath`); Zip Slip rejection; XML entity expansion disabled (`processEntities: false`); archive entry (`10,000`), single-entry (`128 MiB`), and total uncompressed (`2 GiB`) limits; magic-byte and SHA-256 verification. Hash-addressed chapter replacement checks the previous archives' identity and digest and refuses overlapping library roots or linked paths. | `server-nest/src/common/path-safety.ts`, `server-nest/src/modules/ingest/ingest.service.ts` |
| **Remote Cover Fetch (SSRF Guard)** | Admin-only `/api/upload/upload-by-url` restricts schemes (`http`/`https`) and ports (`80`/`443`), rejects credentials/local hostnames/private/loopback/link-local/CGNAT/metadata IPs (IPv4 & IPv6, including `::ffff:` mapped), pins DNS-resolved IPs per hop to block rebinding, caps redirects (`3`), timeout (`10s`), size (`10 MB`), and validates raster image bytes via `sharp` | `server-nest/src/common/safe-fetch.ts`, `server-nest/src/modules/integrations/external.controllers.ts` |
| **Public Landing Showcase** | Admin-only `api/admin/landing-hero`, `api/admin/landing-carousel`, and `api/admin/landing-shelf` (`Role.Admin`) restrict selection/ranking to system/admin libraries (`hero <= 3`, `carousel <= 20`) or `isShared = true` community libraries (`shelf <= 10`); public `api/public/landing-hero`, `api/public/landing-carousel`, and `api/public/landing-shelf` return minimal cached metadata only, prefer `isShared = true` links, omit raw view counts, emit `X-Robots-Tag: noindex, nofollow`, and enforce separate per-slot cover allowlists | `server-nest/src/modules/admin/landing-carousel.controller.ts` |
| **HTTP & Content Headers** | `helmet` headers, `X-Robots-Tag: noindex,nofollow`, `frame-ancestors 'none'` unless `ALLOW_IFRAMING=true`, EPUB script/iframe/inline-handler sanitization, secret masking in admin settings | `server-nest/src/main.ts` |
| **Secrets & Runtime Config** | `.jwt-secret` auto-generated with mode `0600` when `JWT_SECRET` is unset; server `.env` kept outside the repository; Swagger disabled unless `ENABLE_SWAGGER=true` | `server-nest/src/config/app-config.ts` |

## Known Limitations & Operator Responsibilities

- Admin media deletion moves only cataloged files inside their owning library root. It refuses linked paths, shared files and overlapping libraries. Restrict OS write access to library and server trash directories to trusted accounts.
- Deploy behind HTTPS (e.g., Nginx + TLS) in production; RFC 8252 browser flows require HTTPS on non-loopback origins.
- On non-Windows hosts, `client-desktop` falls back from Windows Credential Manager to `QSettings`; treat desktop config files as sensitive on non-Windows OSes.
- External SaaS integrations (OIDC IdP, SMTP, optional external metadata/scrobbling) rely on operator-supplied credentials stored strictly outside the repository.
- See [docs/specs/external-services.md](docs/specs/external-services.md) for outbound data boundaries.
