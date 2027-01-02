# Architecture Decision Records (ADRs)

ADRs record **why** the project chose one technical approach over alternatives. Existing accepted ADRs are **never deleted or overwritten** — when changing direction, add a new ADR and update the previous ADR's status to `Superseded by ADR-XXXX`.

## Decision Index

| Number | Decision | Status | Date |
| :--- | :--- | :--- | :--- |
| [0001](./0001-nestjs-typeorm-sqlite-port.md) | Port Kavita v0.9.2.2 backend to NestJS 11 + TypeORM + `better-sqlite3` (WAL) | Accepted | 2026-12-29 |
| [0002](./0002-signalr-json-v1-compat.md) | Implement strict ASP.NET Core SignalR JSON Protocol v1 gateway | Accepted | 2026-12-29 |
| [0003](./0003-ingest-module-and-qt6-client.md) | Place ingest inside `server-nest` and build decoupled C++ Qt 6 + `miniz` desktop client | Accepted | 2026-12-29 |
| [0004](./0004-oidc-pkce-desktop-auth.md) | Use RFC 8252 + OIDC + PKCE (`S256`) + OS Credential Manager for desktop auth | Accepted | 2026-12-29 |
| [0005](./0005-rbac-hierarchy-and-personal-libraries.md) | Use DB-backed `RoleInclusions` DAG, personal libraries, self-registration, and remove invites | Accepted | 2026-12-29 |
| [0006](./0006-scanner-consistency-and-sqlite-scan-lease.md) | Scanner consistency fixes, SQLite atomic scan lease, dynamic `TaskScan`, and single-pass archive inspection | Accepted | 2027-01-01 |
| [0007](./0007-recoverable-media-deletion.md) | Recoverable deletion of library media | Accepted | 2027-01-02 |

## Template (`NNNN-short-title.md`)

```markdown
# ADR-NNNN: <Short Title>

- **Status:** Proposed | Accepted | Superseded by ADR-XXXX
- **Date:** YYYY-MM-DD

## Context

What real problem, constraint, or trade-off drove this decision?

## Decision

What approach was chosen, and which invariants must be preserved?

## Alternatives Considered

- **<Alternative A>:** <Why not chosen.>

## Consequences

- **Benefits:** <...>
- **Trade-offs / Risks:** <...>
- **Follow-ups:** <...>
```
````
