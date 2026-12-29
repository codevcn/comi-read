# Libraries, Scanner, Reader & Realtime

> **Applies to:** `server-nest` (`library`, `scanner`, `reader`, `catalog`, `integrations`, `scheduler`) and `UI/Web`
> **Related ADRs:** [ADR-0001](../decisions/0001-nestjs-typeorm-sqlite-port.md), [ADR-0002](../decisions/0002-signalr-json-v1-compat.md), [ADR-0005](../decisions/0005-rbac-hierarchy-and-personal-libraries.md)

## 1. Behavior & User Experience

- **System vs. Personal Libraries:**
  - `Admin` libraries have `ownerUserId = NULL` (system-scoped).
  - Non-admin users with the `Library` role can create isolated personal libraries (`ownerUserId = <userId>`), capped at **`MAX_PERSONAL_LIBRARIES_PER_USER = 5`** per account, stored strictly under `<librariesRoot>/users/<userId>/<slug>`.
  - Saving a new library in the modal automatically creates the target directory on disk if it does not yet exist.
  - Unique library names are indexed independently for system libraries (`IX_Library_System_Name`) and per-owner personal libraries (`IX_Library_Owner_Name`).
- **Media Formats & Parsing:** Supports all 6 Kavita library types (`Manga`, `Comic`, `ComicVine`, `Image`, `Book`, `LightNovel`), decimal/range/special chapter numbering, multilingual volume markers (incl. Thai/Russian/Japanese/Korean), `ComicInfo.xml` precedence, and metadata locks.
- **Scanner & Folder Watcher:** Durable SQLite-backed `JobQueueService` with single-concurrency `scan` mutex, incremental size+mtime skip, crash recovery, missing-root deletion safeguard, and `chokidar` folder watching (`Automatic`/`FileWatcher`/`Polling`/`Off`, 30s debounce / 10m cap).
- **Reader & Catalog:** `Reader/image` (CBZ/ZIP via `yauzl`, CBR/RAR via WASM `node-unrar-js`, CBT/tar via `tar`, raw images), `Reader/pdf` (HTTP Range `206` streaming via `pdf-lib`), sanitized EPUB reader (`<script>`/`<iframe>`/inline handlers stripped), reading progress, bookmarks, `DownloadRole`-gated ZIP downloads, smart filters, collections, reading lists (CBL export), ratings, reviews, and annotations.
- **Integrations & Realtime:** OPDS Atom XML (ACL-filtered), KOReader sync, Tachiyomi progress sync, Kobo routes, and strict **SignalR JSON Protocol v1** (`/hubs/messages/negotiate`, WebSocket + SSE fallback, `\x1e` framing).

## 2. Contracts, Configuration & Constraints

- **ACL enforcement:** Per-library access and age-rating restrictions apply across REST, covers, reader pages, search, OPDS, and SignalR events.
- **Special parser sentinels:** Default chapter / loose-leaf volume = `-100000`; special volume = `100000` (`ParserConstants`).
- **Unbundled formats / external features:** CB7 requires an optional external `7z` binary; `kepubify` is not bundled (`EnableKepubify = false`). See [../specs/external-services.md](../specs/external-services.md).
- **Key env vars:** `COMI_LIBRARIES_ROOT`, `COMI_CONFIG_DIR`, `CACHE_SIZE_MB` (default `75`).

## 3. Key Source Files

- `server-nest/src/modules/library/library.controller.ts`
- `server-nest/src/modules/scanner/scanner.service.ts`
- `server-nest/src/modules/reader/`
- `server-nest/src/modules/catalog/`
- `server-nest/src/modules/integrations/external.controllers.ts`
- `server-nest/src/infrastructure/media/`
- `server-nest/src/infrastructure/queue/job-queue.service.ts`
- `server-nest/src/infrastructure/realtime/signalr.service.ts`
- `server-nest/test/e2e/comi-read.e2e.spec.ts`
