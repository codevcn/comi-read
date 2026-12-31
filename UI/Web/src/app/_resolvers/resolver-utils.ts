import {RedirectCommand, Router} from '@angular/router';

export function parsePositiveRouteId(raw: string | null | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function isValidResolvedEntity<T extends { id?: number }>(
  value: T | null | undefined
): value is T & { id: number } {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    value.id > 0
  );
}

export function redirectTo(router: Router, path: string): RedirectCommand {
  return new RedirectCommand(router.parseUrl(path));
}
