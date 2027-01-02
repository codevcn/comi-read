import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { normalizePath, resolveContainedPath } from '../../common/path-safety';

@Injectable()
export class StorageService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get coversDir(): string {
    return this.config.coversDir;
  }
  get bookmarksDir(): string {
    return this.config.bookmarksDir;
  }
  get cacheDir(): string {
    return this.config.cacheDir;
  }
  get backupsDir(): string {
    return this.config.backupsDir;
  }
  get tempDir(): string {
    return this.config.tempDir;
  }
  get logsDir(): string {
    return this.config.logsDir;
  }
  get themesDir(): string {
    return this.config.themesDir;
  }
  get fontsDir(): string {
    return this.config.fontsDir;
  }

  resolveCoverPath(fileName: string): string {
    return resolveContainedPath(this.config.coversDir, path.basename(fileName));
  }

  resolveBookmarkPath(fileName: string): string {
    return resolveContainedPath(this.config.bookmarksDir, fileName);
  }

  resolveCachePath(...segments: string[]): string {
    return resolveContainedPath(this.config.cacheDir, path.join(...segments));
  }

  resolveBackupPath(fileName: string): string {
    return resolveContainedPath(this.config.backupsDir, path.basename(fileName));
  }

  resolveFontPath(fileName: string): string {
    return resolveContainedPath(this.config.fontsDir, path.basename(fileName));
  }

  resolveThemePath(fileName: string): string {
    return resolveContainedPath(this.config.themesDir, path.basename(fileName));
  }

  resolveMediaUnderRoots(libraryRoots: string[], candidatePath: string): string {
    for (const root of libraryRoots) {
      try {
        return resolveContainedPath(root, candidatePath);
      } catch {
        // try next root
      }
    }
    throw new Error('Media path is outside configured library roots');
  }

  async exists(p: string): Promise<boolean> {
    try {
      await fsp.access(p, fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  async isDirectoryAccessible(dirPath: string): Promise<boolean> {
    try {
      const stat = await fsp.stat(dirPath);
      if (!stat.isDirectory()) return false;
      await fsp.access(dirPath, fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  async isDirectoryEmpty(dirPath: string): Promise<boolean> {
    const entries = await fsp.readdir(dirPath);
    return entries.length === 0;
  }

  async writeFileAtomic(targetPath: string, data: Buffer | string, modifiedAt?: Date): Promise<void> {
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, data);
    if (modifiedAt) await fsp.utimes(tmp, modifiedAt, modifiedAt);
    await fsp.rename(tmp, targetPath);
  }

  async removeIfExists(p: string): Promise<void> {
    try {
      await fsp.rm(p, { force: true, recursive: true });
    } catch {
      // ignore
    }
  }

  async clearDirectory(dirPath: string): Promise<number> {
    let removed = 0;
    try {
      const entries = await fsp.readdir(dirPath);
      for (const entry of entries) {
        await fsp.rm(path.join(dirPath, entry), { recursive: true, force: true });
        removed++;
      }
    } catch {
      // ignore
    }
    return removed;
  }

  async getDirectorySizeBytes(dirPath: string): Promise<number> {
    let total = 0;
    const walk = async (dir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.isFile()) {
          try {
            total += (await fsp.stat(full)).size;
          } catch {
            // ignore
          }
        }
      }
    };
    await walk(dirPath);
    return total;
  }

  async listSubdirectories(folderPath?: string): Promise<string[]> {
    if (!folderPath || folderPath.trim() === '') {
      // List roots (Windows drive letters or POSIX '/')
      if (process.platform === 'win32') {
        const drives: string[] = [];
        for (let code = 65; code <= 90; code++) {
          const drive = `${String.fromCharCode(code)}:\\`;
          try {
            await fsp.access(drive, fs.constants.R_OK);
            drives.push(normalizePath(drive));
          } catch {
            // not available
          }
        }
        return drives;
      }
      folderPath = '/';
    }
    const entries = await fsp.readdir(folderPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => normalizePath(path.join(folderPath!, e.name)))
      .sort((a, b) => a.localeCompare(b));
  }
}
