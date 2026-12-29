# External Services & Integrations

> **Applies to:** `server-nest`, `UI/Web`, `client-desktop`, `deploy/vps`
> **Related ADRs:** [ADR-0001](../decisions/0001-nestjs-typeorm-sqlite-port.md), [ADR-0004](../decisions/0004-oidc-pkce-desktop-auth.md)
> **Privacy Summary:** [../../PRIVACY.md](../../PRIVACY.md)

## 1. Service Inventory

Comi Read runs fully **self-contained with zero required external SaaS accounts**. All entries below are optional or infrastructure-level integrations.

| Service / Tool | Role | Requirement | Endpoints / Source | Credentials / Env Vars | Cost / Quota | Fallback / Failure Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **External OIDC IdP** | Optional SSO login for web UI | Optional | Operator-configured issuer | `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_SECRET` (or `appsettings.json`) | Provider-dependent | Reports unconfigured honestly; native login remains available |
| **SMTP Server** | Optional email delivery (password reset / notifications) | Optional | Configured in Admin → Email | Stored in SQLite server settings (masked in API responses) | Provider-dependent | Email send disabled / logged when unconfigured |
| **Upstream Kavita+ / Metadata / Scrobbling APIs** | Legacy compatibility endpoints retained for parity | Optional (unconfigured) | Upstream defaults in compatibility controllers | None bundled | External subscription required | Reports unconfigured (`BLOCKED_EXTERNAL`); never spoofs entitlements |
| **Let's Encrypt / Certbot** | Production HTTPS TLS certificates behind Nginx | Recommended (prod) | ACME HTTP-01 via Nginx | Host `/etc/letsencrypt/` (outside repo) | Free (rate-limited) | Plain HTTP fallback only if TLS omitted (breaks non-loopback RFC 8252 requirements) |
| **7-Zip (`7z`)** | Optional CB7 archive extraction | Optional (unbundled) | Host `PATH` | None | Free | CB7 extraction unavailable when `7z` is missing |
| **`kepubify`** | Optional Kobo EPUB conversion | Optional (unbundled) | Not bundled | None | Free | `EnableKepubify` honestly remains `false` |

*(Note: Comi Read's built-in desktop OAuth/OIDC issuer at `/.well-known/openid-configuration` and `/api/ingest/auth/*` is self-hosted inside `server-nest/` and is not an external service.)*

## 2. Credential & Outbound Data Boundaries

- **Isolation rules:** Optional `INGEST_API_KEY` is scoped exclusively to `/api/ingest/*` and never authenticates general admin routes. Optional external OIDC/SMTP secrets are never forwarded to the desktop client or exposed unmasked via settings APIs.
- **Data sent externally:** With default configuration (`AllowStatCollection = false`), **no** telemetry, reading progress, library metadata, or user credentials leave the server. Outbound calls occur only if an operator explicitly configures OIDC, SMTP, or external metadata/scrobbling integrations.
- **Storage & rotation:** Keep production env vars in a host-only `.env` file (`chmod 0600`) outside the repository. Desktop OAuth tokens live in **Windows Credential Manager** (`ComiRead/Client/<profile>`). Never paste secret values or personal account identifiers into docs or commits.

## 3. Not Directly Used / Transitive & Bundled Notes

- **Package dependencies:** Pinned versions live in `server-nest/package-lock.json` and `UI/Web/package-lock.json`.
- **Vendored C code:** `client-desktop/third_party/miniz/` (MIT license, bundled locally; no external download at build time).
- **Upstream reference clone:** `upstream/Kavita/` is read-only reference material and is not executed or imported at runtime.

## 4. Authoritative References (SSOT)

- Environment variable definitions: `server-nest/src/config/app-config.ts`
- PM2 runtime env loader & Nginx proxy template: `deploy/vps/ecosystem.config.cjs`, `deploy/vps/nginx-comi-read.conf.template`
- Decision context: [../decisions/0001-nestjs-typeorm-sqlite-port.md](../decisions/0001-nestjs-typeorm-sqlite-port.md), [../decisions/0004-oidc-pkce-desktop-auth.md](../decisions/0004-oidc-pkce-desktop-auth.md)
