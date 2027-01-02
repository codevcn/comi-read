import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { EntityManager, In } from 'typeorm';
import { findBestMatchingRoot, isLibraryTrashPath, isPathInsideRoot, LIBRARY_TRASH_DIRECTORY, normalizePathForCompare } from '../../common/path-safety';
import { FolderPath, MangaFile } from '../../infrastructure/database/entities';

export interface DeletionSource {
  id: number;
  filePath: string;
  libraryId: number;
}

export interface LibraryFileMove {
  root: string;
  source: string;
  destination: string;
}

function missing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function assertUnlinkedLibraryPath(root: string, target: string, kind: 'file' | 'directory'): Promise<boolean> {
  if (!isPathInsideRoot(target, root) || normalizePathForCompare(await fs.realpath(root)) !== normalizePathForCompare(root)) {
    throw new ConflictException('The library root or source path is linked or outside the library');
  }
  for (let current = target; ; current = path.dirname(current)) {
    const stats = await fs.lstat(current).catch(err => {
      if (missing(err) && current !== root) return null;
      throw err;
    });
    if (stats) {
      const file = current === target && kind === 'file';
      if ((file ? !stats.isFile() : !stats.isDirectory()) ||
        normalizePathForCompare(await fs.realpath(current)) !== normalizePathForCompare(current)) {
        throw new ConflictException('Linked paths and unexpected file types cannot be moved');
      }
      return current === target;
    }
  }
}

export class CatalogDeletionFiles {
  private readonly journal: string;

  constructor(configDir: string, private readonly jobId: number) {
    this.journal = path.join(configDir, 'catalog-deletion', String(jobId) + '.json');
  }

  async hasJournal(): Promise<boolean> {
    return fs.lstat(this.journal).then(() => true, err => {
      if (missing(err)) return false;
      throw err;
    });
  }

  async plan(manager: EntityManager, sources: DeletionSource[]): Promise<LibraryFileMove[]> {
    if (!sources.length) return [];
    const folders = await manager.getRepository(FolderPath).find();
    const roots = folders.map(row => ({ libraryId: row.libraryId, root: path.resolve(row.path) }));
    const canonicalRoots = await Promise.all(roots.map(async row => ({
      ...row,
      canonical: await fs.realpath(row.root).catch(err => {
        if (missing(err)) return row.root;
        throw err;
      }),
    })));
    const selectedIds = new Set(sources.map(row => row.id));
    const paths = [...new Set(sources.map(row => row.filePath))];
    for (let offset = 0; offset < paths.length; offset += 400) {
      const group = paths.slice(offset, offset + 400);
      const repo = manager.getRepository(MangaFile);
      const rows = process.platform === 'win32'
        ? await repo.createQueryBuilder('file').select('file.id')
          .where("LOWER(REPLACE(file.filePath, char(92), '/')) IN (:...paths)", { paths: group.map(p => normalizePathForCompare(p)) })
          .getMany()
        : await repo.find({ where: { filePath: In(group) }, select: { id: true } });
      if (rows.some(row => !selectedIds.has(row.id))) {
        throw new ConflictException('A selected source file is also used by content outside the selection');
      }
    }

    const operation = this.jobId + '-' + randomUUID();
    const moves = new Map<string, LibraryFileMove>();
    for (const { libraryId, filePath } of sources) {
      const source = path.resolve(filePath);
      const root = findBestMatchingRoot(source, roots.filter(row => row.libraryId === libraryId).map(row => row.root));
      if (!path.isAbsolute(filePath) || !root || !isPathInsideRoot(source, root, { allowEqual: false }) || isLibraryTrashPath(source)) {
        throw new ConflictException('A selected source file is outside its library or inside the trash folder');
      }
      if (canonicalRoots.some(row => row.libraryId !== libraryId && isPathInsideRoot(source, row.canonical))) {
        throw new ConflictException('A selected source file belongs to overlapping library folders');
      }
      const key = normalizePathForCompare(source);
      if (!moves.has(key) && await assertUnlinkedLibraryPath(root, source, 'file')) {
        const destination = path.join(root, LIBRARY_TRASH_DIRECTORY, operation, path.relative(root, source));
        await assertUnlinkedLibraryPath(root, path.dirname(destination), 'directory');
        moves.set(key, { root, source, destination });
      }
    }
    return [...moves.values()];
  }

  async stage(moves: LibraryFileMove[]): Promise<void> {
    if (!moves.length) return;
    await fs.mkdir(path.dirname(this.journal), { recursive: true, mode: 0o700 });
    const journal = await fs.open(this.journal + '.tmp', 'w', 0o600);
    try {
      await journal.writeFile(JSON.stringify(moves));
      await journal.sync();
    } finally {
      await journal.close();
    }
    await fs.rename(this.journal + '.tmp', this.journal);
    for (const { root, source, destination } of moves) {
      await this.prepareDestination(root, destination);
      if (!await assertUnlinkedLibraryPath(root, source, 'file')) throw new ConflictException('A selected source file disappeared before it could be moved');
      await fs.rename(source, destination);
    }
  }

  async restore(): Promise<void> {
    const raw = await fs.readFile(this.journal, 'utf8').catch(err => {
      if (missing(err)) return null;
      throw err;
    });
    if (raw === null) return;
    for (const { root, source, destination } of (JSON.parse(raw) as LibraryFileMove[]).reverse()) {
      if (!await assertUnlinkedLibraryPath(root, destination, 'file')) continue;
      await this.prepareDestination(root, source);
      await fs.rename(destination, source);
    }
    await this.clear();
  }

  async clear(): Promise<void> {
    await fs.rm(this.journal, { force: true });
  }

  private async prepareDestination(root: string, destination: string): Promise<void> {
    if (await assertUnlinkedLibraryPath(root, destination, 'file')) {
      throw new ConflictException('A file already exists at the destination');
    }
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await assertUnlinkedLibraryPath(root, path.dirname(destination), 'directory');
  }
}
