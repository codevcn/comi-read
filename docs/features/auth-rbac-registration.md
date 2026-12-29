# Authentication, RBAC Hierarchy & Self-Registration

> **Applies to:** `server-nest` (`auth`, `library`) and `UI/Web` (`registration`, `admin`, `profile`)
> **Related ADRs:** [ADR-0001](../decisions/0001-nestjs-typeorm-sqlite-port.md), [ADR-0004](../decisions/0004-oidc-pkce-desktop-auth.md), [ADR-0005](../decisions/0005-rbac-hierarchy-and-personal-libraries.md)

## 1. Behavior & User Experience

- **First-run setup & login:** Race-safe initial admin registration, JWT access + refresh token rotation, ASP.NET Core Identity PBKDF2 v2/v3 compatible password hashing, and `x-api-key` AuthKeys (`image-only`, `opds`, `Kobo Sync`).
- **Public self-registration:** Controlled by the `AllowPublicRegistration` server setting (`GET /api/Settings/registration-status` returns `{ enabled: boolean }`). Newly registered users receive the `User` role automatically.
- **Unauthenticated redirect UX:** Redirecting unauthenticated visitors from `/` to `/login` does **not** emit a premature error toast. Login splash fills `100dvh` cleanly without horizontal or vertical scrollbars.
- **Dynamic RBAC hierarchy (`13` roles):** Direct roles assigned to a user expand into effective roles by traversing the `RoleInclusions` table via cycle-safe BFS (`RoleHierarchyService`) with cache invalidation on mutation.
  - **`User`** includes: `Login`, `Download`, `Bookmark`, `Change Password`, `Change Restriction`, `Promote`, `Library`, `Upload`.
  - **`Admin`** includes all roles **except** `Read Only` and `Pleb` (`User`, `Library`, `Upload`, `Assign`, `Login`, `Download`, `Bookmark`, `Change Password`, `Change Restriction`, `Promote`).
- **`Assign` anti-escalation:** Holders of `Assign` can manage other accounts' roles only within the boundary of their own effective roles (they cannot elevate privileges beyond their own or strip restricted admin privileges).
- **Invite User removed:** All 4 legacy invite/confirmation endpoints (`POST /api/Account/invite`, `GET /api/Account/invite-url`, `POST /api/Account/resend-confirmation-email`, `POST /api/Account/confirm-email`) and their Angular views (`invite-user`, `confirm-email`) are removed and return `404`.
- **Profile avatars:** Uploaded avatars are center-cropped to `400×400` PNG squares, served with `Cache-Control: private, no-cache` + `ETag`, versioned reactively via `&v=` in `ImageService` (persisted in `localStorage['comiread-user-cover-versions']`), and provide loading/success feedback with persistent edit/reset controls.

## 2. Contracts, Configuration & Constraints

- **Role Management API (`Admin` only):**
  - `GET /api/Roles` — returns role graph (`roles[]`, `inclusions[]`).
  - `POST /api/Roles` — creates a role (`1–48` chars, normalized uppercase).
  - `POST /api/Roles/inclusions` — adds `{ parentRoleId, childRoleId }` (rejects self-loops and cycles with `400`).
  - `DELETE /api/Roles/inclusions?parentRoleId=&childRoleId=` — removes inclusion edge.
- **Schema:** Table `RoleInclusions` (`parentRoleId`, `childRoleId`, `CHECK (parentRoleId <> childRoleId)`, composite PK, `ON DELETE CASCADE`) created by `1700000000002-RoleHierarchyAndLibraryOwner.ts`.
- **Key env vars:** `JWT_SECRET` (auto-persisted to `<configDir>/.jwt-secret` if unset), `JWT_ACCESS_TTL` (default `7d`), `JWT_REFRESH_DAYS` (default `7`).

## 3. Key Source Files

- `server-nest/src/common/constants.ts` (`PolicyConstants`, `DEFAULT_ROLE_INCLUSIONS`)
- `server-nest/src/modules/auth/role-hierarchy.service.ts`
- `server-nest/src/modules/auth/role.controller.ts`
- `server-nest/src/modules/auth/auth.service.ts`
- `server-nest/src/infrastructure/database/migrations/1700000000002-RoleHierarchyAndLibraryOwner.ts`
- `server-nest/src/infrastructure/media/image.service.ts`
- `UI/Web/src/app/registration/`
- `UI/Web/src/app/admin/{manage-users,edit-user,manage-settings}/`
- `UI/Web/src/app/profile/_components/profile-image/`
- `server-nest/test/e2e/rbac-registration-upload.e2e.spec.ts`
