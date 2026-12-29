---
version: alpha
name: Comi Read Web UI
description: "Design system documentation for the Comi Read Angular 22 + Bootstrap 5.3 dark-first reading and library-management UI (forked from Kavita v0.9.2.2)."
---

# Comi Read Design System (`DESIGN.md`)

> **Audit status:** Draft extracted directly from the current codebase (`UI/Web/`) and live desktop (`1440×900`) / mobile (`390×844`) inspection on `http://localhost:5000`. Existing inconsistencies are documented faithfully and have **not** been altered or normalized. Confirm open decisions in **Audit Notes & Open Decisions** before treating this file as the binding SSOT.

## Overview

The frontend is a **dark-first, content-dense digital reading and media-library web application** built with Angular 22, Bootstrap 5.3.8, `@ng-bootstrap/ng-bootstrap` 21, and Font Awesome 7.3.1. Its aesthetic prioritizes artwork-first browsing (cover carousels and ambient cover-derived background gradients via ColorScape) over heavy chrome.

- **Visual personality:** Utilitarian, dark-slate, low-glare, cover-forward. Neutral charcoal surfaces recede so manga, comic, book covers, and emerald primary accents carry focus.
- **Target audience:** Self-hosted readers and library administrators managing large personal collections of manga, comics, light novels, EPUBs, PDFs, and image galleries across desktop and mobile devices.
- **Theming model:** CSS custom properties on `:root, :root .default` in `@UI/Web/src/theme/themes/dark.scss`, overridden dynamically by `ThemeService` (`@UI/Web/src/app/_services/theme.service.ts`) and cover-derived ColorScape RGB variables via `ColorscapeService` (`@UI/Web/src/app/_services/colorscape.service.ts`). Only one built-in stylesheet theme (`dark`) is present in source; no built-in light theme stylesheet exists in `UI/Web/src/theme/themes/`.
- **Branding note:** Primary UI branding uses **Comi Read** (`<title>Comi Read</title>` in `@UI/Web/src/index.html`, `"name": "Comi Read"` in `@UI/Web/src/site.webmanifest`, navbar/splash wordmark `Comi Read`, and the **Manga Cat mascot** brand assets in `brand-kit/`, `UI/Web/src/assets/images/`, `UI/Web/src/assets/icons/`, and `client-desktop/src/gui/resources/`). Upstream **Kavita** attribution is centralized exclusively under **Settings → Original Project → About** (`/settings#admin-original-project`, `@UI/Web/src/app/admin/original-project/original-project.component.html`). Legacy `#admin-kavitaplus` redirects there automatically.

## Colors

The active default theme is dark-only, rooted in Material-style dark elevation grays (`#121212`–`#373737`), a black top navbar, neutral off-white body text (`#efefef`), and an emerald-mint accent (`#4ac694`).

- **Primary (`#4ac694`):** Core brand accent for active tabs/nav indicators, primary buttons, progress bars, checkboxes/radios/switches, active pagination, rating stars, and library/archive badges. Darker shades (`#3B9E76`, `#338A67`, `#25624A`) handle hover, active, progress, and border states.
- **Secondary (`#6c757d` & alt `#424c72`):** Utilized for secondary solid/outline buttons (`#6c757d`) and the `.btn.btn-secondary.alt` variant (`#424c72`).
- **Semantic Status:** Danger/Error (`#BD362F`, accent `#ea0d02`, hover `#9a2a24`), Warning (`#dd9f50`, bright button fill `#ffc107`, toast `#F89406`), Info (`#2F96B4`, soft `#b6d4fe`), and Success/Online (`#22c55e`). Live inspection on `/profile/1#stats-tab` also observed a component-level pill badge fill of `#1f9d5a` (`rgb(31, 157, 90)`).
- **Neutral Dark Surfaces:** Base theme defines `--bs-body-bg: #1f2020`, while the live `<body>` carries Bootstrap's `bg-dark` class, computing to `#212529` (`rgb(33, 37, 41)`). Modal (`#202122`, footer `#292929`), input (`#343a40`), navbar (`#000000`), and ColorScape defaults (`rgb(38, 38, 38)` / `rgb(32, 32, 32)` / `rgb(28, 28, 28)` / `rgb(51, 51, 51)`) compose the surface hierarchy.
- **Domain-Specific Palettes:** Separate palettes exist for charts (`--charts-palette1`–`7`), media/file format badges (`epub` `#a5bbff`, `archive` `#4ac694`, `image` `#fac858`, `pdf` `#ee6666`), match-confidence chips, Kavita+ audit log event categories, activity platform/device badges, and Discord (`#5865F2`).

**Contrast observations (computed via WCAG 2.1 relative luminance):**

- `#efefef` on `#1f2020` (`--bs-body-bg`): **14.20:1** (AAA)
- `#efefef` on `#1d1d1d` (card/modal surface): **14.66:1** (AAA)
- `#efefef` on `#212529` (live `body.bg-dark`): **13.42:1** (AAA)
- `#4ac694` on `#1f2020`: **7.62:1** (AAA)
- `#8b95a5` (`--offwhite-text-color`) on `#1f2020`: **5.40:1** (AA)
- `#aeaeae` (placeholder) on `#343a40` (input bg): **5.19:1** (AA)
- `#ffffff` on `#bd362f` (danger button): **5.63:1** (AA)
- `#212529` on `#ffc107` (warning button): **9.46:1** (AAA)
- `#ffffff` on `#6c757d` (secondary button): **4.69:1** (AA)
- `#ffffff` on `#4ac694` (primary button rest, active pagination, filled tag badges): **2.14:1** (below AA 4.5:1)
- `#ffffff` on `#338a67` (primary button hover): **4.22:1** (below AA 4.5:1 for normal text; passes 3:1 large text)
- `#ffffff` on `#2f96b4` (info toast): **3.42:1** (below AA 4.5:1 for normal text; passes 3:1 large text)

```yaml
colors:
  primary: "#4ac694"
  primary-dark: "#3B9E76"
  primary-darker: "#338A67"
  primary-darkest: "#25624A"
  on-primary: "#FFFFFF"
  secondary: "#6c757d"
  secondary-alt: "#424c72"
  secondary-alt-hover: "#3b4466"
  secondary-alt-focus: "#343c59"
  on-secondary: "#FFFFFF"
  error: "#BD362F"
  error-accent: "#ea0d02"
  error-hover: "#9a2a24"
  warning: "#dd9f50"
  warning-btn: "#ffc107"
  warning-toast: "#F89406"
  on-warning-btn: "#212529"
  alert-text: "#fff3cd"
  info: "#2F96B4"
  info-soft: "#b6d4fe"
  success: "#22c55e"
  discord: "#5865F2"
  dark:
    surface: "#1f2020"
    surface-body-live: "#212529"
    surface-layer-0: "#121212"
    surface-layer-1: "#1D1D1D"
    surface-layer-2: "#212121"
    surface-layer-3: "#242424"
    surface-layer-4: "#272727"
    surface-layer-5: "#2C2C2C"
    surface-layer-6: "#2D2D2D"
    surface-layer-7: "#323232"
    surface-layer-8: "#353535"
    surface-layer-9: "#373737"
    navbar: "#000000"
    nav-header: "#161b22"
    breadcrumb: "#292d32"
    modal: "#202122"
    modal-footer: "#292929"
    input: "#343a40"
    input-readonly: "#434648"
    input-border: "#cccccc"
    input-placeholder: "#aeaeae"
    on-surface: "#efefef"
    on-surface-strong: "#FFFFFF"
    on-surface-heading: "#d5d5d5"
    on-surface-secondary: "#8b95a5"
    on-surface-muted: "hsla(0, 0%, 100%, 0.45)"
    on-surface-subtle: "rgba(255, 255, 255, 0.4)"
    border-hairline: "rgba(239, 239, 239, 0.125)"
  charts:
    palette-1: "#5470c6"
    palette-2: "#91cc75"
    palette-3: "#fac858"
    palette-4: "#ee6666"
    palette-5: "#73c0de"
    palette-6: "#3ba272"
    palette-7: "#fc8452"
  format:
    epub: "#a5bbff"
    archive: "#4ac694"
    image: "#fac858"
    pdf: "#ee6666"
  rating:
    star-empty: "#b0c4de"
    review-star: "gold"
  activity:
    platform-badge: "#8b5cf6"
    device-badge: "#3b82f6"
```

## Typography

Four variable/webfont families are bundled via `@font-face` with `font-display: swap` in `@UI/Web/src/styles.scss`:

- **Poppins** — Verified active UI body font at runtime (`getComputedStyle(document.body).fontFamily` returned `Poppins, sans-serif`, `16px`, `400`, `line-height: 24px`). Declared directly on `body` in `@UI/Web/src/styles.scss`.
- **Spartan** — Verified active brand wordmark font in the navbar (`20px`, `700`, `line-height: 33px`). Also assigned to `--brand-font-family`.
- **League Spartan** — Assigned to `--login-input-font-family` for login screen inputs (`@UI/Web/src/theme/themes/dark.scss`).
- **EBGaramond** — Assigned to `--body-font-family` in `dark.scss` and applied to `body` in `@UI/Web/src/theme/utilities/_global.scss`, but **overridden at runtime** because the `body` rule in `styles.scss` appears after `@use './theme/utilities/global'`. Not observed loaded on `/home`.
- **Font Awesome 7 Free** — Icon font loaded in weights `400` and `900`.

Root font size is locked at `--html-font-size: 16px` (`@UI/Web/src/theme/utilities/_global.scss`). There is no centralized modular type scale; components use ad-hoc `rem` sizes ranging from `0.65rem` (`10.4px`) to `1.5rem` (`24px`), plus `13rem` for the fallback profile avatar icon.

Values below reflect verified source declarations and live computed styles on `/home`, `/settings#preferences`, and `/profile/1#stats-tab`. Line heights marked as inferred are only where neither source nor live DOM reported a dedicated rule.

```yaml
typography:
  brand-wordmark:
    fontFamily: Spartan
    fontSize: 20px
    fontWeight: 700
    lineHeight: 1.65
  page-title:
    fontFamily: Poppins
    fontSize: 28px
    fontWeight: 500
    lineHeight: 1
  section-heading:
    fontFamily: Poppins
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.2
  stat-value:
    fontFamily: Poppins
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.2
  setting-section-title:
    fontFamily: Poppins
    fontSize: 19.2px
    fontWeight: 700
    lineHeight: 1.2
  sub-header:
    fontFamily: Poppins
    fontSize: 18.4px
    fontWeight: 400
    lineHeight: 1.3
  body-md:
    fontFamily: Poppins
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: Poppins
    fontSize: 14.4px
    fontWeight: 400
    lineHeight: 1.5
  label-stat-title:
    fontFamily: Poppins
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: 0.0312rem
  card-title:
    fontFamily: Poppins
    fontSize: 13.6px
    fontWeight: 400
    lineHeight: 1.4
  dropdown-item:
    fontFamily: Poppins
    fontSize: 12.8px
    fontWeight: 400
    lineHeight: 1.4
  section-header-caps:
    fontFamily: Poppins
    fontSize: 12.48px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0.06em
  badge-sm:
    fontFamily: Poppins
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1
  stat-header-caps:
    fontFamily: Poppins
    fontSize: 10.4px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0.06em
```

## Layout

The application uses a **fixed application shell** (`html, body { height: 100%; overflow: hidden; }`, scrolling inside the companion bar container) built around Bootstrap 5.3's grid and utility classes:

- **Top Navbar:** Fixed height `48px` (`3rem`), full width, `#000000`, `z-index: 1040` (`@UI/Web/src/theme/components/_navbar.scss`).
- **Side Navigation:** Fixed left rail (`230px` / `14.375rem` open, `50px` / `3.125rem` closed on Chromium or `40px` / `2.5rem` on Firefox via `@supports (-moz-appearance: none)`, `238px` / `14.875rem` in preference mode). On viewports `<= 992px` (`$grid-breakpoints-lg`), converts to an overlay drawer (`width: 55vw`, `height: 100dvh`, `z-index: 1050`) backed by `.side-nav-overlay` (`z-index: 1041`).
- **Mobile verification:** Live checks at `390×844` on `/home` and `/settings#preferences` showed zero horizontal overflow (`scrollWidth === innerWidth === 390`).
- **Breakpoints (two separate systems exist):**
  1. Bootstrap SCSS (`@UI/Web/src/theme/_variables.scss`): `xs: 0px`, `sm: 576px`, `md: 768px`, `lg: 992px`, `xl: 1200px`.
  2. Theme CSS vars & `BreakpointService` (`@UI/Web/src/app/_services/breakpoint.service.ts`): `Never: 0`, `Mobile: 768`, `Tablet: 1280`, `Desktop: 1440` (reads `--setting-mobile-breakpoint` and `--setting-tablet-breakpoint` dynamically with `60ms` resize debounce).
- **Content containment:** Poster/series cards use fixed portrait dimensions (`160px × 233px`) arranged inside Swiper carousels (`margin: 0 0.25rem` per slide) or responsive flex/grid collections. Accordions stack as discrete tiles separated by `12px` (`0.75rem`). Settings sections separate via `1px` dividers with `30px` (`1.875rem`) vertical margin.

```yaml
spacing:
  base: 16px
  navbar-height: 48px
  nav-offset: 60px
  nav-mobile-offset: 55px
  sidenav-width: 230px
  sidenav-width-closed: 50px
  sidenav-width-pref: 238px
  sidenav-item-min-height: 41.6px
  card-width: 160px
  card-image-height: 233px
  card-progress-height: 5px
  card-title-padding: 10px
  accordion-gap: 12px
  setting-section-margin-y: 30px
  kplus-drawer-width: 448px
  carousel-slide-margin-x: 4px
  toast-offset: 12px
  sm:
    breakpoint: 576px
  md:
    breakpoint: 768px
  lg:
    breakpoint: 992px
  xl:
    breakpoint: 1200px
```

## Elevation & Depth

Depth relies primarily on **dark tonal layering and translucent overlays** modeled after Material Design 2 dark-theme elevation surfaces (`@UI/Web/src/theme/themes/dark.scss`), **not** drop shadows:

- **Solid elevation ramp:** `--elevation-layer0-dark-solid` (`#121212`) through `--elevation-layer9-dark-solid` (`#373737`). Layer 1 (`#1D1D1D`) serves as the base for modals and accordion tiles; Layer 2 (`#212121`) backs the login card and mobile side nav; Layer 5 (`#2C2C2C`) backs popovers and dropdown menus.
- **Translucent overlays:** `--elevation-layer0` through `--elevation-layer10` (white at 0%–40% opacity) and `--elevation-layer0-dark` through `--elevation-layer11-dark` (black at 0%–60% opacity) tint hover, striped table rows (`layer2`), cards (`layer3`), and backdrop overlays (`layer11-dark`).
- **Dynamic ColorScape backgrounds:** Entity detail pages apply cover-derived ambient gradients via `--colorscape-primary-color`, `--colorscape-lighter-color`, `--colorscape-darker-color`, and `--colorscape-complementary-color`.
- **Hairline borders & glass:** Subtle dividers use `rgba(239, 239, 239, 0.125)`. The manga reader overlay uses `--manga-reader-overlay-filter: blur(0.625rem)` over `rgba(0, 0, 0, 0.5)`.
- **Exceptions where shadows are used:** Focus rings (`box-shadow: 0 0 0 0.15rem` on buttons, `0 0 0 0.25rem` on inputs/checkboxes/radios), mobile side-nav scrim (`--side-nav-mobile-box-shadow`), card download indicator badge ring, and toast hover (`0 0 0.75rem #000000`). Live desktop inspection confirmed `box-shadow: none` on `navbar`, `sidenav`, `btn-primary`, `input`, and `stats-card`.

## Shapes

The shape language is **moderately rounded rectangular chrome** with sharp edges reserved for structural navigation bars and tabs, and full pills reserved for badges and switches. Corner radii are not yet consolidated into a single shared scale:

- **Sharp (`0px`):** Top navbar (configurable for Plex-style themes), `nav-tabs` links, mobile drawer side nav.
- **Subtle (`3px`–`4px`):** Desktop side nav (`3px`), toasts (`3px`), card overlay top corners (`4px`).
- **Standard (`5px`–`6px`):** Cards & accordions (`5px` / `0.3125rem`), live text inputs (`5px`), `.btn-primary` and `.btn-actions` (`6px` / `0.375rem`), `.accent` callouts (`6px`).
- **Soft (`8px`):** Scrollbar thumbs (`0.5rem`), live `.stats-card` (`8px` via Bootstrap card radius).
- **Pill / Full (`999px`–`9999px`):** Status/reads badges (observed `999px`), toggle switches (observed `28.8px`).

```yaml
rounded:
  none: 0px
  xs: 3px
  sm: 4px
  md: 5px
  lg: 6px
  xl: 8px
  full: 9999px
```

## Motion & Micro-interaction

Motion is understated, functional, and globally respects accessibility preferences (`@UI/Web/src/styles.scss` collapses all animations and transitions to `0.01ms` under `@media (prefers-reduced-motion: reduce), (update: slow)` and when `.no-animations` is applied; `@UI/Web/src/theme/utilities/_global.scss` also provides `.no-transitions`).

- **What moves:** Sidebar width/overlay/visibility (`150ms ease-in-out`), sidebar border/background color shifts (`500ms ease-in-out`), companion bar offset (`150ms linear`), card hover overlay (`200ms`), accordion border/chevron rotation (`150ms ease-in-out`), nav tab indicator `scaleY` (`200ms`). Keyframes defined in `@UI/Web/src/theme/utilities/_animations.scss`: `fadein`, `MoveUpDown` (`translateY(-0.625rem)`), and `bookmark` (border pulse in `--primary-color`).
- **What stays still:** Data tables, cards on rest, and modal chrome (beyond Bootstrap/ng-bootstrap defaults).

```yaml
motion:
  sidenav-toggle:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-in-out
  accordion-toggle:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-in-out
  companion-bar:
    duration: 150ms
    delay: 0ms
    timingFunction: linear
  card-overlay-hover:
    duration: 200ms
    delay: 0ms
    timingFunction: ease
  nav-tab-indicator:
    duration: 200ms
    delay: 0ms
    timingFunction: ease
  sidenav-surface:
    duration: 500ms
    delay: 0ms
    timingFunction: ease-in-out
  reduced-motion-floor:
    duration: 0.01ms
    delay: 0ms
    timingFunction: linear
```

## Voice & Content Strategy

Derived from `@UI/Web/src/assets/langs/en.json` (5,502 lines, managed via `@jsverse/transloco`):

- **Tone of voice:** Direct, helpful, and self-hosted-tool utilitarian. Explains technical impacts calmly (e.g., `"An Auth Key is like a password. Rotating it will invalidate any existing clients."`) and avoids marketing hype or exclamation marks.
- **Capitalization (currently mixed across `en.json`):**
  - Title Case appears frequently in navigation titles, primary entity CTAs, and table column headers (`"Add Library"`, `"Browse Genres"`, `"Want To Read"`, `"Create Auth Key"`, `"Last Accessed"`, `"Reset to Default"`).
  - Sentence case appears in newer descriptions, empty states, secondary actions, and form labels (`"Customize dashboard"`, `"Rotate all"`, `"Reset ids"`, `"Auto login"`, `"No items match your current filter."`).
- **Canonical terminology:** Use `Series`, `Volume`, `Chapter` (shorthand `Ch {{num}}`, `Vol {{num}}`), `Issue #` / `Book`, `Library`, `Collection`, `Reading List`, `Auth Key`, `Smart Filter`, `Annotations`. Primary product name is `Comi Read`; `Kavita` appears only under **Settings → Original Project → About**.
- **Button and action labels:** Short verb or verb-object phrases (`"Sign in"`, `"Save"`, `"Create"`, `"Rotate all"`, `"Add Library"`, `"Customize dashboard"`). Generic labels `"Submit"`, `"OK"`, `"Done"`, and `"Apply"` still exist in `common`.
- **Empty, loading, and error states:** Managed consistently by `@UI/Web/src/app/shared/_components/empty-state/empty-state.component.html`, displaying an icon, title, explanatory description, and optional CTA (e.g., `"No libraries yet"` → `"Add Library"`; `"No items match your current filter."` → `"Change or clear the filter to see more."`). Loading uses `"Loading…"` with an ellipsis character. Validation messages state constraints directly (`"Password must be between 6 and 256 characters in length"`, `"ASIN should start with B0 or BT"`).
- **Numbers, dates, and units:** Uses `CompactNumberPipe` for counts in badges, `BytesPipe` for file sizes, `TimeDurationPipe` / `DurationPipe` for read time, `UtcToLocalTimePipe` / `UtcToLocalDatePipe` for timestamps, and `TimeDifferencePipe` for relative times (e.g., `"8 hours ago"`, `"Just now"`).

## Components

The component library combines themed Bootstrap 5.3 primitives (`@UI/Web/src/theme/components/`) with Angular standalone shared components (`@UI/Web/src/app/shared/`). Every variant shares theme CSS custom property slots rather than component-local hardcoded colors.

- **Buttons** (`@UI/Web/src/theme/components/_buttons.scss`): Solid, outline, and text-only (`-text`) variants for `primary`, `secondary`, `warning`, and `danger`, plus `.btn.btn-secondary.alt`, `.btn-actions` (icon/context button), `.btn-icon`, `.btn-link`, and `.btn-unstyled`. Single keyboard-focus ring: `0 0 0 0.15rem var(--btn-focus-boxshadow-color)`.
- **Cards** (`@UI/Web/src/theme/components/_card.scss`, `@UI/Web/src/app/cards/entity-card/entity-card.component.scss`): Fixed-width portrait poster card (`160px × 233px`) with hover overlay, bottom title (`0.85rem`, truncated single line), source/format badges, progress bar/triangle, and download indicator.
- **Stats Cards** (`@UI/Web/src/theme/components/_stat-card.scss`, `@UI/Web/src/_stat-card-common.scss`): Uppercase muted title (`0.875rem` on profile cards, `0.65rem` on compact stat tiles), prominent value (`1.5rem`), muted footer note (`0.75rem`).
- **Inputs, Checkboxes, Radios & Sliders** (`@UI/Web/src/theme/components/_input.scss`, `@UI/Web/src/theme/components/_checkbox.scss`, `@UI/Web/src/theme/components/_radios.scss`): Dark filled inputs (`#343a40`), `#ccc` border, `#aeaeae` placeholder, readonly `#434648`, white 50% translucent focus ring (`0.25rem`).
- **Navigation Tabs & Pills** (`@UI/Web/src/theme/components/_nav.scss`): Sharp bottom-bordered tabs (`0 0 3px 0`), active bottom bar in `--primary-color`, pill active fill in `--primary-color`.
- **Dropdowns, Popovers, Tooltips & Modals** (`@UI/Web/src/theme/components/_dropdown.scss`, `@UI/Web/src/theme/components/_popover.scss`, `@UI/Web/src/theme/components/_tooltip.scss`, `@UI/Web/src/theme/components/_modal.scss`): `#2C2C2C` popover/dropdown surfaces; `#202122` modal shell with `#1D1D1D` body and `#292929` footer; tooltips use `opacity: 1` with a `2px` white outline border.
- **Accordions** (`@UI/Web/src/theme/components/_accordion.scss`): Distinct tile items with hairline `#373737`/alpha dividers, `12px` vertical gap, and flat open state (only the chevron rotates `180deg`).
- **Tables & Pagination** (`@UI/Web/src/theme/components/_table.scss`, `@UI/Web/src/theme/components/_pagination.scss`): Supports both Bootstrap `.table` and `@siemens/ngx-datatable`, borderless rows, translucent striped rows (`layer2`), base64 PNG sort indicators. Active pagination uses `--primary-color`.
- **Toasts & Alerts** (`@UI/Web/src/theme/_toastr.scss`, `@UI/Web/src/theme/components/_alerts.scss`): Fixed `300px` (`18.75rem`) toast cards with inline SVG icons and bottom progress bar; transparent-background outlined alerts.
- **Shared Angular Components** (`@UI/Web/src/app/shared/`): `empty-state`, `accordion`, `badge-expander`, `confirm-dialog`, `drawer`, `edit-modal-shell`, `file-drag-and-drop-upload`, `format-badge`, `icon-and-title`, `image`, `loading`, `person-badge`, `read-more`, `reading-history-viewer`, `responsive-table`, `search-input`, `smart-time-range-picker`, `tag-badge`, `validation-errors`, plus ECharts wrappers under `_charts/`.

```yaml
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.lg}"
    padding: 6px 12px
    height: 37.6px
  button-primary-hover:
    backgroundColor: "{colors.primary-darker}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.on-secondary}"
    rounded: "{rounded.lg}"
  button-secondary-alt:
    backgroundColor: "{colors.secondary-alt}"
    textColor: "{colors.on-secondary}"
  button-warning:
    backgroundColor: "{colors.warning-btn}"
    textColor: "{colors.on-warning-btn}"
  button-danger:
    backgroundColor: "{colors.error}"
    textColor: "{colors.on-primary}"
  input-default:
    backgroundColor: "{colors.dark.input}"
    textColor: "{colors.dark.on-surface-strong}"
    rounded: "{rounded.md}"
    padding: 0px 6px
    height: 32px
  navbar:
    backgroundColor: "{colors.dark.navbar}"
    textColor: "{colors.dark.on-surface-strong}"
    rounded: "{rounded.none}"
    height: 48px
  sidenav-desktop:
    rounded: "{rounded.xs}"
    width: 230px
  sidenav-mobile:
    backgroundColor: "{colors.dark.surface-layer-2}"
    rounded: "{rounded.none}"
    padding: 10px 0px 10px 5px
  card-poster:
    width: 160px
    rounded: "{rounded.md}"
    textColor: "{colors.dark.on-surface}"
  stats-card:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.on-surface}"
    rounded: "{rounded.xl}"
    padding: 16px
  nav-tab:
    rounded: "{rounded.none}"
    padding: 8px 20px
  badge-pill:
    rounded: "{rounded.full}"
    padding: 4px 8px
    typography: "{typography.badge-sm}"
  modal-shell:
    backgroundColor: "{colors.dark.modal}"
    textColor: "{colors.dark.on-surface}"
  dropdown-item:
    backgroundColor: "{colors.dark.surface-layer-5}"
    textColor: "{colors.dark.on-surface-strong}"
    typography: "{typography.dropdown-item}"
```

## Do's and Don'ts

These guardrails reflect conventions **verified in the current codebase** (not newly invented redesign rules):

- **Do** define and consume CSS custom properties from `@UI/Web/src/theme/themes/dark.scss` (using the established `--{component}-{slot}` naming pattern) so custom themes continue to work.
- **Do** reuse shared components in `UI/Web/src/app/shared/` (especially `empty-state`, `edit-modal-shell`, `responsive-table`, `tag-badge`, `format-badge`, `loading`, and `confirm-dialog`) and existing utility partials before creating one-off styles.
- **Do** add all user-facing strings to `@UI/Web/src/assets/langs/en.json` via Transloco rather than hardcoding copy in templates.
- **Do** preserve `prefers-reduced-motion: reduce`, `(update: slow)`, `.no-animations`, `:focus-visible` outlines, `aria-hidden="true"` on decorative icons, and `.visually-hidden` labels for icon-only buttons.
- **Do** use the existing keyboard activation helper (`@UI/Web/src/app/shared/a11y-click.directive.ts`) when non-button elements must behave as clickable controls, or prefer native `<button>`/`<a>`.
- **Do** keep `OnPush` change detection (configured as the Angular schematic default in `@UI/Web/angular.json`).
- **Don't** hardcode hex/RGB colors inside component SCSS when a semantic CSS variable already exists.
- **Don't** override `overflow: hidden` on `body` unconditionally in global CSS — `nav.service` toggles it specifically to keep the webtoon reader functional.
- **Don't** ignore the component style budget warning (`4kb` warning / `30kb` error in `@UI/Web/angular.json`).
- **Don't** introduce a separate token source that drifts from `dark.scss` until an automated export/sync is approved.

## Accessibility & UX Notes

- **Verified strengths:**
  - Global reduced-motion support via `@media (prefers-reduced-motion: reduce), (update: slow)` and `.no-animations` class (`@UI/Web/src/styles.scss`), plus per-component guard in `_accordion.scss`.
  - Consistent `:focus-visible` focus rings on buttons (`0.15rem`) and `:focus` rings on inputs/checkboxes/radios (`0.25rem`).
  - Explicit `aria-label`, `aria-hidden="true"` on icons, `.visually-hidden` text, and `A11yClickDirective` for keyboard activation.
  - Zero horizontal overflow verified on mobile `390×844` across `/home` and `/settings#preferences`.
- **Verified gaps (do not claim full WCAG AA compliance today):**
  - Low contrast on white text over `--primary-color` (`#4ac694`, **2.14:1**), `--primary-color-darker-shade` (`#338A67`, **4.22:1**), and `--info-color` (`#2F96B4`, **3.42:1**).
  - `@UI/Web/src/index.html` places `role="main"` on the `<html>` element instead of a `<main>` landmark.
  - `A11yClickDirective` relies on deprecated `event.keyCode` / `event.which` / `event.charCode`.
  - Screen-reader contrast/navigation testing with assistive technology has **not** been executed in this audit.

## Audit Findings & Open Decisions

The following factual inconsistencies were discovered during this audit and left untouched per audit constraints. They require user decisions before any remediation or before declaring this document final SSOT:

1. **Product branding (resolved for primary UI):** Primary UI chrome, titles, manifest, monogram icons, and `en.json` / `vi.json` display copy are now rebranded to **Comi Read**, while Kavita attribution lives under `/settings#admin-original-project`. Remaining 41 community locale JSON files and internal technical identifiers (`kavita-*` localStorage keys, `iss: 'Kavita'`, `api/kavita-plus-audit`, `kavitaVersion`) remain untouched for compatibility.
2. **Duplicate / shadowed typography rules:** `styles.scss` enforces `Poppins`, shadowing `--body-font-family: "EBGaramond"` in `dark.scss` / `_global.scss`. Confirm whether `Poppins` is the canonical UI body font and whether `EBGaramond` should be removed or scoped strictly to reader content.
3. **Color contrast on primary & info surfaces:** White text on `#4ac694` (`2.14:1`) fails WCAG AA. Confirm whether to darken primary fill / switch button text to dark ink, or retain upstream Kavita appearance.
4. **Live `body` background vs. token:** `body` carries Bootstrap `bg-dark` (`#212529`), overriding `--bs-body-bg` (`#1f2020`).
5. **9 undefined CSS custom properties referenced in `UI/Web/src/theme/**/*.scss`:** `--accent-text-size`, `--card-border`, `--checkbox-bg-color`, `--dropdown-disabled-bg-color`, `--list-group-item-border-radius`, `--nav-link-hover-text-color`, `--pagination-link-disabled-bg-color`, `--side-nav-mobile-border`, `--table-header-text-color-disabled`.
6. **CSS bugs / typos observed in source:**
   - `@UI/Web/src/theme/components/_alerts.scss` duplicates `.alert-danger` (second block overrides border color with `--primary-color`).
   - `@UI/Web/src/theme/themes/dark.scss` defines `--bs-primary-rgb: var(--primary-color)` (hex instead of `R, G, B` tuple) and misspells `--side-nav-companion-bar-transistion`.
   - `@UI/Web/src/app/_services/theme.service.ts` `getTileColor()` reads `--title-color` while `dark.scss` defines `--tile-color`.
   - `@UI/Web/src/index.html` keeps leftover Angular Material class `mat-typography`.
7. **Dual breakpoint scales:** Bootstrap SCSS (`576/768/992/1200`) vs. `BreakpointService` / CSS vars (`768/1280/1440`).
8. **Mixed capitalization in `en.json`:** Title Case vs. sentence case across labels, tabs, and buttons.
9. **Unverified areas:** Light theme / third-party custom themes, EPUB/PDF/Manga reader internal theme tokens (`_manga-reader-common.scss`, `_quill-theme.scss`), login page live visual inspection, tablet (`768px`–`1280px`) live inspection, and screen-reader testing were not deeply audited in this pass.
