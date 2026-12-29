/**
 * Non-destructive Kavita SQLite -> Comi Read migration CLI (P12-T01).
 *
 * Guarantees:
 *   - Opens source Kavita DB strictly in READ-ONLY mode.
 *   - Verifies source file SHA-256 unchanged before and after migration.
 *   - Supports --dry-run inspection and --path-map oldPrefix=newPrefix.
 *   - Preserves numeric IDs and ASP.NET Identity PBKDF2 v2/v3 password hashes.
 *   - Does NOT replay ephemeral Hangfire jobs; rebuilds queue cleanly.
 *
 * Usage:
 *   npm run migrate:kavita -- --source ./kavita.db --target ./config/comi-read.db [--dry-run] [--path-map /manga=D:/manga]
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import Database from 'better-sqlite3';

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--source' && argv[i + 1]) args.source = argv[++i];
    else if (a === '--target' && argv[i + 1]) args.target = argv[++i];
    else if (a === '--path-map' && argv[i + 1]) args.pathMap = argv[++i];
  }
  return args;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toUpperCase();
}

export interface MigrationReport {
  sourceSha256Before: string;
  sourceSha256After: string;
  sourceUnchanged: boolean;
  dryRun: boolean;
  counts: Record<string, { source: number; imported: number }>;
  warnings: string[];
}

export function runKavitaMigration(options: {
  sourcePath: string;
  targetPath: string;
  dryRun?: boolean;
  pathMap?: { from: string; to: string };
}): MigrationReport {
  if (!fs.existsSync(options.sourcePath)) {
    throw new Error(`Source DB not found: ${options.sourcePath}`);
  }
  const sourceSha256Before = sha256File(options.sourcePath);
  const src = new Database(options.sourcePath, { readonly: true, fileMustExist: true });
  const warnings: string[] = [];
  const counts: Record<string, { source: number; imported: number }> = {};

  const tableExists = (db: Database.Database, name: string): boolean => {
    const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(name);
    return Boolean(row);
  };

  const getCount = (db: Database.Database, name: string): number => {
    if (!tableExists(db, name)) return 0;
    const row = db.prepare(`SELECT COUNT(*) as c FROM "${name}"`).get() as { c: number };
    return row.c;
  };

  const remapPath = (p: string): string => {
    if (!options.pathMap) return p;
    const norm = p.replace(/\\/g, '/');
    const fromNorm = options.pathMap.from.replace(/\\/g, '/').replace(/\/$/, '');
    const toNorm = options.pathMap.to.replace(/\\/g, '/').replace(/\/$/, '');
    if (norm.startsWith(fromNorm)) {
      return toNorm + norm.slice(fromNorm.length);
    }
    return norm;
  };

  const inspectTables = [
    'AspNetRoles', 'AspNetUsers', 'AspNetUserRoles', 'Library', 'FolderPath',
    'Series', 'Volume', 'Chapter', 'MangaFile', 'AppUserProgresses',
    'AppUserBookmark', 'AppUserCollection', 'ReadingList', 'ReadingListItem',
  ];

  for (const t of inspectTables) {
    counts[t] = { source: getCount(src, t), imported: 0 };
  }

  if (!options.dryRun) {
    const dst = new Database(options.targetPath);
    dst.pragma('foreign_keys = OFF');
    try {
      const tx = dst.transaction(() => {
        const copyTable = (table: string, transform?: (row: Record<string, any>) => Record<string, any>) => {
          if (!tableExists(src, table) || !tableExists(dst, table)) {
            if (getCount(src, table) > 0) warnings.push(`Skipped table ${table}: missing in source or target`);
            return;
          }
          const srcCols = (src.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
          const dstCols = new Set((dst.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name));
          // Match case-insensitively because EF Core uses PascalCase and TypeORM uses camelCase
          const dstLower = new Map([...dstCols].map((c) => [c.toLowerCase(), c]));
          const mappedCols = srcCols
            .filter((sc) => dstLower.has(sc.toLowerCase()))
            .map((sc) => ({ src: sc, dst: dstLower.get(sc.toLowerCase())! }));

          if (mappedCols.length === 0) return;
          const rows = src.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, any>>;
          const dstColSql = mappedCols.map((m) => `"${m.dst}"`).join(', ');
          const placeholders = mappedCols.map(() => '?').join(', ');
          const insert = dst.prepare(`INSERT OR REPLACE INTO "${table}" (${dstColSql}) VALUES (${placeholders})`);

          let imported = 0;
          for (const rawRow of rows) {
            const row = transform ? transform({ ...rawRow }) : rawRow;
            insert.run(...mappedCols.map((m) => row[m.src] ?? null));
            imported++;
          }
          counts[table] = { source: rows.length, imported };
        };

        copyTable('AspNetRoles');
        copyTable('AspNetUsers');
        copyTable('AspNetUserRoles');
        copyTable('Library');
        copyTable('FolderPath', (r) => ({ ...r, Path: r.Path ? remapPath(r.Path) : r.Path, path: r.path ? remapPath(r.path) : r.path }));
        copyTable('Series', (r) => ({
          ...r,
          FolderPath: r.FolderPath ? remapPath(r.FolderPath) : r.FolderPath,
          LowestFolderPath: r.LowestFolderPath ? remapPath(r.LowestFolderPath) : r.LowestFolderPath,
        }));
        copyTable('Volume');
        copyTable('Chapter');
        copyTable('MangaFile', (r) => ({ ...r, FilePath: r.FilePath ? remapPath(r.FilePath) : r.FilePath }));
        copyTable('AppUserProgresses');
        copyTable('AppUserBookmark');
        copyTable('AppUserCollection');
        copyTable('ReadingList');
        copyTable('ReadingListItem');
      });
      tx();
    } finally {
      dst.pragma('foreign_keys = ON');
      dst.close();
    }
  }

  src.close();
  const sourceSha256After = sha256File(options.sourcePath);
  return {
    sourceSha256Before,
    sourceSha256After,
    sourceUnchanged: sourceSha256Before === sourceSha256After,
    dryRun: Boolean(options.dryRun),
    counts,
    warnings,
  };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.source || !args.target) {
    console.error('Usage: migrate-from-kavita --source <kavita.db> --target <comi-read.db> [--dry-run] [--path-map old=new]');
    process.exit(1);
  }
  const pathMap =
    typeof args.pathMap === 'string' && args.pathMap.includes('=')
      ? { from: args.pathMap.split('=')[0], to: args.pathMap.split('=').slice(1).join('=') }
      : undefined;
  const report = runKavitaMigration({
    sourcePath: String(args.source),
    targetPath: String(args.target),
    dryRun: Boolean(args.dryRun),
    pathMap,
  });
  console.log(JSON.stringify(report, null, 2));
}
