import * as path from 'path';
import {
  ParserConstants,
  SUPPORTED_ARCHIVE_EXTENSIONS,
  SUPPORTED_EPUB_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  SUPPORTED_PDF_EXTENSIONS,
} from '../../common/constants';
import { LibraryType, MangaFormat } from '../../common/enums';
import { normalizePath, normalizeSeriesName } from '../../common/path-safety';
import type { ComicInfo } from '../../infrastructure/media/archive.service';

export interface ParsedInfo {
  series: string;
  localizedSeries: string;
  seriesSort: string;
  volumes: string;
  chapters: string;
  minNumber: number;
  maxNumber: number;
  volumeMinNumber: number;
  volumeMaxNumber: number;
  title: string;
  filename: string;
  fullFilePath: string;
  format: MangaFormat;
  isSpecial: boolean;
  specialIndex: number;
  edition: string;
  hasEndMarker: boolean;
  comicInfo?: ComicInfo | null;
}

const SPECIAL_KEYWORDS = [
  'special', 'reference', "director's cut", 'box set', 'box-set', 'annual',
  'anthology', 'epilogue', 'one shot', 'one-shot', 'prologue', 'tpb',
  'trade paper back', 'omnibus', 'compendium', 'absolute', 'graphic novel',
  'fcbd', 'giant size', 'omake', 'extra',
];

const SPECIAL_MARKER_RE = /(?<![a-z0-9])SP(?<idx>\d+)(?![a-z\d])/i;
const END_MARKER_RE = /(\((?:완결?|完)\)|\[(?:완결?|完)\])/i;
const COVER_FILE_RE = /^(?:!?cover|folder)(?:\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?))$/i;
const SEASON_FOLDER_RE = /^(?:season|s)\s*\d+$/i;
const EDITION_RE = /\b((?:digital|collectors?|deluxe|limited|special|expanded|omnibus|absolute|master|vizbig|color|colored|uncensored|revised|anniversary)\s*(?:edition|ed\.?))\b/i;
const RELEASE_YEAR_RE = /\(\s*(19|20)\d{2}(?:-\d{2,4})?\s*\)/g;
const BRACKET_TAG_RE = /\[(?!\s)[^\]]*(?<!\s)\]/g;
const PAREN_RELEASE_TAG_RE = /\(\s*(?:digital|scan|web|hq|lq|eng|en|jp|kr|cn|vi|viet|raw|ongoing|complete|completed|cbz|cbr|c2c|rip|ocr|tl|mtl|danke|empire|lucaz|anonymous\d*|[\d]+\s*pages?)\b[^)]*\)/gi;

const VOLUME_PATTERNS: RegExp[] = [
  // Thai / Russian / Japanese / Korean
  /(?:เล่ม|เล่มที่)\s*\.?\s*_?(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/i,
  /Том(?:а)?\.?[\s_]*(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/i,
  /第(\d+(?:-\d+)?)巻/,
  /(?:^|[\s_\-.(\[])(?:vol(?:ume)?|tome|bk|book|v)\.?\s*_?-?\s*(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)(?![a-z])/i,
  /(?:^|[\s_\-.])t(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)(?=[\s_\-.\[(]|$)/i,
  /(?:^|[\s_\-.])(\d+(?:-\d+)?)\s*(?:권|巻)/,
];

const CHAPTER_PATTERNS: RegExp[] = [
  /Глава|глава|Главы/i,
  /(?:^|[\s_\-.(\[])(?:chapters?|ch(?:p)?|ep(?:isode)?)\.?\s*_?-?\s*(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/i,
  /(?:^|[\s_\-.(\[])issue\s*#?(-?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/i,
  /#(-?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)/,
  /(?:^|[\s_\-.])c(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)(?=[\s_\-.\[(]|$)/i,
  /(?:^|[\s_\-.])(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)\s*(?:화|話)/,
  /(?:^|[\s_\-.])(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)\s*$/,
];

const SERIES_SPLIT_RE = /(?:[\s_\-]+)(?:vol(?:ume)?|tome|ch(?:apter|p)?|ep(?:isode)?|issue|v|c|t|s|sp)\.?\s*#?\d|\s+\d{4}\)|\s+#\d|\s*\(\d{4}/i;

export class KavitaParser {
  static readonly DefaultChapter = ParserConstants.DefaultChapter;
  static readonly LooseLeafVolume = ParserConstants.LooseLeafVolume;
  static readonly SpecialVolume = ParserConstants.SpecialVolume;

  static isImage(filePath: string): boolean {
    return SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
  }

  static isArchive(filePath: string): boolean {
    return SUPPORTED_ARCHIVE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
  }

  static isEpub(filePath: string): boolean {
    return SUPPORTED_EPUB_EXTENSIONS.has(path.extname(filePath).toLowerCase());
  }

  static isPdf(filePath: string): boolean {
    return SUPPORTED_PDF_EXTENSIONS.has(path.extname(filePath).toLowerCase());
  }

  static parseFormat(filePath: string): MangaFormat {
    if (this.isImage(filePath)) return MangaFormat.Image;
    if (this.isEpub(filePath)) return MangaFormat.Epub;
    if (this.isPdf(filePath)) return MangaFormat.Pdf;
    if (this.isArchive(filePath)) return MangaFormat.Archive;
    return MangaFormat.Unknown;
  }

  static normalize(name: string): string {
    return normalizeSeriesName(name);
  }

  static normalizePath(p: string): string {
    return normalizePath(p);
  }

  static isCoverImage(fileName: string): boolean {
    return COVER_FILE_RE.test(path.basename(fileName));
  }

  static isSeasonFolder(folderName: string): boolean {
    return SEASON_FOLDER_RE.test(folderName.trim());
  }

  static hasEndMarker(name: string): boolean {
    return END_MARKER_RE.test(name);
  }

  static isSpecialTitle(name: string, libraryType: LibraryType): boolean {
    if (SPECIAL_MARKER_RE.test(name)) return true;
    if (libraryType === LibraryType.Comic || libraryType === LibraryType.ComicVine) {
      // Comic TPB/Omnibus/Annual/One-Shot check
      const low = name.toLowerCase();
      return SPECIAL_KEYWORDS.some((kw) => new RegExp(`(?:^|[\\s_\\-(])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[\\s_\\-)])`, 'i').test(low));
    }
    const low = name.toLowerCase();
    return ['omake', 'extra', 'one-shot', 'one shot', 'special', 'prologue', 'epilogue'].some((kw) =>
      new RegExp(`(?:^|[\\s_\\-(])${kw}(?:$|[\\s_\\-)])`, 'i').test(low),
    );
  }

  static cleanTitle(raw: string, isComic = false): string {
    let s = raw
      .replace(/\.(?:cbz|cbr|cb7|cbt|zip|rar|7z|tar|epub|pdf|png|jpe?g|webp|gif|avif)$/i, '')
      .replace(BRACKET_TAG_RE, ' ')
      .replace(PAREN_RELEASE_TAG_RE, ' ')
      .replace(END_MARKER_RE, ' ');

    if (!isComic) {
      s = s.replace(RELEASE_YEAR_RE, ' ');
    }
    s = s
      .replace(/_/g, ' ')
      .replace(/\s*[-–—]\s*$/g, '')
      .replace(/^[\s\-–—_]+/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return s;
  }

  static exactChapterNumber(raw?: string): string | null {
    const value = raw?.trim().replace(/^(-?)0+(?=\d)/, '$1') ?? '';
    return /^-?\d+(?:\.\d+)?$/.test(value) ? value : null;
  }

  static parseRange(raw: string): { min: number; max: number; normalized: string } {
    if (!raw || raw === ParserConstants.DefaultChapter || raw === ParserConstants.LooseLeafVolume) {
      return { min: ParserConstants.DefaultChapterNumber, max: ParserConstants.DefaultChapterNumber, normalized: ParserConstants.DefaultChapter };
    }
    if (raw === ParserConstants.SpecialVolume) {
      return { min: ParserConstants.SpecialVolumeNumber, max: ParserConstants.SpecialVolumeNumber, normalized: ParserConstants.SpecialVolume };
    }
    const cleaned = raw.trim().replace(/^0+(?=\d)/, '');
    const m = /^(-?\d+(?:\.\d+)?)(?:\s*-\s*(-?\d+(?:\.\d+)?))?$/.exec(cleaned);
    if (!m) {
      return { min: ParserConstants.DefaultChapterNumber, max: ParserConstants.DefaultChapterNumber, normalized: cleaned || ParserConstants.DefaultChapter };
    }
    const min = Number(m[1]);
    const max = m[2] !== undefined ? Number(m[2]) : min;
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(n));
    return {
      min,
      max: Number.isFinite(max) && max >= min ? max : min,
      normalized: m[2] !== undefined ? `${fmt(min)}-${fmt(max)}` : fmt(min),
    };
  }

  static parseVolume(name: string): string {
    const cleaned = name.replace(BRACKET_TAG_RE, ' ').replace(PAREN_RELEASE_TAG_RE, ' ');
    for (const re of VOLUME_PATTERNS) {
      const m = re.exec(cleaned);
      if (m && m[1]) {
        return this.parseRange(m[1]).normalized;
      }
    }
    return ParserConstants.LooseLeafVolume;
  }

  static parseChapter(name: string, _libraryType: LibraryType = LibraryType.Manga): string {
    let cleaned = name
      .replace(BRACKET_TAG_RE, ' ')
      .replace(PAREN_RELEASE_TAG_RE, ' ')
      .replace(RELEASE_YEAR_RE, ' ')
      .replace(/\.(?:cbz|cbr|cb7|cbt|zip|rar|7z|tar|epub|pdf)$/i, '')
      .trim();

    // Strip volume token so we don't confuse vol 04 with chapter 04
    const volCleaned = cleaned.replace(/(?:vol(?:ume)?|tome|bk|book)\.?\s*_?-?\s*\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?/gi, ' ');
    for (const re of CHAPTER_PATTERNS) {
      const m = re.exec(volCleaned);
      if (m && m[1]) {
        return this.parseRange(m[1]).normalized;
      }
    }
    // Check Russian chapter explicitly
    const ru = /(?:\s|_)?(\d+(?:\.\d+|-\d+)?)\s*(?:Глава|глава|Главы)|(?:Глава|глава|Главы)\.?\s*_?(\d+(?:\.\d+|-\d+)?)/i.exec(cleaned);
    if (ru) {
      return this.parseRange(ru[1] || ru[2]).normalized;
    }
    return ParserConstants.DefaultChapter;
  }

  static parseSeries(name: string, libraryType: LibraryType): string {
    const isComic = libraryType === LibraryType.Comic || libraryType === LibraryType.ComicVine;
    const cleaned = this.cleanTitle(name, isComic);
    if (!cleaned) return '';

    const splitIdx = cleaned.search(SERIES_SPLIT_RE);
    if (splitIdx > 0) {
      return this.cleanTitle(cleaned.slice(0, splitIdx), isComic);
    }

    // Fallback: strip trailing bare number like "My Manga 005"
    const trailingNum = /^(.*?)(?:[\s_\-]+)(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)$/.exec(cleaned);
    if (trailingNum && trailingNum[1].trim().length > 0 && !/^(?:vol|ch|chapter|episode|ep|part|season|s|v|c)$/i.test(trailingNum[1].trim())) {
      return this.cleanTitle(trailingNum[1], isComic);
    }

    return cleaned;
  }

  static parseFileName(name: string, libraryType: LibraryType = LibraryType.Manga): ParsedInfo {
    const base = path.basename(name, path.extname(name));
    const editionMatch = EDITION_RE.exec(base);
    const edition = editionMatch ? editionMatch[1] : '';
    const specialMatch = SPECIAL_MARKER_RE.exec(base);
    const isSpecialMarker = Boolean(specialMatch);
    let volumes = this.parseVolume(base);
    let chapters = this.parseChapter(base, libraryType);
    let isSpecial = isSpecialMarker;

    if (!isSpecial && volumes === ParserConstants.LooseLeafVolume && chapters === ParserConstants.DefaultChapter) {
      if (this.isSpecialTitle(base, libraryType)) {
        isSpecial = true;
      }
    }

    if (isSpecialMarker) {
      volumes = ParserConstants.SpecialVolume;
      chapters = ParserConstants.DefaultChapter;
    } else if (isSpecial) {
      volumes = ParserConstants.SpecialVolume;
    }

    let series = this.parseSeries(base, libraryType);
    if (edition && series.includes(edition)) {
      series = this.cleanTitle(series.replace(edition, ''), libraryType === LibraryType.Comic || libraryType === LibraryType.ComicVine);
    }

    const chRange = this.parseRange(chapters);
    const volRange = this.parseRange(volumes);

    return {
      series: series || this.cleanTitle(base, libraryType === LibraryType.Comic),
      localizedSeries: '',
      seriesSort: series || this.cleanTitle(base, libraryType === LibraryType.Comic),
      volumes: volRange.normalized,
      chapters: chRange.normalized,
      minNumber: chRange.min,
      maxNumber: chRange.max,
      volumeMinNumber: volRange.min,
      volumeMaxNumber: volRange.max,
      title: isSpecial ? this.cleanTitle(base, false) : chRange.normalized !== ParserConstants.DefaultChapter ? chRange.normalized : base,
      filename: path.basename(name),
      fullFilePath: normalizePath(name),
      format: this.parseFormat(name),
      isSpecial,
      specialIndex: specialMatch ? Number(specialMatch.groups?.idx ?? 0) : 0,
      edition,
      hasEndMarker: this.hasEndMarker(base),
      comicInfo: null,
    };
  }

  /**
   * Parse full file path within a library root, handling all 6 library types:
   * Manga, Comic, ComicVine, Image, Book, LightNovel.
   * For Image libraries, matches Kavita wiki v0.9.2 contract:
   *   - series from top folder (non-vol/ch/season/special marker)
   *   - vol/ch from intermediate folders (image filename only determines page order!)
   *   - cover.jpg inside Image library is NOT skipped (it's a readable page!)
   */
  static parseFile(
    filePath: string,
    libraryRoot: string,
    libraryType: LibraryType,
    enableMetadata = true,
    comicInfo?: ComicInfo | null,
  ): ParsedInfo | null {
    const normFile = normalizePath(filePath);
    const normRoot = normalizePath(libraryRoot);
    const fileName = path.basename(normFile);
    const format = this.parseFormat(normFile);
    if (format === MangaFormat.Unknown) return null;

    // Relative folder segments between libraryRoot and filePath
    const rel = path.relative(normRoot, path.dirname(normFile)).replace(/\\/g, '/');
    const folders = rel && rel !== '.' ? rel.split('/').filter(Boolean) : [];

    // Image Library contract (exact parity with Kavita ImageParser.cs!)
    if (libraryType === LibraryType.Image || format === MangaFormat.Image) {
      let series = '';
      let volumes: string = ParserConstants.LooseLeafVolume;
      let chapters: string = ParserConstants.DefaultChapter;
      let isSpecial = false;

      for (const f of folders) {
        if (this.isSeasonFolder(f)) continue;
        if (this.isSpecialTitle(f, LibraryType.Image) || f.toLowerCase() === 'specials') {
          isSpecial = true;
          volumes = ParserConstants.SpecialVolume;
          continue;
        }
        const fv = this.parseVolume(f);
        const fc = this.parseChapter(f, LibraryType.Image);
        if (!series && (fv === ParserConstants.LooseLeafVolume && fc === ParserConstants.DefaultChapter)) {
          series = this.cleanTitle(f);
          continue;
        }
        if (fv !== ParserConstants.LooseLeafVolume) volumes = fv;
        if (fc !== ParserConstants.DefaultChapter) chapters = fc;
        if (!series) {
          const ps = this.parseSeries(f, LibraryType.Image);
          if (ps) series = ps;
        }
      }

      if (!series && folders.length > 0) {
        series = this.cleanTitle(folders[0]);
      }
      if (!series) {
        series = this.cleanTitle(path.basename(normRoot));
      }

      // Per Image library contract: image directly under series root without chapter/volume marker -> special
      if (volumes === ParserConstants.LooseLeafVolume && chapters === ParserConstants.DefaultChapter) {
        isSpecial = true;
        volumes = ParserConstants.SpecialVolume;
      }

      const chRange = this.parseRange(chapters);
      const volRange = this.parseRange(volumes);
      return {
        series: series || 'Unknown',
        localizedSeries: '',
        seriesSort: series || 'Unknown',
        volumes: volRange.normalized,
        chapters: chRange.normalized,
        minNumber: chRange.min,
        maxNumber: chRange.max,
        volumeMinNumber: volRange.min,
        volumeMaxNumber: volRange.max,
        title: path.basename(fileName, path.extname(fileName)),
        filename: fileName,
        fullFilePath: normFile,
        format: MangaFormat.Image,
        isSpecial,
        specialIndex: 0,
        edition: '',
        hasEndMarker: this.hasEndMarker(fileName),
        comicInfo: null,
      };
    }

    // Archive / EPUB / PDF: skip standalone cover.jpg/folder.png files (non-Image library)
    const info = this.parseFileName(normFile, libraryType);

    // Fallback to parent folders when series name missing or clearly just a chapter/volume filename
    const baseNoExt = path.basename(fileName, path.extname(fileName));
    const looksGeneric =
      !info.series ||
      /^(?:ch(?:apter)?|vol(?:ume)?|ep(?:isode)?|issue|c|v|sp)\.?\s*#?\d/i.test(baseNoExt);
    if (folders.length > 0 && (looksGeneric || info.isSpecial)) {
      const candidateFolders = folders.filter((f) => f.toLowerCase() !== 'specials' && !this.isSeasonFolder(f));
      if (candidateFolders.length > 0) {
        info.series = this.cleanTitle(candidateFolders[candidateFolders.length - 1], libraryType === LibraryType.Comic || libraryType === LibraryType.ComicVine);
      }
      // Inherit volume from folder if file didn't specify one
      if (info.volumes === ParserConstants.LooseLeafVolume) {
        for (const f of [...folders].reverse()) {
          const fv = this.parseVolume(f);
          if (fv !== ParserConstants.LooseLeafVolume) {
            const vr = this.parseRange(fv);
            info.volumes = vr.normalized;
            info.volumeMinNumber = vr.min;
            info.volumeMaxNumber = vr.max;
            break;
          }
        }
      }
    } else if (folders.length > 0 && info.volumes === ParserConstants.LooseLeafVolume) {
      for (const f of [...folders].reverse()) {
        const fv = this.parseVolume(f);
        if (fv !== ParserConstants.LooseLeafVolume) {
          const vr = this.parseRange(fv);
          info.volumes = vr.normalized;
          info.volumeMinNumber = vr.min;
          info.volumeMaxNumber = vr.max;
          break;
        }
      }
    }

    // Apply ComicInfo.xml overrides when metadata enabled (archive metadata wins over filename!)
    if (enableMetadata && comicInfo) {
      if (comicInfo.series) info.series = comicInfo.series.trim();
      if (comicInfo.localizedSeries) info.localizedSeries = comicInfo.localizedSeries.trim();
      if (comicInfo.seriesSort) info.seriesSort = comicInfo.seriesSort.trim();
      else if (info.series) info.seriesSort = info.series;
      if (comicInfo.volume) {
        const vr = this.parseRange(comicInfo.volume);
        info.volumes = vr.normalized;
        info.volumeMinNumber = vr.min;
        info.volumeMaxNumber = vr.max;
        if (info.isSpecial && vr.min !== ParserConstants.SpecialVolumeNumber) {
          info.isSpecial = false;
        }
      }
      if (comicInfo.number) {
        const cr = this.parseRange(comicInfo.number);
        // Chapter identity is textual. Sort order can still use the numeric value.
        info.chapters = this.exactChapterNumber(comicInfo.number) ?? cr.normalized;
        info.minNumber = cr.min;
        info.maxNumber = cr.max;
        if (info.isSpecial) {
          info.isSpecial = false;
        }
      }
      if (comicInfo.title) {
        info.title = comicInfo.title.trim();
      }
      info.comicInfo = comicInfo;
    }

    // If still neither volume nor chapter, treat as standalone/special in LooseLeaf or Special
    if (info.isSpecial) {
      info.volumes = ParserConstants.SpecialVolume;
      info.volumeMinNumber = ParserConstants.SpecialVolumeNumber;
      info.volumeMaxNumber = ParserConstants.SpecialVolumeNumber;
    }

    if (!info.seriesSort) info.seriesSort = info.series;
    return info;
  }
}
