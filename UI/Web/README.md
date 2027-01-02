# Comi Read Web UI (`UI/Web/`)

Package-local reference for the **Comi Read** Angular `22.1` **zoneless** SPA (`provideZonelessChangeDetection()`), Bootstrap `5.3.8`, `@ng-bootstrap/ng-bootstrap` `21`, and `@jsverse/transloco` (`43` locales in `src/assets/langs/`).

For repository-wide setup, backend commands, and design rules, see:
- [../../README.md](../../README.md)
- [../../docs/guides/local-development.md](../../docs/guides/local-development.md)
- [../../DESIGN.md](../../DESIGN.md)

## Local Commands (`cwd: UI/Web/`)

```bash
npm ci                                  # Install pinned dependencies
npm run cache-locale                    # Refresh localization hash cache (required before build/serve)
npm run start-proxy                     # Dev server proxying /api, /hubs & OIDC to http://localhost:5000
npx ng build --configuration production # Build static bundle into dist/browser (served by server-nest)
npm run lint                            # ESLint across Angular TS/HTML files
```

## Conventions

- All components are **standalone** with `ChangeDetectionStrategy.OnPush` and Angular `signal()` / `computed()` state.
- Keep injected services at the top of each class (`inject(...)`).
- Update both `src/assets/langs/en.json` and `src/assets/langs/vi.json` when adding or changing UI copy, then run `npm run cache-locale`.
- Do **not** commit local secret config files (`appsettings.development.json` or `.env`).
