# ADR-0005: DB-Backed `RoleInclusions` DAG, Multi-Tenant Personal Libraries & Invite Removal

- **Status:** Accepted
- **Date:** 2026-12-29

## Context

Comi Read evolved from a single-admin invite-only server into a multi-user platform where users can self-register, manage their own isolated libraries, and upload comics via desktop clients, while avoiding hardcoded role-bundle logic.

## Decision

- Replace hardcoded role expansion with a **database table `RoleInclusions`** (migration `1700000000002-RoleHierarchyAndLibraryOwner.ts`), evaluated via cycle-safe BFS in `RoleHierarchyService` with cache invalidation on mutation and admin API endpoints at `/api/Roles`.
- Introduce 4 new roles (`User`, `Library`, `Upload`, `Assign`) alongside the 9 upstream roles (`13` total):
  - `User` inherits `Login`, `Download`, `Bookmark`, `Change Password`, `Change Restriction`, `Promote`, `Library`, and `Upload`.
  - `Admin` inherits all roles except `Read Only` and `Pleb`.
- Enforce **anti-escalation** so `Assign` holders cannot grant or revoke privileges outside their own effective roles.
- Enable toggleable **public self-registration** (`AllowPublicRegistration`), assigning `User` to newly registered accounts, and **completely remove the Invite User flow** (4 API endpoints + frontend invite/confirm-email components).
- Add **`Library.ownerUserId`** (`NULL` for system libraries), enforce `MAX_PERSONAL_LIBRARIES_PER_USER = 5`, isolate non-admin library roots to `<librariesRoot>/users/<userId>/<slug>`, and auto-create directories on save.

## Alternatives Considered

- **Hardcoded role arrays in TypeScript guards:** Rejected because operators could not evolve role hierarchies dynamically.
- **Keeping Invite User alongside self-registration:** Rejected as redundant attack surface and user-requested removal.
- **Shared global library root for self-registered users:** Rejected to prevent cross-user path collisions and accidental access leaks.

## Consequences

- **Benefits:** Flexible, auditable permission inheritance; self-service onboarding; safe multi-tenant personal libraries with hard filesystem isolation and quotas.
- **Trade-offs / Risks:** Any future role check must read effective roles from `RoleHierarchyService` (never raw direct role rows); `Library` unique-name indexes are scoped separately for system vs. owned libraries.
- **Follow-ups:** Keep `rbac-registration-upload.e2e.spec.ts` passing on all auth, role, or library mutations.
