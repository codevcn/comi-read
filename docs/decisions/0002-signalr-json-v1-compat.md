# ADR-0002: Implement Strict ASP.NET Core SignalR JSON Protocol v1 Gateway

- **Status:** Accepted
- **Date:** 2026-12-29

## Context

The Angular 22 web client (`UI/Web/`) connects to realtime events using `@microsoft/signalr` expecting ASP.NET Core SignalR negotiation, framing, and authentication semantics (`/hubs/messages/negotiate`, WebSocket + SSE fallback, `\x1e` record separators).

## Decision

Implement a dedicated SignalR JSON Protocol v1 gateway (`server-nest/src/infrastructure/realtime/signalr.service.ts`) attached directly to the NestJS HTTP server:

- Support `POST /hubs/messages/negotiate` with WebSocket and SSE fallback.
- Enforce `\x1e` JSON framing (`{"protocol":"json","version":1}\x1e` → `{}\x1e`).
- Authenticate connections via JWT and apply per-user, admin, and library ACL filters before emitting events.

## Alternatives Considered

- **Replacing `@microsoft/signalr` with Socket.IO:** Rejected because it would require rewriting frontend event plumbing across dozens of Angular components and breaking upstream client compatibility.

## Consequences

- **Benefits:** Zero changes required to `@microsoft/signalr` client flows; ACL-scoped live updates for scans, online users, downloads, and tasks.
- **Trade-offs / Risks:** Nginx reverse proxy must configure WebSocket `Upgrade`/`Connection` headers and extended `proxy_read_timeout` on `/hubs/`.
- **Follow-ups:** Keep SignalR JSON v1 handshake covered in E2E tests (`server-nest/test/e2e/comi-read.e2e.spec.ts`).
