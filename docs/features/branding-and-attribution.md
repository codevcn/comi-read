# Branding & Upstream Attribution

> **Applies to:** `brand-kit/`, `UI/Web/`, `server-nest/`, `client-desktop/`, and `DESIGN.md`
> **Design System SSOT:** [../../DESIGN.md](../../DESIGN.md)

## 1. Behavior & User Experience

- **Product Identity:** All user-facing product surfaces display **Comi Read** with the **Mascot Manga** logo (black cat `#040403`, mint ears/eyes `#5be2a6` / `#8becc6`, coral diamond earring `#fca28a`).
- **Logo Variants:**
  - **Transparent master (`brand-kit/logos/logo-transparent.png`):** Pure original black cat on alpha-0 background (`1024×1024`, no rim, no box).
  - **Dark-surface transparent (`brand-kit/logos/logo-on-dark-transparent.png`):** Light neutral `#F2F4F3` silhouette preserving dark `#121212` pupils and coral earring for dark canvases.
  - **Universal sticker-rim (`brand-kit/logos/logo-sticker-transparent.png`):** Black cat with thin `#F2F4F3` contour (alpha-0 outside) used in navbar (`28×28`, `logo-64.png?v=2`), login splash (`logo.png?v=2`), desktop app, `favicon.ico`, and `app-icon.ico` so the black silhouette remains crisp on both light and dark surfaces.
  - **Pure vector SVG (`brand-kit/logos/logo.svg`, `UI/Web/src/assets/images/logo.svg`):** 9-path geometric SVG (`1,351 B`, zero embedded raster).
  - **Adaptive favicon (`UI/Web/src/assets/icons/favicon.svg`):** Switches head fill automatically via `@media (prefers-color-scheme: dark)`.
  - **Apple Touch Icon (`apple-touch-icon.png`):** Opaque `#FFFFFF` `180×180` canvas per iOS requirements.
- **Native Windows Icons:** `app-icon.ico` (`16/24/32/48/64/128/256`) is embedded into both `comiread-gui.exe` and `comiread-cli.exe` via Windows `.rc` files, applied at `QApplication` level (`app.setWindowIcon`), and copied to `dist/comi-read-client/app-icon.ico` for future installers/shortcuts.
- **Centralized Upstream Attribution:** Kavita credit is concentrated in **Settings → Original Project → About Kavita** (`/settings#admin-original-project`, localized in Vietnamese as **Dự án gốc → Giới thiệu Kavita**). The legacy `#admin-kavitaplus` fragment redirects there automatically. The page contains zero admin-only APIs and is visible to **all authenticated users** (`Admin` and non-admin `User` alike).

## 2. Contracts, Configuration & Constraints

- **Web icon cache-busting:** `UI/Web/src/index.html` and `dark.scss` append `?v=2` on favicon/manifest/login logo references.
- **PWA manifest:** `UI/Web/src/site.webmanifest` exposes `192x192`, `256x256`, and `512x512` icons (`purpose: "any"`).
- **Swagger UI:** Configured with `customSiteTitle: 'Comi Read API Docs'` and `customfavIcon: '/assets/icons/favicon-32x32.png?v=2'` (active only when `ENABLE_SWAGGER=true`).
- **Legal preservation:** GNU GPL-3.0 `LICENSE` and upstream attribution links (`github.com/Kareadita/Kavita`, `kavitareader.com`, `wiki.kavitareader.com`) must remain intact.

## 3. Key Source Files

- `brand-kit/brand-kit.json`, `brand-kit/README.md`, `brand-kit/installer/app-icon.ico`
- `UI/Web/src/index.html`, `UI/Web/src/site.webmanifest`, `UI/Web/src/assets/{images,icons}/`
- `UI/Web/src/app/admin/original-project/`
- `UI/Web/src/app/sidenav/preference-nav/preference-nav.component.ts`
- `UI/Web/src/app/settings/_components/settings/settings.component.html`
- `UI/Web/src/app/nav/_components/nav-header/nav-header.component.{html,scss}`
- `UI/Web/src/theme/themes/dark.scss`
- `client-desktop/src/{gui,cli}/app.rc`, `client-desktop/src/gui/resources/{app-icon.png,app-icon.ico}`
