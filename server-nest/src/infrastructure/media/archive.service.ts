import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import { Injectable, Logger } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { PDFDocument } from 'pdf-lib';
import * as tar from 'tar';
import * as yauzl from 'yauzl';
import {
  SUPPORTED_ARCHIVE_EXTENSIONS,
  SUPPORTED_EPUB_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  SUPPORTED_PDF_EXTENSIONS,
} from '../../common/constants';
import { AgeRating, MangaFormat } from '../../common/enums';
import { isSafeArchiveEntryName, naturalCompare } from '../../common/path-safety';

const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_SINGLE_ENTRY_BYTES = 128 * 1024 * 1024; // 128 MB
const MAX_METADATA_XML_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_READER_ARCHIVE_INDEXES = 32;
const openFile = promisify(fs.open);
const statFile = promisify(fs.fstat);
const closeFile = promisify(fs.close);

function fileVersion(stat: fs.Stats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

export interface ComicInfo {
  title?: string;
  series?: string;
  localizedSeries?: string;
  seriesSort?: string;
  number?: string;
  volume?: string;
  count?: number;
  summary?: string;
  notes?: string;
  year?: number;
  month?: number;
  day?: number;
  writer?: string;
  penciller?: string;
  inker?: string;
  colorist?: string;
  letterer?: string;
  coverArtist?: string;
  editor?: string;
  translator?: string;
  publisher?: string;
  imprint?: string;
  genre?: string;
  tags?: string;
  web?: string;
  pageCount?: number;
  languageISO?: string;
  ageRating?: string;
  manga?: string;
  characters?: string;
  teams?: string;
  locations?: string;
  seriesGroup?: string;
  storyArc?: string;
  storyArcNumber?: string;
  alternateSeries?: string;
  alternateNumber?: string;
  alternateCount?: number;
  gtin?: string;
  pages?: Array<{ index: number; type?: string; imageWidth?: number; imageHeight?: number }>;
}

export interface EpubMetadata {
  title?: string;
  series?: string;
  volumeIndex?: string;
  summary?: string;
  language?: string;
  isbn?: string;
  publisher?: string;
  authors: string[];
  genres: string[];
  releaseDate?: string;
  coverPath?: string;
  spineItems: Array<{ id: string; href: string; mediaType: string }>;
  toc: Array<{ title: string; href: string; children: Array<{ title: string; href: string }> }>;
  pageCount: number;
  wordCount: number;
}

export interface ArchiveEntry {
  name: string;
  uncompressedSize: number;
}

export interface ArchiveInspectionResult {
  pageCount: number;
  comicInfo: ComicInfo | null;
  epubMeta?: EpubMetadata;
  pdfMeta?: {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string;
    pageCount: number;
    creationDate?: string;
  };
  coverBuffer?: Buffer | null;
  coverEntryName?: string | null;
}

/**
 * Safe XML parser configuration preventing XXE and billion-laughs entity expansion.
 */
export function createSafeXmlParser(ignoreAttributes = true): XMLParser {
  return new XMLParser({
    ignoreAttributes,
    attributeNamePrefix: '@_',
    processEntities: false,
    parseTagValue: false,
    trimValues: true,
    maxNestedTags: 100,
    ignoreDeclaration: true,
    ignorePiTags: true,
  });
}

function isIgnoredArchiveEntry(name: string): boolean {
  const norm = name.replace(/\\/g, '/');
  if (norm.endsWith('/')) return true;
  if (norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return true;
  const base = path.posix.basename(norm);
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return true;
  return false;
}

function isImageEntry(name: string): boolean {
  const ext = path.extname(name).toLowerCase();
  return SUPPORTED_IMAGE_EXTENSIONS.has(ext);
}

@Injectable()
export class ArchiveService {
  private readonly logger = new Logger(ArchiveService.name);
  private readonly readerZipIndexes = new Map<string, Promise<yauzl.Entry[]>>();
  private readonly readerPageNames = new Map<string, Promise<string[]>>();

  detectFormat(filePath: string): MangaFormat {
    const ext = path.extname(filePath).toLowerCase();
    if (SUPPORTED_IMAGE_EXTENSIONS.has(ext)) return MangaFormat.Image;
    if (SUPPORTED_EPUB_EXTENSIONS.has(ext)) return MangaFormat.Epub;
    if (SUPPORTED_PDF_EXTENSIONS.has(ext)) return MangaFormat.Pdf;
    if (SUPPORTED_ARCHIVE_EXTENSIONS.has(ext)) return MangaFormat.Archive;
    return MangaFormat.Unknown;
  }

  private getArchiveKind(filePath: string): 'zip' | 'rar' | 'tar' | '7z' | 'unknown' {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.cbz' || ext === '.zip' || ext === '.epub') return 'zip';
    if (ext === '.cbr' || ext === '.rar') return 'rar';
    if (ext === '.cbt' || ext === '.tar') return 'tar';
    if (ext === '.cb7' || ext === '.7z') return '7z';
    return 'unknown';
  }

  async listEntries(filePath: string): Promise<ArchiveEntry[]> {
    const kind = this.getArchiveKind(filePath);
    if (kind === 'zip') return this.listZipEntries(filePath);
    if (kind === 'rar') return this.listRarEntries(filePath);
    if (kind === 'tar') return this.listTarEntries(filePath);
    if (kind === '7z') {
      throw new Error('CB7/7z requires an external 7z binary; install 7z and enable adapter');
    }
    throw new Error(`Unsupported archive format: ${path.extname(filePath)}`);
  }

  async listImagePages(filePath: string): Promise<string[]> {
    const entries = await this.listEntries(filePath);
    return entries
      .map((e) => e.name)
      .filter((n) => !isIgnoredArchiveEntry(n) && isSafeArchiveEntryName(n) && isImageEntry(n))
      .sort(naturalCompare);
  }

  async readEntryBuffer(filePath: string, entryName: string, maxBytes = MAX_SINGLE_ENTRY_BYTES): Promise<Buffer> {
    if (!isSafeArchiveEntryName(entryName)) {
      throw new Error('Unsafe archive entry path rejected');
    }
    const kind = this.getArchiveKind(filePath);
    if (kind === 'zip') return this.readZipEntry(filePath, entryName, maxBytes);
    if (kind === 'rar') return this.readRarEntry(filePath, entryName, maxBytes);
    if (kind === 'tar') return this.readTarEntry(filePath, entryName, maxBytes);
    throw new Error(`Unsupported archive format for entry extraction: ${path.extname(filePath)}`);
  }

  async getNumberOfPages(filePath: string): Promise<number> {
    const fmt = this.detectFormat(filePath);
    try {
      if (fmt === MangaFormat.Image) return 1;
      if (fmt === MangaFormat.Archive) {
        const pages = await this.listImagePages(filePath);
        return pages.length;
      }
      if (fmt === MangaFormat.Pdf) {
        const buf = await fsp.readFile(filePath);
        const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
        return doc.getPageCount();
      }
      if (fmt === MangaFormat.Epub) {
        const meta = await this.parseEpubMetadata(filePath);
        return Math.max(1, meta.pageCount);
      }
    } catch (err) {
      this.logger.warn(`Failed to count pages for ${path.basename(filePath)}: ${(err as Error).message}`);
    }
    return 0;
  }

  async getComicInfo(filePath: string): Promise<ComicInfo | null> {
    const fmt = this.detectFormat(filePath);
    if (fmt !== MangaFormat.Archive) return null;
    try {
      const entries = await this.listEntries(filePath);
      const xmlEntry = entries.find((e) => {
        const norm = e.name.replace(/\\/g, '/');
        return isSafeArchiveEntryName(norm) && path.posix.basename(norm).toLowerCase() === 'comicinfo.xml' && !norm.includes('/');
      });
      if (!xmlEntry) return null;
      if (xmlEntry.uncompressedSize > MAX_METADATA_XML_BYTES) {
        this.logger.warn(`ComicInfo.xml exceeds safe size limit in ${path.basename(filePath)}`);
        return null;
      }
      const buf = await this.readEntryBuffer(filePath, xmlEntry.name, MAX_METADATA_XML_BYTES);
      return this.parseComicInfoXml(buf.toString('utf8'));
    } catch (err) {
      this.logger.warn(`Could not read ComicInfo.xml from ${path.basename(filePath)}: ${(err as Error).message}`);
      return null;
    }
  }

  parseComicInfoXml(xml: string): ComicInfo | null {
    if (!xml || xml.length > MAX_METADATA_XML_BYTES) return null;
    try {
      const parser = createSafeXmlParser(false);
      const parsed = parser.parse(xml);
      const root = parsed?.ComicInfo;
      if (!root || typeof root !== 'object') return null;

      const str = (v: unknown): string | undefined => {
        if (v == null) return undefined;
        const s = String(v).trim();
        return s.length > 0 ? s : undefined;
      };
      const num = (v: unknown): number | undefined => {
        const s = str(v);
        if (!s) return undefined;
        const n = Number(s);
        return Number.isFinite(n) ? n : undefined;
      };

      const pagesRaw = root?.Pages?.Page;
      const pageArr = Array.isArray(pagesRaw) ? pagesRaw : pagesRaw ? [pagesRaw] : [];
      const pages = pageArr.map((p: any, idx: number) => ({
        index: num(p?.['@_Image']) ?? idx,
        type: str(p?.['@_Type']),
        imageWidth: num(p?.['@_ImageWidth']),
        imageHeight: num(p?.['@_ImageHeight']),
      }));

      return {
        title: str(root.Title),
        series: str(root.Series),
        localizedSeries: str(root.LocalizedSeries),
        seriesSort: str(root.SeriesSort),
        number: str(root.Number),
        volume: str(root.Volume),
        count: num(root.Count),
        summary: str(root.Summary),
        notes: str(root.Notes),
        year: num(root.Year),
        month: num(root.Month),
        day: num(root.Day),
        writer: str(root.Writer),
        penciller: str(root.Penciller),
        inker: str(root.Inker),
        colorist: str(root.Colorist),
        letterer: str(root.Letterer),
        coverArtist: str(root.CoverArtist),
        editor: str(root.Editor),
        translator: str(root.Translator),
        publisher: str(root.Publisher),
        imprint: str(root.Imprint),
        genre: str(root.Genre),
        tags: str(root.Tags),
        web: str(root.Web),
        pageCount: num(root.PageCount),
        languageISO: str(root.LanguageISO),
        ageRating: str(root.AgeRating),
        manga: str(root.Manga),
        characters: str(root.Characters),
        teams: str(root.Teams),
        locations: str(root.Locations),
        seriesGroup: str(root.SeriesGroup),
        storyArc: str(root.StoryArc),
        storyArcNumber: str(root.StoryArcNumber),
        alternateSeries: str(root.AlternateSeries),
        alternateNumber: str(root.AlternateNumber),
        alternateCount: num(root.AlternateCount),
        gtin: str(root.GTIN),
        pages: pages.length > 0 ? pages : undefined,
      };
    } catch {
      return null;
    }
  }

  static parseAgeRating(raw?: string): AgeRating {
    if (!raw) return AgeRating.Unknown;
    const key = raw.trim().toLowerCase().replace(/\s+/g, '');
    const map: Record<string, AgeRating> = {
      unknown: AgeRating.Unknown,
      ratingpending: AgeRating.RatingPending,
      earlychildhood: AgeRating.EarlyChildhood,
      everyone: AgeRating.Everyone,
      g: AgeRating.G,
      'everyone10+': AgeRating.Everyone10Plus,
      pg: AgeRating.PG,
      kidstoadults: AgeRating.KidsToAdults,
      teen: AgeRating.Teen,
      'ma15+': AgeRating.Mature15Plus,
      'mature17+': AgeRating.Mature17Plus,
      m: AgeRating.Mature,
      'r18+': AgeRating.R18Plus,
      'adultsonly18+': AgeRating.AdultsOnly,
      'x18+': AgeRating.X18Plus,
    };
    return map[key] ?? AgeRating.Unknown;
  }

  async extractCoverBuffer(filePath: string): Promise<Buffer | null> {
    const fmt = this.detectFormat(filePath);
    if (fmt === MangaFormat.Image) {
      return fsp.readFile(filePath);
    }
    if (fmt === MangaFormat.Archive) {
      const pages = await this.listImagePages(filePath);
      if (pages.length === 0) return null;
      // Prefer ComicInfo FrontCover if present
      const info = await this.getComicInfo(filePath);
      const frontPage = info?.pages?.find((p) => p.type?.toLowerCase() === 'frontcover');
      const pageName =
        frontPage && frontPage.index >= 0 && frontPage.index < pages.length
          ? pages[frontPage.index]
          : pages[0];
      return this.readEntryBuffer(filePath, pageName);
    }
    if (fmt === MangaFormat.Epub) {
      const meta = await this.parseEpubMetadata(filePath);
      if (meta.coverPath) {
        return this.readEntryBuffer(filePath, meta.coverPath);
      }
      const images = await this.listImagePages(filePath);
      if (images.length > 0) return this.readEntryBuffer(filePath, images[0]);
      return null;
    }
    return null;
  }

  async getPageBuffer(filePath: string, pageIndex: number): Promise<{ buffer: Buffer; entryName: string } | null> {
    const fmt = this.detectFormat(filePath);
    if (fmt === MangaFormat.Image) {
      const buffer = await fsp.readFile(filePath);
      return { buffer, entryName: path.basename(filePath) };
    }
    if (fmt === MangaFormat.Archive) {
      if (this.getArchiveKind(filePath) === 'zip') {
        return this.withReaderZip(filePath, async (zip, pages) => {
          const entry = pages[pageIndex];
          if (!entry) return null;
          const buffer = await this.readZipEntryFromHandle(zip, entry, MAX_SINGLE_ENTRY_BYTES);
          return { buffer, entryName: entry.fileName };
        });
      }
      const pages = await this.getReaderPageNames(filePath);
      if (pageIndex < 0 || pageIndex >= pages.length) return null;
      const entryName = pages[pageIndex];
      const buffer = await this.readEntryBuffer(filePath, entryName);
      return { buffer, entryName };
    }
    return null;
  }

  async getReaderFileVersion(filePath: string): Promise<string> {
    return fileVersion(await fsp.stat(filePath));
  }

  /** Inspect bounded page samples without reopening and enumerating a CBZ for each page. */
  async inspectReaderArchivePages(
    filePath: string,
    limit: number,
    inspect: (entryName: string, buffer: Buffer | null) => Promise<void>,
  ): Promise<number> {
    if (this.getArchiveKind(filePath) === 'zip') {
      return this.withReaderZip(filePath, async (zip, pages) => {
        for (const entry of pages.slice(0, limit)) {
          const buffer = await this.readZipEntryFromHandle(zip, entry, MAX_SINGLE_ENTRY_BYTES).catch(() => null);
          await inspect(entry.fileName, buffer);
        }
        return pages.length;
      });
    }
    const pages = await this.getReaderPageNames(filePath);
    for (const entryName of pages.slice(0, limit)) {
      const buffer = await this.readEntryBuffer(filePath, entryName).catch(() => null);
      await inspect(entryName, buffer);
    }
    return pages.length;
  }

  private async getReaderPageNames(filePath: string): Promise<string[]> {
    const version = await this.getReaderFileVersion(filePath);
    return this.rememberReaderIndex(this.readerPageNames, filePath + '\0' + version, () => this.listImagePages(filePath));
  }

  private rememberReaderIndex<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    if (cache.size >= MAX_READER_ARCHIVE_INDEXES) cache.delete(cache.keys().next().value!);
    const pending = load().catch(err => {
      if (cache.get(key) === pending) cache.delete(key);
      throw err;
    });
    cache.set(key, pending);
    return pending;
  }

  private async withReaderZip<T>(
    filePath: string,
    use: (zip: yauzl.ZipFile, pages: yauzl.Entry[]) => Promise<T>,
  ): Promise<T> {
    const fd = await openFile(filePath, 'r');
    let zip: yauzl.ZipFile | undefined;
    try {
      // Match the index to the opened file, including when the scanner replaces a path.
      const version = fileVersion(await statFile(fd));
      zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
        yauzl.fromFd(fd, { lazyEntries: true, autoClose: false }, (err, handle) => {
          if (err || !handle) reject(err ?? new Error('Unable to open ZIP'));
          else resolve(handle);
        });
      });
      const archive = zip;
      const pages = await this.rememberReaderIndex(this.readerZipIndexes, filePath + '\0' + version, async () => {
        const entries = await this.readZipDirectory(archive);
        return entries.filter(entry => !isIgnoredArchiveEntry(entry.fileName)
          && isSafeArchiveEntryName(entry.fileName)
          && isImageEntry(entry.fileName))
          .sort((a, b) => naturalCompare(a.fileName, b.fileName));
      });
      return await use(zip, pages);
    } finally {
      if (zip) zip.close();
      else await closeFile(fd);
    }
  }

  async parsePdfMetadata(filePath: string): Promise<{
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string;
    pageCount: number;
    creationDate?: string;
  }> {
    const buf = await fsp.readFile(filePath);
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    return {
      title: doc.getTitle() || undefined,
      author: doc.getAuthor() || undefined,
      subject: doc.getSubject() || undefined,
      keywords: doc.getKeywords() || undefined,
      pageCount: doc.getPageCount(),
      creationDate: doc.getCreationDate()?.toISOString(),
    };
  }

  async inspectArchive(
    filePath: string,
    options: { readComicInfo?: boolean; readCover?: boolean } = {},
  ): Promise<ArchiveInspectionResult> {
    const readComicInfo = options.readComicInfo !== false;
    const readCover = Boolean(options.readCover);
    const fmt = this.detectFormat(filePath);

    if (fmt === MangaFormat.Image) {
      return {
        pageCount: 1,
        comicInfo: null,
        coverBuffer: readCover ? await fsp.readFile(filePath) : undefined,
        coverEntryName: readCover ? path.basename(filePath) : undefined,
      };
    }

    if (fmt === MangaFormat.Pdf) {
      const pdfMeta = await this.parsePdfMetadata(filePath);
      return { pageCount: pdfMeta.pageCount, comicInfo: null, pdfMeta, coverBuffer: null };
    }

    if (fmt === MangaFormat.Epub) {
      const { meta, coverBuffer, coverEntryName } = await this.parseEpubWithSingleHandle(filePath, readCover);
      return {
        pageCount: Math.max(1, meta.pageCount),
        comicInfo: null,
        epubMeta: meta,
        coverBuffer: readCover ? coverBuffer : undefined,
        coverEntryName: readCover ? coverEntryName : undefined,
      };
    }

    if (fmt === MangaFormat.Archive) {
      const kind = this.getArchiveKind(filePath);
      if (kind === 'zip') {
        return this.inspectZipArchive(filePath, readComicInfo, readCover);
      }
      if (kind === 'rar') {
        return this.inspectRarArchive(filePath, readComicInfo, readCover);
      }
      if (kind === 'tar') {
        return this.inspectTarArchive(filePath, readComicInfo, readCover);
      }
      if (kind === '7z') {
        throw new Error('CB7/7z requires an external 7z binary; install 7z and enable adapter');
      }
    }

    throw new Error(`Unsupported archive format: ${path.extname(filePath)}`);
  }

  async parseEpubMetadata(filePath: string): Promise<EpubMetadata> {
    const { meta } = await this.parseEpubWithSingleHandle(filePath, false);
    return meta;
  }

  private async parseEpubWithSingleHandle(
    filePath: string,
    readCover: boolean,
  ): Promise<{ meta: EpubMetadata; coverBuffer: Buffer | null; coverEntryName: string | null }> {
    const result: EpubMetadata = {
      authors: [],
      genres: [],
      spineItems: [],
      toc: [],
      pageCount: 0,
      wordCount: 0,
    };
    const xmlParser = createSafeXmlParser(false);

    return this.withZipEntries(filePath, async (zip, entryMap) => {
      const lookupEntry = (name: string): yauzl.Entry | undefined =>
        entryMap.get(name.replace(/\\/g, '/').toLowerCase());
      const readTextOrBuf = async (name: string, maxBytes: number): Promise<Buffer> => {
        if (!isSafeArchiveEntryName(name)) throw new Error('Unsafe archive entry path rejected');
        const entry = lookupEntry(name);
        if (!entry) throw new Error(`Entry not found: ${name}`);
        return this.readZipEntryFromHandle(zip, entry, maxBytes);
      };

      const containerBuf = await readTextOrBuf('META-INF/container.xml', MAX_METADATA_XML_BYTES);
      const container = xmlParser.parse(containerBuf.toString('utf8'));
      const rootfile = container?.container?.rootfiles?.rootfile;
      const opfPathRaw: string | undefined = Array.isArray(rootfile)
        ? rootfile[0]?.['@_full-path']
        : rootfile?.['@_full-path'];
      if (!opfPathRaw || !isSafeArchiveEntryName(opfPathRaw)) {
        return { meta: result, coverBuffer: null, coverEntryName: null };
      }

      const opfPath = opfPathRaw.replace(/\\/g, '/');
      const opfDir = path.posix.dirname(opfPath);
      const resolveRel = (href: string): string => {
        const cleaned = decodeURIComponent(href.split('#')[0]);
        const joined = opfDir === '.' ? cleaned : path.posix.normalize(`${opfDir}/${cleaned}`);
        if (!isSafeArchiveEntryName(joined)) throw new Error('Unsafe EPUB href');
        return joined;
      };

      const opfBuf = await readTextOrBuf(opfPath, MAX_METADATA_XML_BYTES);
      const opf = xmlParser.parse(opfBuf.toString('utf8'))?.package;
      if (!opf) return { meta: result, coverBuffer: null, coverEntryName: null };

      const meta = opf.metadata ?? {};
      const extractText = (v: unknown): string | undefined => {
        if (v == null) return undefined;
        if (typeof v === 'string') return v.trim() || undefined;
        if (typeof v === 'object' && '#text' in (v as any)) return String((v as any)['#text']).trim() || undefined;
        return undefined;
      };
      const asArray = <T>(v: T | T[] | undefined): T[] => (Array.isArray(v) ? v : v != null ? [v] : []);

      result.title = extractText(asArray(meta['dc:title'])[0]);
      result.summary = extractText(asArray(meta['dc:description'])[0]);
      result.language = extractText(asArray(meta['dc:language'])[0]);
      result.publisher = extractText(asArray(meta['dc:publisher'])[0]);
      result.releaseDate = extractText(asArray(meta['dc:date'])[0]);

      for (const c of asArray(meta['dc:creator'])) {
        const name = extractText(c);
        if (name) result.authors.push(name);
      }
      for (const s of asArray(meta['dc:subject'])) {
        const subj = extractText(s);
        if (subj) result.genres.push(subj);
      }
      for (const idNode of asArray(meta['dc:identifier'])) {
        const val = extractText(idNode);
        if (val && /isbn/i.test(val)) {
          result.isbn = val.replace(/^urn:isbn:/i, '').trim();
          break;
        }
      }

      // Calibre series meta
      const metas = asArray(meta.meta);
      for (const m of metas) {
        if (m?.['@_name'] === 'calibre:series' && m?.['@_content']) {
          result.series = String(m['@_content']);
        }
        if (m?.['@_name'] === 'calibre:series_index' && m?.['@_content']) {
          result.volumeIndex = String(m['@_content']);
        }
        if (m?.['@_property'] === 'belongs-to-collection') {
          result.series = result.series ?? extractText(m);
        }
      }

      // Manifest
      const manifestMap = new Map<string, { href: string; mediaType: string; properties: string }>();
      let coverId: string | undefined;
      for (const m of metas) {
        if (m?.['@_name'] === 'cover' && m?.['@_content']) {
          coverId = String(m['@_content']);
        }
      }
      for (const item of asArray(opf.manifest?.item)) {
        const id = String(item?.['@_id'] ?? '');
        const href = String(item?.['@_href'] ?? '');
        const mediaType = String(item?.['@_media-type'] ?? '');
        const properties = String(item?.['@_properties'] ?? '');
        if (id && href) {
          manifestMap.set(id, { href, mediaType, properties });
          if (!coverId && properties.split(/\s+/).includes('cover-image')) {
            coverId = id;
          }
        }
      }
      if (coverId && manifestMap.has(coverId)) {
        try {
          result.coverPath = resolveRel(manifestMap.get(coverId)!.href);
        } catch {
          // ignore invalid cover href
        }
      }

      // Spine
      const spineItemRefs = asArray(opf.spine?.itemref);
      for (const ref of spineItemRefs) {
        const idref = String(ref?.['@_idref'] ?? '');
        const entry = manifestMap.get(idref);
        if (entry) {
          try {
            result.spineItems.push({
              id: idref,
              href: resolveRel(entry.href),
              mediaType: entry.mediaType,
            });
          } catch {
            // skip unsafe href
          }
        }
      }
      result.pageCount = result.spineItems.length;

      // Estimate word count safely using the single open ZIP handle (bounded sample)
      let words = 0;
      for (const sp of result.spineItems.slice(0, 200)) {
        try {
          const htmlBuf = await readTextOrBuf(sp.href, 2 * 1024 * 1024);
          const text = htmlBuf.toString('utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          if (text) words += text.split(' ').length;
        } catch {
          // skip unreadable spine item
        }
      }
      result.wordCount = words;

      // Parse NCX TOC if available
      const ncxId = opf.spine?.['@_toc'];
      const ncxItem = ncxId ? manifestMap.get(String(ncxId)) : undefined;
      if (ncxItem) {
        try {
          const ncxPath = resolveRel(ncxItem.href);
          const ncxBuf = await readTextOrBuf(ncxPath, MAX_METADATA_XML_BYTES);
          const ncx = xmlParser.parse(ncxBuf.toString('utf8'))?.ncx;
          const points = asArray(ncx?.navMap?.navPoint);
          result.toc = points.map((pt: any) => ({
            title: extractText(pt?.navLabel?.text) ?? '',
            href: String(pt?.content?.['@_src'] ?? ''),
            children: asArray(pt?.navPoint).map((c: any) => ({
              title: extractText(c?.navLabel?.text) ?? '',
              href: String(c?.content?.['@_src'] ?? ''),
            })),
          }));
        } catch {
          // TOC optional
        }
      }

      let coverBuffer: Buffer | null = null;
      let coverEntryName: string | null = null;
      if (readCover) {
        const candidateNames: string[] = [];
        if (result.coverPath) candidateNames.push(result.coverPath);
        const fallbackImg = [...entryMap.values()]
          .map((e) => e.fileName)
          .filter((n) => !isIgnoredArchiveEntry(n) && isSafeArchiveEntryName(n) && isImageEntry(n))
          .sort(naturalCompare)[0];
        if (fallbackImg && fallbackImg !== result.coverPath) candidateNames.push(fallbackImg);

        for (const name of candidateNames) {
          try {
            const entry = lookupEntry(name);
            if (!entry) continue;
            coverBuffer = await this.readZipEntryFromHandle(zip, entry, MAX_SINGLE_ENTRY_BYTES);
            coverEntryName = entry.fileName;
            break;
          } catch {
            // try fallback image
          }
        }
      }

      return { meta: result, coverBuffer, coverEntryName };
    });
  }

  private async withZipEntries<T>(
    filePath: string,
    fn: (zip: yauzl.ZipFile, entryMap: Map<string, yauzl.Entry>) => Promise<T>,
  ): Promise<T> {
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, z) => {
        if (err || !z) return reject(err ?? new Error('Unable to open ZIP'));
        resolve(z);
      });
    });

    try {
      const entryMap = new Map<string, yauzl.Entry>();
      for (const entry of await this.readZipDirectory(zip)) {
        const key = entry.fileName.replace(/\\/g, '/').toLowerCase();
        if (!entryMap.has(key)) entryMap.set(key, entry);
      }
      return await fn(zip, entryMap);
    } finally {
      try {
        zip.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private readZipDirectory(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
    return new Promise((resolve, reject) => {
      const entries: yauzl.Entry[] = [];
      zip.once('error', reject);
      zip.once('end', () => resolve(entries));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entries.length >= MAX_ARCHIVE_ENTRIES) {
          reject(new Error('Archive exceeds maximum entry count'));
          return;
        }
        entries.push(entry);
        zip.readEntry();
      });
      zip.readEntry();
    });
  }

  private readZipEntryFromHandle(zip: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<Buffer> {
    if (entry.uncompressedSize > maxBytes) {
      return Promise.reject(new Error('Archive entry exceeds safe size limit'));
    }
    return new Promise((resolve, reject) => {
      zip.openReadStream(entry, (sErr, stream) => {
        if (sErr || !stream) {
          return reject(sErr ?? new Error('Failed to open archive stream'));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let done = false;
        const fail = (e: Error) => {
          if (!done) {
            done = true;
            reject(e);
          }
        };
        stream.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            const err = new Error('Archive entry exceeded expanded size limit');
            stream.destroy(err);
            fail(err);
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () => {
          if (!done) {
            done = true;
            resolve(Buffer.concat(chunks));
          }
        });
        stream.on('error', fail);
      });
    });
  }

  private pickCoverPageName(imagePages: string[], comicInfo: ComicInfo | null): string | null {
    if (imagePages.length === 0) return null;
    const frontPage = comicInfo?.pages?.find((p) => p.type?.toLowerCase() === 'frontcover');
    if (frontPage && frontPage.index >= 0 && frontPage.index < imagePages.length) {
      return imagePages[frontPage.index];
    }
    return imagePages[0];
  }

  private isRootComicInfoEntry(name: string): boolean {
    const norm = name.replace(/\\/g, '/');
    return isSafeArchiveEntryName(norm) && path.posix.basename(norm).toLowerCase() === 'comicinfo.xml' && !norm.includes('/');
  }

  private async inspectZipArchive(
    filePath: string,
    readComicInfo: boolean,
    readCover: boolean,
  ): Promise<ArchiveInspectionResult> {
    return this.withZipEntries(filePath, async (zip, entryMap) => {
      const entries = [...entryMap.values()];
      const imagePages = entries
        .map((e) => e.fileName)
        .filter((n) => !isIgnoredArchiveEntry(n) && isSafeArchiveEntryName(n) && isImageEntry(n))
        .sort(naturalCompare);

      let comicInfo: ComicInfo | null = null;
      if (readComicInfo) {
        const xmlEntry = entries.find((e) => this.isRootComicInfoEntry(e.fileName));
        if (xmlEntry && xmlEntry.uncompressedSize <= MAX_METADATA_XML_BYTES) {
          try {
            const buf = await this.readZipEntryFromHandle(zip, xmlEntry, MAX_METADATA_XML_BYTES);
            comicInfo = this.parseComicInfoXml(buf.toString('utf8'));
          } catch (err) {
            this.logger.warn(`Could not read ComicInfo.xml from ${path.basename(filePath)}: ${(err as Error).message}`);
          }
        }
      }

      let coverBuffer: Buffer | null | undefined;
      let coverEntryName: string | null | undefined;
      if (readCover) {
        coverEntryName = this.pickCoverPageName(imagePages, comicInfo);
        coverBuffer = null;
        if (coverEntryName) {
          const coverEntry = entryMap.get(coverEntryName.replace(/\\/g, '/').toLowerCase());
          if (coverEntry) {
            try {
              coverBuffer = await this.readZipEntryFromHandle(zip, coverEntry, MAX_SINGLE_ENTRY_BYTES);
            } catch (err) {
              this.logger.warn(`Cover extraction skipped for ${path.basename(filePath)}: ${(err as Error).message}`);
            }
          }
        }
      }

      return { pageCount: imagePages.length, comicInfo, coverBuffer, coverEntryName };
    });
  }

  private async inspectRarArchive(
    filePath: string,
    readComicInfo: boolean,
    readCover: boolean,
  ): Promise<ArchiveInspectionResult> {
    const { createExtractorFromData } = await import('node-unrar-js');
    const data = await fsp.readFile(filePath);
    const extractor = await createExtractorFromData({
      data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    });
    const list = extractor.getFileList();
    const fileNames: string[] = [];
    const sizes = new Map<string, number>();
    let count = 0;

    for (const h of list.fileHeaders) {
      if (count >= MAX_ARCHIVE_ENTRIES) {
        throw new Error('Archive exceeds maximum entry count');
      }
      count++;
      if (!h.flags.directory) {
        fileNames.push(h.name);
        sizes.set(h.name, h.unpSize);
      }
    }

    const imagePages = fileNames
      .filter((n) => !isIgnoredArchiveEntry(n) && isSafeArchiveEntryName(n) && isImageEntry(n))
      .sort(naturalCompare);

    const filesToExtract: string[] = [];
    const xmlName = readComicInfo ? fileNames.find((n) => this.isRootComicInfoEntry(n)) : undefined;
    if (xmlName && (sizes.get(xmlName) ?? 0) <= MAX_METADATA_XML_BYTES) {
      filesToExtract.push(xmlName);
    }

    // If ComicInfo is absent or cover can be read directly without FrontCover override, extract both in one pass
    let comicInfo: ComicInfo | null = null;
    let coverBuffer: Buffer | null | undefined;
    let coverEntryName: string | null | undefined;

    if (xmlName && filesToExtract.length > 0) {
      const extXml = extractor.extract({ files: [xmlName] });
      for (const f of extXml.files) {
        if (f.fileHeader.name === xmlName && f.extraction && f.extraction.byteLength <= MAX_METADATA_XML_BYTES) {
          comicInfo = this.parseComicInfoXml(Buffer.from(f.extraction).toString('utf8'));
        }
      }
    }

    if (readCover) {
      coverEntryName = this.pickCoverPageName(imagePages, comicInfo);
      coverBuffer = null;
      if (coverEntryName) {
        const extCover = extractor.extract({ files: [coverEntryName] });
        for (const f of extCover.files) {
          if (
            f.fileHeader.name.replace(/\\/g, '/').toLowerCase() === coverEntryName.replace(/\\/g, '/').toLowerCase() &&
            f.extraction &&
            f.extraction.byteLength <= MAX_SINGLE_ENTRY_BYTES
          ) {
            coverBuffer = Buffer.from(f.extraction);
            break;
          }
        }
      }
    }

    return { pageCount: imagePages.length, comicInfo, coverBuffer, coverEntryName };
  }

  private async inspectTarArchive(
    filePath: string,
    readComicInfo: boolean,
    readCover: boolean,
  ): Promise<ArchiveInspectionResult> {
    const fileNames: string[] = [];
    let xmlBuf: Buffer | null = null;
    let firstImageName: string | null = null;
    let firstImageBuf: Buffer | null = null;

    await tar.t({
      file: filePath,
      onReadEntry: (entry) => {
        if (fileNames.length >= MAX_ARCHIVE_ENTRIES) {
          throw new Error('Archive exceeds maximum entry count');
        }
        const entryName = entry.path;
        fileNames.push(entryName);

        const wantsXml = readComicInfo && this.isRootComicInfoEntry(entryName) && (entry.size ?? 0) <= MAX_METADATA_XML_BYTES;
        const isImg = !isIgnoredArchiveEntry(entryName) && isSafeArchiveEntryName(entryName) && isImageEntry(entryName);
        const wantsImg = readCover && isImg && (firstImageName === null || naturalCompare(entryName, firstImageName) < 0);

        if (!wantsXml && !wantsImg) {
          entry.resume();
          return;
        }
        const maxBytes = wantsXml ? MAX_METADATA_XML_BYTES : MAX_SINGLE_ENTRY_BYTES;
        const chunks: Buffer[] = [];
        let total = 0;
        entry.on('data', (c: Buffer) => {
          total += c.length;
          if (total > maxBytes) {
            entry.destroy(new Error('Archive entry exceeded expanded size limit'));
            return;
          }
          chunks.push(c);
        });
        entry.on('end', () => {
          if (wantsXml) xmlBuf = Buffer.concat(chunks);
          else if (wantsImg) {
            firstImageName = entryName;
            firstImageBuf = Buffer.concat(chunks);
          }
        });
      },
    });

    const imagePages = fileNames
      .filter((n) => !isIgnoredArchiveEntry(n) && isSafeArchiveEntryName(n) && isImageEntry(n))
      .sort(naturalCompare);
    const comicInfo = xmlBuf ? this.parseComicInfoXml((xmlBuf as Buffer).toString('utf8')) : null;

    let coverBuffer: Buffer | null | undefined;
    let coverEntryName: string | null | undefined;
    if (readCover) {
      coverEntryName = this.pickCoverPageName(imagePages, comicInfo);
      if (!coverEntryName) {
        coverBuffer = null;
      } else if (coverEntryName === firstImageName && firstImageBuf) {
        coverBuffer = firstImageBuf;
      } else {
        coverBuffer = await this.readTarEntry(filePath, coverEntryName, MAX_SINGLE_ENTRY_BYTES);
      }
    }

    return { pageCount: imagePages.length, comicInfo, coverBuffer, coverEntryName };
  }

  private listZipEntries(filePath: string): Promise<ArchiveEntry[]> {
    return new Promise((resolve, reject) => {
      yauzl.open(filePath, { lazyEntries: true, autoClose: true }, (err, zip) => {
        if (err || !zip) return reject(err ?? new Error('Unable to open ZIP'));
        const entries: ArchiveEntry[] = [];
        let settled = false;
        let ended = false;
        zip.readEntry();
        zip.on('entry', (entry: yauzl.Entry) => {
          if (entries.length >= MAX_ARCHIVE_ENTRIES) {
            settled = true;
            zip.close();
            return reject(new Error('Archive exceeds maximum entry count'));
          }
          entries.push({ name: entry.fileName, uncompressedSize: entry.uncompressedSize });
          zip.readEntry();
        });
        zip.on('end', () => {
          ended = true;
          zip.close();
        });
        zip.on('close', () => {
          if (!settled && ended) {
            settled = true;
            resolve(entries);
          }
        });
        zip.on('error', (e) => {
          if (!settled) {
            settled = true;
            zip.close();
            reject(e);
          }
        });
      });
    });
  }

  private readZipEntry(filePath: string, targetName: string, maxBytes: number): Promise<Buffer> {
    const normalizedTarget = targetName.replace(/\\/g, '/').toLowerCase();
    return new Promise((resolve, reject) => {
      yauzl.open(filePath, { lazyEntries: true, autoClose: true }, (err, zip) => {
        if (err || !zip) return reject(err ?? new Error('Unable to open ZIP'));
        let found = false;
        let settled = false;
        let resultBuf: Buffer | null = null;
        let pendingErr: Error | null = null;

        let closing = false;
        const finishClose = (buf: Buffer | null, e: Error | null) => {
          if (settled || closing) return;
          closing = true;
          resultBuf = buf;
          pendingErr = e;
          zip.close();
        };

        zip.on('close', () => {
          if (settled) return;
          settled = true;
          if (pendingErr) reject(pendingErr);
          else if (resultBuf !== null) resolve(resultBuf);
          else reject(new Error(`Entry not found: ${targetName}`));
        });

        zip.readEntry();
        zip.on('entry', (entry: yauzl.Entry) => {
          if (entry.fileName.replace(/\\/g, '/').toLowerCase() !== normalizedTarget) {
            zip.readEntry();
            return;
          }
          found = true;
          if (entry.uncompressedSize > maxBytes) {
            finishClose(null, new Error('Archive entry exceeds safe size limit'));
            return;
          }
          zip.openReadStream(entry, (sErr, stream) => {
            if (sErr || !stream) {
              finishClose(null, sErr ?? new Error('Failed to open archive stream'));
              return;
            }
            const chunks: Buffer[] = [];
            let total = 0;
            let oversized = false;
            stream.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > maxBytes) {
                oversized = true;
                stream.destroy(new Error('Archive entry exceeded expanded size limit'));
                finishClose(null, new Error('Archive entry exceeded expanded size limit'));
                return;
              }
              chunks.push(chunk);
            });
            stream.on('end', () => {
              if (!oversized) finishClose(Buffer.concat(chunks), null);
            });
            stream.on('error', (e) => finishClose(null, e));
          });
        });
        zip.on('end', () => {
          if (!found) finishClose(null, new Error(`Entry not found: ${targetName}`));
        });
        zip.on('error', (e) => finishClose(null, e));
      });
    });
  }

  private async listTarEntries(filePath: string): Promise<ArchiveEntry[]> {
    const entries: ArchiveEntry[] = [];
    await tar.t({
      file: filePath,
      onReadEntry: (entry) => {
        if (entries.length >= MAX_ARCHIVE_ENTRIES) {
          throw new Error('Archive exceeds maximum entry count');
        }
        entries.push({ name: entry.path, uncompressedSize: entry.size ?? 0 });
      },
    });
    return entries;
  }

  private async readTarEntry(filePath: string, targetName: string, maxBytes: number): Promise<Buffer> {
    const normalizedTarget = targetName.replace(/\\/g, '/').toLowerCase();
    let result: Buffer | null = null;
    await tar.t({
      file: filePath,
      onReadEntry: (entry) => {
        if (entry.path.replace(/\\/g, '/').toLowerCase() !== normalizedTarget) {
          entry.resume();
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        entry.on('data', (c: Buffer) => {
          total += c.length;
          if (total > maxBytes) {
            entry.destroy(new Error('Archive entry exceeded expanded size limit'));
            return;
          }
          chunks.push(c);
        });
        entry.on('end', () => {
          result = Buffer.concat(chunks);
        });
      },
    });
    if (!result) throw new Error(`Entry not found: ${targetName}`);
    return result;
  }

  private async listRarEntries(filePath: string): Promise<ArchiveEntry[]> {
    // Pure WASM unrar — works identically on Windows and Linux without external binary
    const { createExtractorFromData } = await import('node-unrar-js');
    const data = await fsp.readFile(filePath);
    const extractor = await createExtractorFromData({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
    const list = extractor.getFileList();
    const entries: ArchiveEntry[] = [];
    for (const h of list.fileHeaders) {
      if (entries.length >= MAX_ARCHIVE_ENTRIES) {
        throw new Error('Archive exceeds maximum entry count');
      }
      if (!h.flags.directory) {
        entries.push({ name: h.name, uncompressedSize: h.unpSize });
      }
    }
    return entries;
  }

  private async readRarEntry(filePath: string, targetName: string, maxBytes: number): Promise<Buffer> {
    const { createExtractorFromData } = await import('node-unrar-js');
    const data = await fsp.readFile(filePath);
    const extractor = await createExtractorFromData({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
    const extracted = extractor.extract({ files: [targetName] });
    for (const f of extracted.files) {
      if (f.fileHeader.name.replace(/\\/g, '/').toLowerCase() === targetName.replace(/\\/g, '/').toLowerCase() && f.extraction) {
        if (f.extraction.byteLength > maxBytes) {
          throw new Error('Archive entry exceeds safe size limit');
        }
        return Buffer.from(f.extraction);
      }
    }
    throw new Error(`Entry not found in RAR: ${targetName}`);
  }

  async openFileStream(filePath: string): Promise<fs.ReadStream> {
    await fsp.access(filePath, fs.constants.R_OK);
    return fs.createReadStream(filePath);
  }
}
