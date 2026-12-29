# ADR-0004: RFC 8252 + OIDC + PKCE (`S256`) & OS Credential Manager for Desktop Auth

- **Status:** Accepted
- **Date:** 2026-12-29

## Context

Desktop end users should not have to copy raw server API keys from configuration files or run manual commands to authenticate `comiread-cli.exe` or `comiread-gui.exe`.

## Decision

Implement standard browser-based native-app authentication in `server-nest/src/modules/ingest/ingest-auth.{controller,service}.ts`, `UI/Web/src/app/registration/_components/cli-authorize/`, and `client-desktop/src/core/{browser_auth,config_store}.cpp`:

- **RFC 8252 Authorization Code Flow + PKCE (`S256`)** via the OS default browser.
- Generate fresh `code_verifier`, `state`, and `nonce` per login session; bind callback HTTP server strictly to loopback on an ephemeral port and close immediately after callback or timeout.
- Expose `/.well-known/openid-configuration`, `/.well-known/jwks.json`, `/api/ingest/auth/authorize` (requires `Upload` role), `/token` (form-urlencoded + JSON, refresh rotation), `/revoke` (RFC 7009), `/userinfo`, `/whoami`, and `/logout`.
- Sign `id_token` with RS256 and validate issuer/audience/nonce.
- Store tokens in **Windows Credential Manager** on Windows (`ComiRead/Client/<profile>`).
- Keep optional `INGEST_API_KEY` env var strictly scoped to `/api/ingest/*` for headless server-to-server automation.

## Alternatives Considered

- **Manual API key paste for end users:** Rejected due to poor UX and higher key-leakage risk.
- **Custom username/password prompt inside desktop app:** Rejected to reuse web sessions safely and avoid storing user passwords in desktop clients.

## Consequences

- **Benefits:** Modern browser-based login experience; zero manual key handling for end users; instant session revocation on logout; least-privilege scoping via `Upload` role.
- **Trade-offs / Risks:** Production deployments must serve over HTTPS; non-Windows desktop builds currently fall back to `QSettings` until platform keychain backends are added.
- **Follow-ups:** Ensure production reverse proxy forwards `X-Forwarded-Proto` and sets `PUBLIC_URL` accurately for OIDC issuer discovery.
