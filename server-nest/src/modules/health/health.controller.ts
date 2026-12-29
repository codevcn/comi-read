import * as fs from 'fs';
import * as path from 'path';
import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { Public } from '../auth/auth.guards';

@ApiTags('Health')
@Controller('api/Health')
export class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Public()
  @Get()
  async check(@Res() res: Response) {
    try {
      await this.dataSource.query('SELECT 1');
      res.status(HttpStatus.OK).type('text/plain').send('Ok');
    } catch {
      res.status(HttpStatus.SERVICE_UNAVAILABLE).type('text/plain').send('Unhealthy');
    }
  }
}

interface LocaleMeta {
  fileName: string;
  jsonName: string;
  renderName: string;
  fallbackPct: number;
  isRtl: boolean;
}

const LOCALE_LIST: LocaleMeta[] = [
  { fileName: 'en', jsonName: 'en.json', renderName: 'English', fallbackPct: 100, isRtl: false },
  { fileName: 'vi', jsonName: 'vi.json', renderName: 'Tiếng Việt', fallbackPct: 100, isRtl: false },
  { fileName: 'ja', jsonName: 'ja.json', renderName: '日本語', fallbackPct: 95, isRtl: false },
  { fileName: 'zh_CN', jsonName: 'zh_Hans.json', renderName: '简体中文', fallbackPct: 95, isRtl: false },
  { fileName: 'zh_Hant', jsonName: 'zh_Hant.json', renderName: '繁體中文', fallbackPct: 90, isRtl: false },
  { fileName: 'ko', jsonName: 'ko.json', renderName: '한국어', fallbackPct: 90, isRtl: false },
  { fileName: 'fr', jsonName: 'fr.json', renderName: 'Français', fallbackPct: 95, isRtl: false },
  { fileName: 'de', jsonName: 'de.json', renderName: 'Deutsch', fallbackPct: 95, isRtl: false },
  { fileName: 'es', jsonName: 'es.json', renderName: 'Español', fallbackPct: 95, isRtl: false },
];

function flattenLocaleKeys(obj: Record<string, any>, prefix = '', out = new Set<string>()): Set<string> {
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenLocaleKeys(v, p, out);
    } else if (typeof v !== 'string' || v.trim() !== '') {
      out.add(p);
    }
  }
  return out;
}

@ApiTags('Locale')
@Controller('api/Locale')
export class LocaleController {
  private cached: Array<{ fileName: string; renderName: string; translationCompletion: number; isRtl: boolean; hash: string }> | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private resolveLangsDir(): string | null {
    const candidates = [
      path.join(this.config.wwwrootDir, 'assets', 'langs'),
      path.resolve(process.cwd(), '..', 'UI', 'Web', 'src', 'assets', 'langs'),
      path.resolve(process.cwd(), '..', 'UI', 'Web', 'dist', 'browser', 'assets', 'langs'),
    ];
    return candidates.find((p) => fs.existsSync(path.join(p, 'en.json'))) ?? null;
  }

  @Public()
  @Get()
  getLocales() {
    if (this.cached) return this.cached;
    const dir = this.resolveLangsDir();
    let enKeys: Set<string> | null = null;
    if (dir) {
      try {
        enKeys = flattenLocaleKeys(JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8')));
      } catch {
        enKeys = null;
      }
    }
    this.cached = LOCALE_LIST.map((loc) => {
      let pct = loc.fallbackPct;
      if (dir && enKeys && enKeys.size > 0) {
        if (loc.fileName === 'en') {
          pct = 100;
        } else {
          const target = path.join(dir, loc.jsonName);
          if (fs.existsSync(target)) {
            try {
              const keys = flattenLocaleKeys(JSON.parse(fs.readFileSync(target, 'utf8')));
              let matched = 0;
              for (const k of enKeys) {
                if (keys.has(k)) matched++;
              }
              pct = Math.round((matched / enKeys.size) * 100);
            } catch {
              pct = loc.fallbackPct;
            }
          }
        }
      }
      return {
        fileName: loc.fileName,
        renderName: loc.renderName,
        translationCompletion: pct,
        isRtl: loc.isRtl,
        hash: '',
      };
    });
    return this.cached;
  }
}
