# Public Landing Page & Admin Customize UI

> **Applies to:** `server-nest` (`admin`), `UI/Web` (`landing`, `admin/manage-landing-carousel`, `shared/three`)
> **Privacy & Security Boundaries:** [../../PRIVACY.md](../../PRIVACY.md) · [../../SECURITY.md](../../SECURITY.md)

## 1. Behavior & User Experience

- **Public Landing Page (`/`):** Lazy-loaded outside `authGuard` (authenticated visitors redirect to `/home`), bilingual VI/EN, reader-facing copy without technical/CLI jargon.
  - Active sections (6): `#hero`, `#reading`, `#upload` (single extensible multi-OS card linking Windows to `ComiRead-Setup-0.4.2.exe`), `#privacy` (personal-shelf & age-rating details folded here), `#start`, and `#closing` (`#pillars` and `#libraries` were removed).
  - Visual runtime: guest navigation skips Angular route preloading; hero text and controls paint before GSAP `ScrollTrigger` (with debounced `ResizeObserver` refresh) and the shared Three.js scene (`hero-three-scene.ts`, `mode: 'hero'` on `/` and `mode: 'ambient'` pointer-parallax backdrop across the 6 `app-splash-container` auth screens, falling back cleanly under `prefers-reduced-motion`).
  - Featured showcase bands: **Hero continue-reading**, **Curved Cover Carousel** (`LandingCoverCarouselComponent`, viewport-triggered cover loading, cyclic repeat to `10` cards, momentum drag, hover pause, hides when empty), and **Most-viewed 3D Bookshelf** (`LandingBookShelfComponent`, borderless full-bleed stage auto-ranked over `isShared = true`, hides when empty).
- **Admin Customize UI (`/settings#admin-customize-ui`, `Role.Admin` only):** `ManageLandingCarouselComponent` provides 3 tabs:
  1. **Continue reading (Hero)** — manual curation of up to `3` system/admin series (defaults to the 3 showcase titles when unconfigured; UI falls back to bundled artwork if empty/unavailable).
  2. **Curved Carousel** — manual curation of up to `20` system/admin series with search, pagination, reorder, remove, and shared/private/age-rating badges.
  3. **Most-viewed (3D)** — automatic ranking controls (`enabled`, `7d` / `30d` / `all`, `limit 1–10`, `hideMature`) plus an Admin-only preview showing view counts.

## 2. Contracts, Configuration & Constraints

- **Server Settings (`server-nest/src/common/enums.ts`):**
  - `49` (`LandingCarouselSeriesIds`) — curated carousel series IDs (max `20`).
  - `50` (`LandingShelfSeriesIds`) — legacy/unused enum entry kept for numbering stability.
  - `51` (`LandingShelfConfig`) — `{ enabled, timeframe: '7d' | '30d' | 'all', limit: 1..10, hideMature }`.
  - `52` (`LandingHeroSeriesIds`) — curated hero series IDs (max `3`).
- **Endpoints (`landing-carousel.controller.ts`):**
  - Admin (`@RequireRoles(Admin)`): `api/admin/landing-hero`, `api/admin/landing-carousel` (both expose `GET`, `GET /candidates`, `PUT`), and `api/admin/landing-shelf` (`GET`, `PUT`).
  - Public (`@Public()`): `api/public/landing-hero`, `api/public/landing-carousel`, `api/public/landing-shelf` (each exposes `GET` and `GET /cover?seriesId=...`).
- **Caching, Ranking & Allowlist Guarantees:**
  - Public JSON payloads cache in memory for `5m` (invalidated immediately on Admin `PUT`), emit `Cache-Control: no-cache` and `X-Robots-Tag: noindex, nofollow`.
  - Public cover endpoints enforce strict per-slot allowlist membership and return `Cache-Control: public, max-age=3600` + `X-Robots-Tag: noindex, nofollow`.
  - Unconfigured `hero` resolves up to `3` matching system/admin titles (`Higan de Rendezvous`, `MURCIÉLAGO`, `Kono Koi, Ittan Mochikaerasete Itadakimasu!`), preferring items with covers and `isShared = true` links.
  - `shelf` aggregates strictly over `isShared = true` community libraries (`views > 0`, no backfill) from `SeriesMetricTotals` (`all`) or `SeriesDailyMetric` (`7d` / `30d`), omits raw view counts publicly, trims `summary` to `320` chars, and caps `genres` at `4`.

## 3. Key Source Files

- `server-nest/src/modules/admin/landing-carousel.controller.ts`
- `server-nest/src/common/enums.ts` (`ServerSettingKey` `49`–`52`)
- `server-nest/test/e2e/landing-carousel.e2e.spec.ts`
- `UI/Web/src/app/_services/landing-carousel.service.ts`
- `UI/Web/src/app/landing/` (`landing-page.component.*`, `landing-cover-carousel/`, `landing-book-shelf/`)
- `UI/Web/src/app/admin/manage-landing-carousel/`
- `UI/Web/src/app/shared/three/hero-three-scene.ts`
