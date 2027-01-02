import * as fsp from 'fs/promises';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, IsNull, Repository } from 'typeorm';
import { Headers, PolicyConstants } from '../../common/constants';
import { AgeRating, LibraryType, MangaFormat, PersonRole, ServerSettingKey } from '../../common/enums';
import {
  AppUserRole,
  ImageFile,
  Library,
  LibrarySeries,
  Series,
  SeriesDailyMetric,
  SeriesMetadataPeople,
  SeriesMetricTotals,
  ServerSetting,
} from '../../infrastructure/database/entities';
import { ImageService } from '../../infrastructure/media/image.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AuthenticatedRequest, Public, RequireRoles } from '../auth/auth.guards';

export const LANDING_CAROUSEL_MAX_ITEMS = 20;
export const LANDING_HERO_MAX_ITEMS = 3;
export const LANDING_SHELF_MAX_LIMIT = 10;
export type LandingSlot = 'carousel' | 'shelf' | 'hero';
export type LandingShelfTimeframe = '7d' | '30d' | 'all';

const DEFAULT_HERO_SERIES_NAMES: readonly string[] = [
  'Higan de Rendezvous',
  'MURCIÉLAGO',
  'Kono Koi, Ittan Mochikaerasete Itadakimasu!',
];

export interface LandingShelfConfig {
  enabled: boolean;
  timeframe: LandingShelfTimeframe;
  limit: number;
  hideMature: boolean;
}

const DEFAULT_SHELF_CONFIG: LandingShelfConfig = {
  enabled: true,
  timeframe: 'all',
  limit: LANDING_SHELF_MAX_LIMIT,
  hideMature: false,
};

const VALID_TIMEFRAMES: ReadonlySet<LandingShelfTimeframe> = new Set(['7d', '30d', 'all']);
const PUBLIC_CACHE_TTL_MS = 5 * 60 * 1000;
const PUBLIC_SUMMARY_MAX_LEN = 320;
const PUBLIC_GENRES_MAX = 4;
const AUTHOR_ROLE_PRIORITY: readonly PersonRole[] = [
  PersonRole.Writer,
  PersonRole.Penciller,
  PersonRole.Inker,
  PersonRole.CoverArtist,
];
const FALLBACK_SPINE_COLORS: readonly string[] = [
  '#1d3b32',
  '#24364a',
  '#3e2934',
  '#2f3b29',
  '#423322',
  '#1d3c47',
  '#322944',
  '#2b3536',
];
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface PublicLandingCarouselItem {
  seriesId: number;
  libraryId: number;
  name: string;
  formatLabel: string;
  coverUrl: string;
}

export interface PublicLandingHeroItem {
  seriesId: number;
  libraryId: number;
  name: string;
  formatLabel: string;
  pages: number;
  coverUrl: string;
}

export interface PublicLandingShelfItem {
  seriesId: number;
  libraryId: number;
  name: string;
  author: string;
  formatLabel: string;
  genres: string[];
  pages: number;
  summary: string;
  primaryColor: string;
  secondaryColor: string;
  coverUrl: string;
}

export interface AdminLandingCarouselItem {
  seriesId: number;
  libraryId: number;
  libraryName: string;
  publicLibraryId: number;
  publicLibraryIsShared: boolean;
  name: string;
  formatLabel: string;
  ageRating: AgeRating;
  hasCover: boolean;
  coverVersion: string;
}

export interface AdminLandingCarouselCandidate extends AdminLandingCarouselItem {
  selected: boolean;
}

export interface AdminLandingShelfPreviewItem {
  seriesId: number;
  libraryId: number;
  libraryName: string;
  name: string;
  formatLabel: string;
  ageRating: AgeRating;
  pages: number;
  views: number;
  hasCover: boolean;
}

export interface AdminLandingShelfResponse {
  config: LandingShelfConfig;
  preview: AdminLandingShelfPreviewItem[];
  maxLimit: number;
}

interface PublicCacheEntry<T> {
  expiresAt: number;
  items: T[];
  allowedCoverIds: Map<number, number>; // seriesId -> coverImageFileId
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&#(\d{1,6});/g, (_, code: string) => {
      const n = Number(code);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => {
      const n = parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function sanitizeSummary(raw?: string | null): string {
  if (!raw) return '';
  const stripped = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  const normalized = decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
  if (normalized.length <= PUBLIC_SUMMARY_MAX_LEN) return normalized;
  const sliced = normalized.slice(0, PUBLIC_SUMMARY_MAX_LEN);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > PUBLIC_SUMMARY_MAX_LEN * 0.65 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?-]+$/, '')}…`;
}

function resolveHexColor(raw: string | null | undefined, fallback: string): string {
  const value = (raw || '').trim();
  if (!HEX_COLOR_RE.test(value)) return fallback;
  // Treat unextracted pure-black defaults as unset so spines keep readable variety
  if (value.toLowerCase() === '#000000') return fallback;
  return value;
}

@Injectable()
export class LandingCarouselService {
  private carouselCache: PublicCacheEntry<PublicLandingCarouselItem> | null = null;
  private heroCache: PublicCacheEntry<PublicLandingHeroItem> | null = null;
  private shelfCache: PublicCacheEntry<PublicLandingShelfItem> | null = null;

  constructor(
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(LibrarySeries) private readonly librarySeriesRepo: Repository<LibrarySeries>,
    @InjectRepository(SeriesMetadataPeople)
    private readonly metadataPeopleRepo: Repository<SeriesMetadataPeople>,
    @InjectRepository(SeriesMetricTotals)
    private readonly metricTotalsRepo: Repository<SeriesMetricTotals>,
    @InjectRepository(SeriesDailyMetric)
    private readonly dailyMetricRepo: Repository<SeriesDailyMetric>,
    @InjectRepository(ImageFile) private readonly imageFileRepo: Repository<ImageFile>,
    @InjectRepository(AppUserRole) private readonly userRoleRepo: Repository<AppUserRole>,
    private readonly storage: StorageService,
    private readonly imageService: ImageService,
  ) {}

  invalidatePublicCache(slot?: LandingSlot): void {
    if (!slot || slot === 'carousel') this.carouselCache = null;
    if (!slot || slot === 'hero') this.heroCache = null;
    if (!slot || slot === 'shelf') this.shelfCache = null;
  }

  private getSettingKey(slot: LandingSlot): ServerSettingKey {
    if (slot === 'shelf') return ServerSettingKey.LandingShelfConfig;
    if (slot === 'hero') return ServerSettingKey.LandingHeroSeriesIds;
    return ServerSettingKey.LandingCarouselSeriesIds;
  }

  private getMaxItems(slot: LandingSlot): number {
    return slot === 'hero' ? LANDING_HERO_MAX_ITEMS : LANDING_CAROUSEL_MAX_ITEMS;
  }

  private parseShelfConfig(raw?: string | null): LandingShelfConfig {
    if (!raw) return { ...DEFAULT_SHELF_CONFIG };
    try {
      const parsed = JSON.parse(raw) as Partial<LandingShelfConfig>;
      const enabled = typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SHELF_CONFIG.enabled;
      const timeframe =
        typeof parsed.timeframe === 'string' && VALID_TIMEFRAMES.has(parsed.timeframe as LandingShelfTimeframe)
          ? (parsed.timeframe as LandingShelfTimeframe)
          : DEFAULT_SHELF_CONFIG.timeframe;
      const nLimit = Number(parsed.limit);
      const limit = Number.isInteger(nLimit)
        ? Math.min(LANDING_SHELF_MAX_LIMIT, Math.max(1, nLimit))
        : DEFAULT_SHELF_CONFIG.limit;
      const hideMature = typeof parsed.hideMature === 'boolean' ? parsed.hideMature : DEFAULT_SHELF_CONFIG.hideMature;
      return { enabled, timeframe, limit, hideMature };
    } catch {
      return { ...DEFAULT_SHELF_CONFIG };
    }
  }

  private async getShelfConfig(): Promise<LandingShelfConfig> {
    const row = await this.settingRepo.findOne({ where: { key: ServerSettingKey.LandingShelfConfig } });
    return this.parseShelfConfig(row?.value);
  }

  private formatUtcDayOffset(daysAgo: number): string {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - daysAgo);
    return d.toISOString().slice(0, 10);
  }

  private parseStoredIds(raw: string | null | undefined, maxItems: number): number[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<number>();
      const ids: number[] = [];
      for (const value of parsed) {
        const n = Number(value);
        if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
          seen.add(n);
          ids.push(n);
          if (ids.length >= maxItems) break;
        }
      }
      return ids;
    } catch {
      return [];
    }
  }

  private async resolveDefaultHeroSeriesIds(allowedOwnerIds?: Set<number>): Promise<number[]> {
    const ownerIds = allowedOwnerIds ?? await this.getAdminOwnerIds();
    const candidates = await this.seriesRepo.find({
      relations: { library: true },
      order: { id: 'ASC' },
    });
    const eligible = candidates.filter((s) => {
      const ownerId = s.library?.ownerUserId ?? null;
      return ownerId === null || ownerIds.has(ownerId);
    });
    if (eligible.length === 0) return [];

    const pubLibMap = await this.buildPublicLibraryMap(eligible);
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const target of DEFAULT_HERO_SERIES_NAMES) {
      const norm = target.trim().toLowerCase();
      const matches = eligible.filter((s) => {
        if (seen.has(s.id)) return false;
        const candidatesNames = [s.name, s.normalizedName, s.originalName, s.localizedName];
        return candidatesNames.some((n) => (n || '').trim().toLowerCase() === norm);
      });
      if (matches.length === 0) continue;
      // Prefer series with a cover image and linked into a shared community library
      matches.sort((a, b) => {
        const coverDiff = Number(!!b.coverImageFileId) - Number(!!a.coverImageFileId);
        if (coverDiff !== 0) return coverDiff;
        const sharedDiff =
          Number(pubLibMap.get(b.id)?.isShared === true) -
          Number(pubLibMap.get(a.id)?.isShared === true);
        if (sharedDiff !== 0) return sharedDiff;
        return a.id - b.id;
      });
      seen.add(matches[0].id);
      ids.push(matches[0].id);
      if (ids.length >= LANDING_HERO_MAX_ITEMS) break;
    }
    return ids;
  }

  private async getStoredIds(slot: LandingSlot = 'carousel'): Promise<number[]> {
    const row = await this.settingRepo.findOne({ where: { key: this.getSettingKey(slot) } });
    if (!row && slot === 'hero') {
      return this.resolveDefaultHeroSeriesIds();
    }
    return this.parseStoredIds(row?.value, this.getMaxItems(slot));
  }

  private async getAdminOwnerIds(): Promise<Set<number>> {
    const roles = await this.userRoleRepo.find({
      relations: { role: true },
    });
    const ids = new Set<number>();
    for (const ur of roles) {
      if (ur.role?.name === PolicyConstants.AdminRole) {
        ids.add(ur.userId);
      }
    }
    return ids;
  }

  private async getAdminLibraryIds(adminUserId: number): Promise<number[]> {
    const libs = await this.libraryRepo.find({
      where: [{ ownerUserId: IsNull() }, { ownerUserId: adminUserId }],
      select: { id: true },
    });
    return libs.map((l) => l.id);
  }

  private resolveFormatLabel(series: Series, homeLibraryType: LibraryType): string {
    const genres = series.metadata?.genres ?? [];
    const tags = series.metadata?.tags ?? [];
    const hasWebtoonLabel = [...genres, ...tags].some((item) => {
      const t = (item.normalizedTitle || item.title || '').toLowerCase();
      return t.includes('webtoon');
    });
    if (hasWebtoonLabel) return 'Webtoon';
    if (
      homeLibraryType === LibraryType.LightNovel ||
      homeLibraryType === LibraryType.Book ||
      series.format === MangaFormat.Epub
    ) {
      return 'Novel';
    }
    if (homeLibraryType === LibraryType.Comic || homeLibraryType === LibraryType.ComicVine) {
      return 'Comic';
    }
    return 'Manga';
  }

  private async buildPublicLibraryMap(seriesList: Series[]): Promise<Map<number, { id: number; isShared: boolean }>> {
    const map = new Map<number, { id: number; isShared: boolean }>();
    if (seriesList.length === 0) return map;

    const seriesIds = seriesList.map((s) => s.id);
    const links = await this.librarySeriesRepo.find({ where: { seriesId: In(seriesIds) } });
    const libIds = new Set<number>(seriesList.map((s) => s.libraryId));
    for (const link of links) libIds.add(link.libraryId);

    const libs = libIds.size > 0
      ? await this.libraryRepo.find({
          where: { id: In(Array.from(libIds)) },
          select: { id: true, isShared: true, name: true, type: true, ownerUserId: true },
        })
      : [];
    const libMap = new Map(libs.map((l) => [l.id, l]));

    const linksBySeries = new Map<number, number[]>();
    for (const link of links) {
      const list = linksBySeries.get(link.seriesId) ?? [];
      list.push(link.libraryId);
      linksBySeries.set(link.seriesId, list);
    }

    for (const series of seriesList) {
      const linkedIds = (linksBySeries.get(series.id) ?? []).slice().sort((a, b) => a - b);
      const sharedId = linkedIds.find((id) => libMap.get(id)?.isShared === true);
      if (sharedId !== undefined) {
        map.set(series.id, { id: sharedId, isShared: true });
      } else {
        const homeLib = libMap.get(series.libraryId);
        map.set(series.id, { id: series.libraryId, isShared: homeLib?.isShared === true });
      }
    }
    return map;
  }

  private resolveGenres(series: Series, formatLabel: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const g of series.metadata?.genres ?? []) {
      const title = (g.title || '').trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(title);
      if (out.length >= PUBLIC_GENRES_MAX) break;
    }
    return out.length > 0 ? out : [formatLabel];
  }

  private async loadAuthorMap(seriesList: Series[]): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    const metaIds = Array.from(
      new Set(
        seriesList
          .map((s) => s.metadata?.id)
          .filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    );
    if (metaIds.length === 0) return result;

    // Fetch people in a separate query to avoid multiplying rows across genres/tags joins
    const rows = await this.metadataPeopleRepo.find({
      where: {
        seriesMetadataId: In(metaIds),
        role: In([...AUTHOR_ROLE_PRIORITY]),
      },
      relations: { person: true },
      order: { orderWeight: 'ASC', personId: 'ASC' },
    });

    const grouped = new Map<number, SeriesMetadataPeople[]>();
    for (const row of rows) {
      const list = grouped.get(row.seriesMetadataId) ?? [];
      list.push(row);
      grouped.set(row.seriesMetadataId, list);
    }

    for (const s of seriesList) {
      const metaId = s.metadata?.id;
      if (!metaId) continue;
      const list = grouped.get(metaId) ?? [];
      if (list.length === 0) continue;

      let chosen: string[] = [];
      for (const role of AUTHOR_ROLE_PRIORITY) {
        const seen = new Set<string>();
        const names: string[] = [];
        for (const item of list) {
          if (item.role !== role) continue;
          const name = (item.person?.name || '').trim();
          if (!name) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          names.push(name);
          if (names.length >= 2) break;
        }
        if (names.length > 0) {
          chosen = names;
          break;
        }
      }
      if (chosen.length > 0) {
        result.set(s.id, chosen.join(', '));
      }
    }
    return result;
  }

  private async getCoverMetaMap(
    seriesList: Series[],
  ): Promise<Map<number, { version: string; primaryColor: string; secondaryColor: string }>> {
    const fileIds = Array.from(
      new Set(seriesList.map((s) => s.coverImageFileId).filter((id): id is number => !!id && id > 0)),
    );
    const map = new Map<number, { version: string; primaryColor: string; secondaryColor: string }>();
    if (fileIds.length === 0) return map;
    const files = await this.imageFileRepo.find({
      where: { id: In(fileIds) },
      select: { id: true, lastModifiedUtc: true, key: true, primaryColor: true, secondaryColor: true },
    });
    for (const f of files) {
      const raw = f.key || f.lastModifiedUtc || String(f.id);
      map.set(f.id, {
        version: encodeURIComponent(raw),
        primaryColor: f.primaryColor || '',
        secondaryColor: f.secondaryColor || '',
      });
    }
    return map;
  }

  async getAdminConfig(
    adminUserId: number,
    slot: LandingSlot = 'carousel',
  ): Promise<{ items: AdminLandingCarouselItem[]; maxItems: number }> {
    const maxItems = this.getMaxItems(slot);
    const ids = await this.getStoredIds(slot);
    if (ids.length === 0) {
      return { items: [], maxItems };
    }

    const adminLibIds = new Set(await this.getAdminLibraryIds(adminUserId));
    const seriesList = await this.seriesRepo.find({
      where: { id: In(ids) },
      relations: { library: true, metadata: { genres: true, tags: true } },
    });
    const byId = new Map(seriesList.map((s) => [s.id, s]));
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((s): s is Series => !!s && adminLibIds.has(s.libraryId));

    const publicLibMap = await this.buildPublicLibraryMap(ordered);
    const coverMeta = await this.getCoverMetaMap(ordered);

    const items: AdminLandingCarouselItem[] = ordered.map((s) => {
      const pub = publicLibMap.get(s.id) ?? { id: s.libraryId, isShared: s.library?.isShared === true };
      const cMeta = s.coverImageFileId ? coverMeta.get(s.coverImageFileId) : undefined;
      return {
        seriesId: s.id,
        libraryId: s.libraryId,
        libraryName: s.library?.name ?? '',
        publicLibraryId: pub.id,
        publicLibraryIsShared: pub.isShared,
        name: s.name,
        formatLabel: this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga),
        ageRating: s.metadata?.ageRating ?? AgeRating.Unknown,
        hasCover: !!s.coverImageFileId,
        coverVersion: s.coverImageFileId ? (cMeta?.version ?? String(s.coverImageFileId)) : '',
      };
    });

    return { items, maxItems };
  }

  async getCandidates(
    adminUserId: number,
    query: string,
    pageNumberRaw: number,
    pageSizeRaw: number,
    slot: LandingSlot = 'carousel',
  ): Promise<{ items: AdminLandingCarouselCandidate[]; totalCount: number; pageNumber: number; pageSize: number }> {
    const pageNumber = Math.max(1, Number.isFinite(pageNumberRaw) ? Math.floor(pageNumberRaw) : 1);
    const pageSize = Math.min(30, Math.max(1, Number.isFinite(pageSizeRaw) ? Math.floor(pageSizeRaw) : 10));
    const trimmed = (query || '').trim().toLowerCase();

    const adminLibIds = await this.getAdminLibraryIds(adminUserId);
    if (adminLibIds.length === 0) {
      return { items: [], totalCount: 0, pageNumber, pageSize };
    }

    const qb = this.seriesRepo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.library', 'lib')
      .leftJoinAndSelect('s.metadata', 'meta')
      .leftJoinAndSelect('meta.genres', 'genre')
      .leftJoinAndSelect('meta.tags', 'tag')
      .where('s.libraryId IN (:...libIds)', { libIds: adminLibIds });

    if (trimmed) {
      qb.andWhere(
        '(LOWER(s.name) LIKE :q OR LOWER(s.localizedName) LIKE :q OR LOWER(s.sortName) LIKE :q)',
        { q: `%${trimmed}%` },
      );
    }

    qb.orderBy('s.normalizedName', 'ASC').addOrderBy('s.id', 'ASC');
    qb.skip((pageNumber - 1) * pageSize).take(pageSize);

    const [rows, totalCount] = await qb.getManyAndCount();
    const selectedSet = new Set(await this.getStoredIds(slot));
    const publicLibMap = await this.buildPublicLibraryMap(rows);
    const coverMeta = await this.getCoverMetaMap(rows);

    const items: AdminLandingCarouselCandidate[] = rows.map((s) => {
      const pub = publicLibMap.get(s.id) ?? { id: s.libraryId, isShared: s.library?.isShared === true };
      const cMeta = s.coverImageFileId ? coverMeta.get(s.coverImageFileId) : undefined;
      return {
        seriesId: s.id,
        libraryId: s.libraryId,
        libraryName: s.library?.name ?? '',
        publicLibraryId: pub.id,
        publicLibraryIsShared: pub.isShared,
        name: s.name,
        formatLabel: this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga),
        ageRating: s.metadata?.ageRating ?? AgeRating.Unknown,
        hasCover: !!s.coverImageFileId,
        coverVersion: s.coverImageFileId ? (cMeta?.version ?? String(s.coverImageFileId)) : '',
        selected: selectedSet.has(s.id),
      };
    });

    return { items, totalCount, pageNumber, pageSize };
  }

  async saveAdminConfig(
    adminUserId: number,
    rawIds: unknown,
    slot: LandingSlot = 'carousel',
  ): Promise<{ items: AdminLandingCarouselItem[]; maxItems: number }> {
    const maxItems = this.getMaxItems(slot);
    if (!Array.isArray(rawIds)) {
      throw new BadRequestException('seriesIds must be an array');
    }

    const seen = new Set<number>();
    const ids: number[] = [];
    for (const item of rawIds) {
      const id = Number(item);
      if (!Number.isInteger(id) || id <= 0) {
        throw new BadRequestException('All seriesIds must be positive integers');
      }
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }

    if (ids.length > maxItems) {
      throw new BadRequestException(`Maximum ${maxItems} series allowed`);
    }

    if (ids.length > 0) {
      const seriesList = await this.seriesRepo.find({
        where: { id: In(ids) },
        relations: { library: true },
      });
      if (seriesList.length !== ids.length) {
        throw new BadRequestException('One or more series could not be found');
      }
      for (const s of seriesList) {
        const ownerId = s.library?.ownerUserId ?? null;
        if (ownerId !== null && ownerId !== adminUserId) {
          throw new ForbiddenException('Only system or admin-owned libraries can be featured on the landing page');
        }
      }
    }

    const settingKey = this.getSettingKey(slot);
    const existing = await this.settingRepo.findOne({ where: { key: settingKey } });
    const serialized = JSON.stringify(ids);
    if (existing) {
      existing.value = serialized;
      await this.settingRepo.save(existing);
    } else {
      await this.settingRepo.save(
        this.settingRepo.create({ key: settingKey, value: serialized }),
      );
    }

    this.invalidatePublicCache(slot);
    return this.getAdminConfig(adminUserId, slot);
  }

  private async loadOrderedPublicSeries(slot: LandingSlot): Promise<Series[]> {
    const ids = await this.getStoredIds(slot);
    if (ids.length === 0) return [];
    const adminOwnerIds = await this.getAdminOwnerIds();
    const seriesList = await this.seriesRepo.find({
      where: { id: In(ids) },
      relations: { library: true, metadata: { genres: true, tags: true } },
    });
    const byId = new Map(seriesList.map((s) => [s.id, s]));
    return ids.map((id) => byId.get(id)).filter((s): s is Series => {
      if (!s || !s.coverImageFileId) return false;
      const ownerId = s.library?.ownerUserId ?? null;
      return ownerId === null || adminOwnerIds.has(ownerId);
    });
  }

  private async loadPublicCarouselCache(): Promise<PublicCacheEntry<PublicLandingCarouselItem>> {
    const now = Date.now();
    if (this.carouselCache && this.carouselCache.expiresAt > now) {
      return this.carouselCache;
    }

    const ordered = await this.loadOrderedPublicSeries('carousel');
    const items: PublicLandingCarouselItem[] = [];
    const allowedCoverIds = new Map<number, number>();

    if (ordered.length > 0) {
      const publicLibMap = await this.buildPublicLibraryMap(ordered);
      const coverMeta = await this.getCoverMetaMap(ordered);

      for (const s of ordered) {
        const pub = publicLibMap.get(s.id);
        const version = s.coverImageFileId ? (coverMeta.get(s.coverImageFileId)?.version ?? String(s.coverImageFileId)) : '1';
        items.push({
          seriesId: s.id,
          libraryId: pub?.id ?? s.libraryId,
          name: s.name,
          formatLabel: this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga),
          coverUrl: `/api/public/landing-carousel/cover?seriesId=${s.id}&v=${version}`,
        });
        allowedCoverIds.set(s.id, s.coverImageFileId!);
      }
    }

    this.carouselCache = {
      expiresAt: now + PUBLIC_CACHE_TTL_MS,
      items,
      allowedCoverIds,
    };
    return this.carouselCache;
  }

  private async loadPublicHeroCache(): Promise<PublicCacheEntry<PublicLandingHeroItem>> {
    const now = Date.now();
    if (this.heroCache && this.heroCache.expiresAt > now) {
      return this.heroCache;
    }

    const ordered = await this.loadOrderedPublicSeries('hero');
    const items: PublicLandingHeroItem[] = [];
    const allowedCoverIds = new Map<number, number>();

    if (ordered.length > 0) {
      const publicLibMap = await this.buildPublicLibraryMap(ordered);
      const coverMeta = await this.getCoverMetaMap(ordered);

      for (const s of ordered) {
        const pub = publicLibMap.get(s.id);
        const version = s.coverImageFileId
          ? (coverMeta.get(s.coverImageFileId)?.version ?? String(s.coverImageFileId))
          : '1';
        items.push({
          seriesId: s.id,
          libraryId: pub?.id ?? s.libraryId,
          name: s.name,
          formatLabel: this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga),
          pages: Math.max(0, Number(s.pages) || 0),
          coverUrl: `/api/public/landing-hero/cover?seriesId=${s.id}&v=${version}`,
        });
        allowedCoverIds.set(s.id, s.coverImageFileId!);
      }
    }

    this.heroCache = {
      expiresAt: now + PUBLIC_CACHE_TTL_MS,
      items,
      allowedCoverIds,
    };
    return this.heroCache;
  }

  private async loadRankedSharedShelfSeries(
    config: LandingShelfConfig,
  ): Promise<Array<{ series: Series; sharedLibraryId: number; sharedLibraryName: string; views: number }>> {
    if (!config.enabled) return [];

    const adminOwnerIds = await this.getAdminOwnerIds();
    const sharedLibs = (await this.libraryRepo.find({
      where: { isShared: true },
      select: { id: true, name: true, ownerUserId: true },
      order: { id: 'ASC' },
    })).filter((l) => l.ownerUserId === null || adminOwnerIds.has(l.ownerUserId));

    if (sharedLibs.length === 0) return [];
    const sharedLibIds = sharedLibs.map((l) => l.id);
    const sharedLibNameMap = new Map(sharedLibs.map((l) => [l.id, l.name]));

    // Include series physically housed in a shared library OR virtually linked into one via LibrarySeries
    const [homeSeriesRows, virtualLinks] = await Promise.all([
      this.seriesRepo.find({
        where: { libraryId: In(sharedLibIds) },
        select: { id: true, libraryId: true },
      }),
      this.librarySeriesRepo.find({
        where: { libraryId: In(sharedLibIds) },
        select: { seriesId: true, libraryId: true },
      }),
    ]);

    const sharedLibForSeries = new Map<number, number>();
    for (const row of homeSeriesRows) {
      const prev = sharedLibForSeries.get(row.id);
      if (prev === undefined || row.libraryId < prev) {
        sharedLibForSeries.set(row.id, row.libraryId);
      }
    }
    for (const link of virtualLinks) {
      const prev = sharedLibForSeries.get(link.seriesId);
      if (prev === undefined || link.libraryId < prev) {
        sharedLibForSeries.set(link.seriesId, link.libraryId);
      }
    }

    const candidateIds = Array.from(sharedLibForSeries.keys());
    if (candidateIds.length === 0) return [];

    // Aggregate views by seriesId (NOT by metric.libraryId) so virtually linked series keep their true view totals
    const viewsMap = new Map<number, number>();
    const wantToReadMap = new Map<number, number>();
    if (config.timeframe === 'all') {
      const totals = await this.metricTotalsRepo.find({
        where: { seriesId: In(candidateIds) },
        select: { seriesId: true, totalViews: true, wantToReadCount: true },
      });
      for (const t of totals) {
        if (t.totalViews > 0) {
          viewsMap.set(t.seriesId, t.totalViews);
          wantToReadMap.set(t.seriesId, t.wantToReadCount);
        }
      }
    } else {
      const daysAgo = config.timeframe === '7d' ? 6 : 29;
      const cutoffUtc = this.formatUtcDayOffset(daysAgo);
      const rawRows = await this.dailyMetricRepo
        .createQueryBuilder('m')
        .select('m.seriesId', 'seriesId')
        .addSelect('SUM(m.views)', 'views')
        .where('m.seriesId IN (:...ids)', { ids: candidateIds })
        .andWhere('m.dayUtc >= :cutoff', { cutoff: cutoffUtc })
        .groupBy('m.seriesId')
        .getRawMany<{ seriesId: string | number; views: string | number }>();
      for (const r of rawRows) {
        const sId = Number(r.seriesId);
        const v = Number(r.views) || 0;
        if (sId > 0 && v > 0) {
          viewsMap.set(sId, v);
        }
      }
    }

    const positiveViewIds = Array.from(viewsMap.keys());
    if (positiveViewIds.length === 0) return [];

    const seriesList = await this.seriesRepo.find({
      where: { id: In(positiveViewIds) },
      relations: { library: true, metadata: { genres: true, tags: true } },
    });

    const filtered = seriesList.filter((s) => {
      if (!s.coverImageFileId) return false;
      const homeOwner = s.library?.ownerUserId ?? null;
      if (homeOwner !== null && !adminOwnerIds.has(homeOwner)) return false;
      if (config.hideMature) {
        const rating = s.metadata?.ageRating ?? AgeRating.Unknown;
        if (rating >= AgeRating.Mature17Plus) return false;
      }
      return (viewsMap.get(s.id) ?? 0) > 0;
    });

    filtered.sort((a, b) => {
      const vDiff = (viewsMap.get(b.id) ?? 0) - (viewsMap.get(a.id) ?? 0);
      if (vDiff !== 0) return vDiff;
      if (config.timeframe === 'all') {
        const wDiff = (wantToReadMap.get(b.id) ?? 0) - (wantToReadMap.get(a.id) ?? 0);
        if (wDiff !== 0) return wDiff;
      }
      return b.id - a.id;
    });

    return filtered.slice(0, config.limit).map((series) => {
      const sharedLibraryId = sharedLibForSeries.get(series.id) ?? series.libraryId;
      return {
        series,
        sharedLibraryId,
        sharedLibraryName: sharedLibNameMap.get(sharedLibraryId) ?? series.library?.name ?? '',
        views: viewsMap.get(series.id) ?? 0,
      };
    });
  }

  async getAdminShelfConfig(): Promise<AdminLandingShelfResponse> {
    const config = await this.getShelfConfig();
    const ranked = await this.loadRankedSharedShelfSeries(config);
    const preview: AdminLandingShelfPreviewItem[] = ranked.map(({ series: s, sharedLibraryId, sharedLibraryName, views }) => ({
      seriesId: s.id,
      libraryId: sharedLibraryId,
      libraryName: sharedLibraryName,
      name: s.name,
      formatLabel: this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga),
      ageRating: s.metadata?.ageRating ?? AgeRating.Unknown,
      pages: Math.max(0, Number(s.pages) || 0),
      views,
      hasCover: !!s.coverImageFileId,
    }));
    return { config, preview, maxLimit: LANDING_SHELF_MAX_LIMIT };
  }

  async saveAdminShelfConfig(raw: Record<string, unknown> | undefined): Promise<AdminLandingShelfResponse> {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestException('Invalid shelf configuration');
    }
    const enabled = raw['enabled'];
    const timeframe = raw['timeframe'];
    const limit = Number(raw['limit']);
    const hideMature = raw['hideMature'];

    if (typeof enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean');
    }
    if (typeof timeframe !== 'string' || !VALID_TIMEFRAMES.has(timeframe as LandingShelfTimeframe)) {
      throw new BadRequestException('timeframe must be one of: 7d, 30d, all');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > LANDING_SHELF_MAX_LIMIT) {
      throw new BadRequestException(`limit must be an integer between 1 and ${LANDING_SHELF_MAX_LIMIT}`);
    }
    if (typeof hideMature !== 'boolean') {
      throw new BadRequestException('hideMature must be a boolean');
    }

    const nextConfig: LandingShelfConfig = {
      enabled,
      timeframe: timeframe as LandingShelfTimeframe,
      limit,
      hideMature,
    };

    const existing = await this.settingRepo.findOne({ where: { key: ServerSettingKey.LandingShelfConfig } });
    const serialized = JSON.stringify(nextConfig);
    if (existing) {
      existing.value = serialized;
      await this.settingRepo.save(existing);
    } else {
      await this.settingRepo.save(
        this.settingRepo.create({ key: ServerSettingKey.LandingShelfConfig, value: serialized }),
      );
    }

    this.invalidatePublicCache('shelf');
    return this.getAdminShelfConfig();
  }

  private async loadPublicShelfCache(): Promise<PublicCacheEntry<PublicLandingShelfItem>> {
    const now = Date.now();
    if (this.shelfCache && this.shelfCache.expiresAt > now) {
      return this.shelfCache;
    }

    const config = await this.getShelfConfig();
    const ranked = await this.loadRankedSharedShelfSeries(config);
    const items: PublicLandingShelfItem[] = [];
    const allowedCoverIds = new Map<number, number>();

    if (ranked.length > 0) {
      const ordered = ranked.map((r) => r.series);
      const [coverMeta, authorMap] = await Promise.all([
        this.getCoverMetaMap(ordered),
        this.loadAuthorMap(ordered),
      ]);

      // Public payload intentionally omits raw view counts; views only determine ranking order
      for (const { series: s, sharedLibraryId } of ranked) {
        const cMeta = s.coverImageFileId ? coverMeta.get(s.coverImageFileId) : undefined;
        const version = cMeta?.version ?? String(s.coverImageFileId ?? 1);
        const formatLabel = this.resolveFormatLabel(s, s.library?.type ?? LibraryType.Manga);
        const fallbackColor = FALLBACK_SPINE_COLORS[s.id % FALLBACK_SPINE_COLORS.length];
        const primaryColor = resolveHexColor(cMeta?.primaryColor, fallbackColor);
        const secondaryColor = resolveHexColor(cMeta?.secondaryColor, '#4ac694');

        items.push({
          seriesId: s.id,
          libraryId: sharedLibraryId,
          name: s.name,
          author: authorMap.get(s.id) ?? '',
          formatLabel,
          genres: this.resolveGenres(s, formatLabel),
          pages: Math.max(0, Number(s.pages) || 0),
          summary: sanitizeSummary(s.metadata?.summary),
          primaryColor,
          secondaryColor,
          coverUrl: `/api/public/landing-shelf/cover?seriesId=${s.id}&v=${version}`,
        });
        allowedCoverIds.set(s.id, s.coverImageFileId!);
      }
    }

    this.shelfCache = {
      expiresAt: now + PUBLIC_CACHE_TTL_MS,
      items,
      allowedCoverIds,
    };
    return this.shelfCache;
  }

  async getPublicItems(): Promise<{ items: PublicLandingCarouselItem[] }> {
    const cache = await this.loadPublicCarouselCache();
    return { items: cache.items };
  }

  async getPublicHeroItems(): Promise<{ items: PublicLandingHeroItem[] }> {
    const cache = await this.loadPublicHeroCache();
    return { items: cache.items };
  }

  async getPublicShelfItems(): Promise<{ items: PublicLandingShelfItem[] }> {
    const cache = await this.loadPublicShelfCache();
    return { items: cache.items };
  }

  private async serveAllowedCover(
    seriesId: number,
    slot: LandingSlot,
    res: Response,
  ): Promise<void> {
    if (!Number.isInteger(seriesId) || seriesId <= 0) {
      throw new NotFoundException('Cover not found');
    }
    const cache = slot === 'shelf'
      ? await this.loadPublicShelfCache()
      : slot === 'hero'
        ? await this.loadPublicHeroCache()
        : await this.loadPublicCarouselCache();
    const coverFileId = cache.allowedCoverIds.get(seriesId);
    if (!coverFileId) {
      throw new ForbiddenException('Series is not featured on the landing page');
    }
    const img = await this.imageFileRepo.findOne({ where: { id: coverFileId } });
    if (!img) throw new NotFoundException('Cover not found');
    const filePath = this.storage.resolveCoverPath(img.fileName);
    let buf: Buffer;
    try {
      buf = await fsp.readFile(filePath);
    } catch {
      throw new NotFoundException('Cover not found');
    }
    res.setHeader(Headers.RobotsTag, 'noindex, nofollow');
    res.setHeader('Content-Type', this.imageService.getContentTypeForFile(filePath));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buf);
  }

  async servePublicCover(seriesId: number, res: Response): Promise<void> {
    await this.serveAllowedCover(seriesId, 'carousel', res);
  }

  async servePublicHeroCover(seriesId: number, res: Response): Promise<void> {
    await this.serveAllowedCover(seriesId, 'hero', res);
  }

  async servePublicShelfCover(seriesId: number, res: Response): Promise<void> {
    await this.serveAllowedCover(seriesId, 'shelf', res);
  }
}

@ApiTags('Admin')
@Controller('api/admin/landing-hero')
export class AdminLandingHeroController {
  constructor(private readonly service: LandingCarouselService) {}

  @Get()
  @RequireRoles(PolicyConstants.AdminRole)
  getConfig(@Req() req: AuthenticatedRequest) {
    return this.service.getAdminConfig(req.user!.userId, 'hero');
  }

  @Get('candidates')
  @RequireRoles(PolicyConstants.AdminRole)
  getCandidates(
    @Req() req: AuthenticatedRequest,
    @Query('query') query = '',
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '10',
  ) {
    return this.service.getCandidates(req.user!.userId, query, Number(pageNumber), Number(pageSize), 'hero');
  }

  @Put()
  @RequireRoles(PolicyConstants.AdminRole)
  saveConfig(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds?: unknown }) {
    return this.service.saveAdminConfig(req.user!.userId, body?.seriesIds, 'hero');
  }
}

@ApiTags('Admin')
@Controller('api/admin/landing-carousel')
export class AdminLandingCarouselController {
  constructor(private readonly service: LandingCarouselService) {}

  @Get()
  @RequireRoles(PolicyConstants.AdminRole)
  getConfig(@Req() req: AuthenticatedRequest) {
    return this.service.getAdminConfig(req.user!.userId, 'carousel');
  }

  @Get('candidates')
  @RequireRoles(PolicyConstants.AdminRole)
  getCandidates(
    @Req() req: AuthenticatedRequest,
    @Query('query') query = '',
    @Query('pageNumber') pageNumber = '1',
    @Query('pageSize') pageSize = '10',
  ) {
    return this.service.getCandidates(req.user!.userId, query, Number(pageNumber), Number(pageSize), 'carousel');
  }

  @Put()
  @RequireRoles(PolicyConstants.AdminRole)
  saveConfig(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds?: unknown }) {
    return this.service.saveAdminConfig(req.user!.userId, body?.seriesIds, 'carousel');
  }
}

@ApiTags('Admin')
@Controller('api/admin/landing-shelf')
export class AdminLandingShelfController {
  constructor(private readonly service: LandingCarouselService) {}

  @Get()
  @RequireRoles(PolicyConstants.AdminRole)
  getConfig() {
    return this.service.getAdminShelfConfig();
  }

  @Put()
  @RequireRoles(PolicyConstants.AdminRole)
  saveConfig(@Body() body: Record<string, unknown>) {
    return this.service.saveAdminShelfConfig(body);
  }
}

@ApiTags('Public')
@Controller('api/public/landing-carousel')
export class PublicLandingCarouselController {
  constructor(private readonly service: LandingCarouselService) {}

  @Public()
  @Get()
  async getPublic(@Res({ passthrough: true }) res: Response) {
    res.setHeader(Headers.RobotsTag, 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-cache');
    return this.service.getPublicItems();
  }

  @Public()
  @Get('cover')
  async getPublicCover(@Query('seriesId') seriesId: string, @Res() res: Response) {
    await this.service.servePublicCover(Number(seriesId), res);
  }
}

@ApiTags('Public')
@Controller('api/public/landing-hero')
export class PublicLandingHeroController {
  constructor(private readonly service: LandingCarouselService) {}

  @Public()
  @Get()
  async getPublic(@Res({ passthrough: true }) res: Response) {
    res.setHeader(Headers.RobotsTag, 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-cache');
    return this.service.getPublicHeroItems();
  }

  @Public()
  @Get('cover')
  async getPublicCover(@Query('seriesId') seriesId: string, @Res() res: Response) {
    await this.service.servePublicHeroCover(Number(seriesId), res);
  }
}

@ApiTags('Public')
@Controller('api/public/landing-shelf')
export class PublicLandingShelfController {
  constructor(private readonly service: LandingCarouselService) {}

  @Public()
  @Get()
  async getPublic(@Res({ passthrough: true }) res: Response) {
    res.setHeader(Headers.RobotsTag, 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-cache');
    return this.service.getPublicShelfItems();
  }

  @Public()
  @Get('cover')
  async getPublicCover(@Query('seriesId') seriesId: string, @Res() res: Response) {
    await this.service.servePublicShelfCover(Number(seriesId), res);
  }
}
