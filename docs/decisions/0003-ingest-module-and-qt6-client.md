# ADR-0003: In-Process Ingest Module & Decoupled C++ Qt 6 + `miniz` Desktop Client

- **Status:** Accepted
- **Date:** 2026-12-29

## Context

Upstream Kavita expects operators to manually organize files on the server filesystem. Comi Read needed a user-friendly upload pipeline for local archives and chapter folders (including third-party automation pipelines) that runs comfortably on a memory-constrained VPS (~2 GiB RAM).

## Decision

- Place the upload/validation pipeline as an **in-process NestJS module** (`server-nest/src/modules/ingest/`) rather than deploying a separate microservice.
- Build the Windows desktop uploader (`client-desktop/`) in **C++20 with Qt 6 (`Core`, `Network`, `Widgets`) + vendored `miniz`** using CMake/Ninja:
  - Separate a headless static core library (`comi_ingest_core`) with zero GUI dependency.
  - Ship two executables from that shared core: `comiread-cli.exe` (scriptable for third-party tools) and `comiread-gui.exe` (drag-and-drop, tray icon, folder auto-watch).
- Stream uploads in chunks (`PUT /api/ingest/sessions/:id/chunks/:index`) with Nginx `proxy_request_buffering off`, SHA-256 checks, magic-byte validation, archive bomb limits, and disk free-space guards before committing to the target library and queueing a scan job.

## Alternatives Considered

- **Standalone upload microservice (Go/Rust/Node):** Rejected due to extra RAM, deployment, and auth coordination overhead on a small VPS.
- **Electron desktop app:** Rejected due to heavy memory/bundle footprint.
- **Heavy C++ dependency stack (`vcpkg` + `libcurl` + `libzip` + OpenSSL):** Rejected because Qt 6 `QNetworkAccessManager` (Windows SChannel TLS) + single-pair vendored `miniz` covers HTTP/TLS, JSON, SHA-256 (`QCryptographicHash`), async I/O, and ZIP/CBZ cleanly.

## Consequences

- **Benefits:** Low VPS RAM overhead; third-party tools integrate directly via `comiread-cli.exe --json`; GUI shell can be updated or replaced without rewriting packing/upload logic.
- **Trade-offs / Risks:** Windows builds require MSYS2 UCRT64 Qt 6 toolchain and bundling Qt/MinGW DLLs via `windeployqt6` (~83 MB packaged directory).
- **Follow-ups:** Evaluate an optional Windows installer script (tracked in [../roadmap.md](../roadmap.md)).
