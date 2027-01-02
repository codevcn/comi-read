import * as fs from 'fs';
import * as path from 'path';

export const LIBRARY_TRASH_DIRECTORY = '.comiread-trash';

export function isLibraryTrashPath(filePath: string): boolean {
  return normalizePath(filePath).toLowerCase().split('/').includes(LIBRARY_TRASH_DIRECTORY);
}

/**
 * Normalize path separators to forward slashes (matches Kavita Parser.NormalizePath semantics)
 * while preserving drive letters on Windows and UNC prefixes.
 */
export function normalizePath(p: string): string {
  if (!p) return '';
  let out = p.replace(/\\/g, '/');
  // Preserve UNC leading // while collapsing duplicate slashes elsewhere
  const isUnc = out.startsWith('//');
  out = out.replace(/\/{2,}/g, '/');
  if (isUnc) out = '/' + out;
  if (out.length > 1 && out.endsWith('/') && !/^[A-Za-z]:\/$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

/**
 * Normalize a path for boundary comparisons and Map/Set keys (case-insensitive on Windows).
 */
export function normalizePathForCompare(p: string, caseInsensitive = process.platform === 'win32'): string {
  const norm = normalizePath(p);
  return caseInsensitive ? norm.toLowerCase() : norm;
}

/**
 * Check whether `candidatePath` is inside `rootDir` on a real path segment boundary
 * (prevents `/lib2/foo` from matching `/lib`).
 */
export function isPathInsideRoot(
  candidatePath: string,
  rootDir: string,
  options: { allowEqual?: boolean; caseInsensitive?: boolean } = {},
): boolean {
  const { allowEqual = true, caseInsensitive = process.platform === 'win32' } = options;
  const target = normalizePathForCompare(candidatePath, caseInsensitive);
  const root = normalizePathForCompare(rootDir, caseInsensitive);
  if (!target || !root) return false;
  if (target === root) return allowEqual;
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return target.startsWith(prefix);
}

/**
 * Return the longest (most specific) root directory containing `targetPath` on a segment boundary.
 */
export function findBestMatchingRoot(targetPath: string, roots: string[]): string | null {
  let best: string | null = null;
  let bestLen = -1;
  for (const r of roots) {
    if (!isPathInsideRoot(targetPath, r)) continue;
    const len = normalizePathForCompare(r).length;
    if (len > bestLen) {
      best = r;
      bestLen = len;
    }
  }
  return best;
}

/**
 * Return true if two folder paths are equal or one is nested inside the other.
 */
export function areFoldersOverlapping(a: string, b: string): boolean {
  return isPathInsideRoot(a, b) || isPathInsideRoot(b, a);
}

/**
 * Escape SQLite LIKE wildcards (`\`, `%`, `_`) for prefix queries using `ESCAPE '\'`.
 */
export function escapeSqlLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Ensure `candidatePath` resolves strictly inside `rootDir` (canonical containment).
 * Rejects path traversal (`..`), null bytes, and symlink escapes outside `rootDir`.
 */
export function resolveContainedPath(rootDir: string, candidatePath: string): string {
  if (!candidatePath || candidatePath.includes('\0')) {
    throw new Error('Invalid path');
  }
  const absRoot = path.resolve(rootDir);
  const absTarget = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(absRoot, candidatePath);

  const checkContainment = (root: string, target: string): boolean => {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  if (!checkContainment(absRoot, absTarget)) {
    throw new Error('Path escapes allowed root');
  }

  // Realpath check when both exist to defeat symlinks / Windows junctions
  try {
    const realRoot = fs.realpathSync(absRoot);
    if (fs.existsSync(absTarget)) {
      const realTarget = fs.realpathSync(absTarget);
      if (!checkContainment(realRoot, realTarget)) {
        throw new Error('Symlink escapes allowed root');
      }
      return realTarget;
    }
    // Check nearest existing ancestor for write targets
    let ancestor = path.dirname(absTarget);
    while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) {
      ancestor = path.dirname(ancestor);
    }
    if (fs.existsSync(ancestor)) {
      const realAncestor = fs.realpathSync(ancestor);
      if (!checkContainment(realRoot, realAncestor)) {
        throw new Error('Ancestor symlink escapes allowed root');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('escapes allowed root')) {
      throw err;
    }
    // Fall back to lexical check already passed above
  }

  return absTarget;
}

/**
 * Validate a ZIP/archive internal entry path against Zip Slip, absolute paths, and drive prefixes.
 */
export function isSafeArchiveEntryName(entryName: string): boolean {
  if (!entryName || entryName.includes('\0')) return false;
  if (entryName.startsWith('/') || entryName.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(entryName)) return false;
  const parts = entryName.replace(/\\/g, '/').split('/');
  if (parts.some((p) => p === '..')) return false;
  return true;
}

/**
 * Sanitize a user-supplied filename (e.g. for Content-Disposition or cover storage).
 */
export function sanitizeFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'file';
}

/**
 * Natural alphanumeric comparer matching Kavita's NaturalSortComparer.
 */
const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

/**
 * Normalize a series/entity name for case/punctuation-insensitive matching (mirrors Kavita Parser.Normalize).
 */
export function normalizeSeriesName(input: string): string {
  if (!input) return '';
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s\-_:.,!?'"()\[\]{}~/\\&+]+/g, '')
    .trim();
}
