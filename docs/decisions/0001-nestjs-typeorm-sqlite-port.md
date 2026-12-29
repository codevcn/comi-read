# ADR-0001: Port Kavita v0.9.2.2 Backend to NestJS 11 + TypeORM + SQLite (WAL)

- **Status:** Accepted
- **Date:** 2026-12-29

## Context

Comi Read needed to replace the ASP.NET Core / C# Kavita backend with a standalone Node.js / TypeScript server requiring zero .NET runtime, while preserving functional compatibility with the Angular 22 web client and legacy Kavita SQLite databases.

## Decision

- Implement `server-nest/` as a **NestJS 11 modular monolith** (TypeScript 5.8 strict, Express 5 adapter) with a separate optional worker entrypoint (`src/worker.ts`).
- Use **TypeORM 0.3 + `better-sqlite3`** in WAL mode (`PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `synchronize: false`) with explicit versioned migrations under `server-nest/src/infrastructure/database/migrations/`.
- Keep the pinned upstream Kavita clone read-only at `upstream/Kavita/` (`7acdd6beb24dac96c775f9f88b48868234e19efe`) and OpenAPI/parity snapshots immutable under `contracts/upstream/`.
- Retain GNU GPL-3.0 licensing (`LICENSE`) and default outbound telemetry (`AllowStatCollection`) to `false`.
- Use Node-native/WASM media libraries (`sharp`, `yauzl`, `node-unrar-js`, `tar`, `pdf-lib`, `fast-xml-parser`, `archiver`) instead of external .NET dependencies.

## Alternatives Considered

- **Line-by-line C# translation:** Rejected because ASP.NET idioms obscure maintainability in TypeScript.
- **Separate Postgres/Redis requirement:** Rejected to preserve self-hosted single-node simplicity and low-RAM VPS operation.
- **Rewriting the Angular 22 UI immediately:** Rejected to keep initial port scope controlled and use the existing UI as an integration client.

## Consequences

- **Benefits:** Zero .NET runtime in production; fast standalone startup; clean migration path from legacy Kavita SQLite via `migrate:kavita` (read-only source check); single-node low-memory footprint.
- **Trade-offs / Risks:** Native addon builds (`better-sqlite3`, `sharp`) depend on compatible Node LTS ABI (`>=22.0.0`); `migrationsTransactionMode: 'each'` is required for SQLite table-rebuild migrations toggling `foreign_keys`.
- **Follow-ups:** Keep `contracts/upstream/` unchanged; run differential `.NET` oracle testing when a host with .NET SDK or Docker becomes available.
