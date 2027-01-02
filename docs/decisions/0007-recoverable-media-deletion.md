# ADR-0007: Recoverable deletion of library media

- **Status** Accepted
- **Date** 2027-01-02

## Context

Deleting catalog rows left source files in the library. The next scan could recreate the content with new IDs, while the original reading progress and bookmarks were already gone.

## Decision

Administrator deletion runs on the existing scan queue with scans and hash-chapter ingest. Move only the selected catalog files to the reserved `.comiread-trash` directory in each owning library root. Keep their original relative paths. A same-filesystem rename avoids copying media and permits rollback. Shared files, overlapping library roots and linked paths are refused.

Write a move journal before moving files. Commit the catalog changes and the job receipt in one SQLite transaction. Restore the moves on failure. A retried job uses the receipt to distinguish a committed deletion from one interrupted before commit. The scanner skips the reserved directory on both full and scoped scans.

## Consequences

The API still waits for the commit and returns its existing success value. Renaming requires write access to the library and fails if the trash and the source are on different filesystems. Operators manage trash retention and can recover media files without recovering the old catalog IDs, progress or bookmarks.
