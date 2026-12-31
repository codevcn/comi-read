import {
  Column,
  Entity,
  Index,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  JoinColumn,
} from 'typeorm';
import {
  AgeRating,
  FileTypeGroup,
  FolderWatchMode,
  ImageKind,
  ImageOrigin,
  LibraryType,
  MangaFormat,
  MetadataProvider,
  ScanOutcome,
} from '../../../common/enums';
import type { SeriesMetadata, Genre, Tag, ChapterPeople, SeriesRelation, ExternalSeriesMetadata, ExternalRating, ExternalReview } from './metadata.entities';
import type { AppUser, AppUserCollection, ReadingListItem } from './user.entities';
import type { AppUserProgress } from './reading.entities';

export const jsonTransformer = <T>(fallback: T) => ({
  to: (value: T | null | undefined): string => JSON.stringify(value ?? fallback),
  from: (raw: string | null | undefined): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },
});

export interface LibraryScanInfo {
  lastOutcome: ScanOutcome;
  lastError?: string | null;
  lastFilesScanned?: number;
  lastDurationMs?: number;
  unreadableFolders?: string[];
}

export interface LibraryFolderWatchState {
  effectiveMethod: number;
  fallbackReason?: number | null;
  lastCheckedUtc?: string | null;
}

@Entity('ImageFile')
@Index('IX_ImageFile_FileName_Kind', ['fileName', 'kind'], { unique: true })
@Index('IX_ImageFile_Kind_Key', ['kind', 'key'])
export class ImageFile {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  fileName: string;

  @Column({ type: 'integer', default: ImageKind.Unknown })
  kind: ImageKind;

  @Column({ type: 'text', default: '' })
  key: string;

  @Column({ type: 'integer', default: ImageOrigin.Scan })
  origin: ImageOrigin;

  @Column({ type: 'text', default: '#000000' })
  primaryColor: string;

  @Column({ type: 'text', default: '#000000' })
  secondaryColor: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('Library')
export class Library {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'integer', nullable: true })
  ownerUserId: number | null;

  @ManyToOne('AppUser', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'ownerUserId' })
  ownerUser: AppUser | null;

  @Column({ type: 'boolean', default: false })
  isShared: boolean;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'integer', default: LibraryType.Manga })
  type: LibraryType;

  @Column({ type: 'integer', default: FolderWatchMode.Automatic })
  folderWatchMode: FolderWatchMode;

  @Column({
    type: 'text',
    default: '{}',
    transformer: jsonTransformer<LibraryFolderWatchState>({ effectiveMethod: 1 }),
  })
  folderWatchState: LibraryFolderWatchState;

  @Column({ type: 'boolean', default: true })
  includeInDashboard: boolean;

  @Column({ type: 'boolean', default: true })
  includeInRecommended: boolean;

  @Column({ type: 'boolean', default: true })
  includeInSearch: boolean;

  @Column({ type: 'boolean', default: true })
  manageCollections: boolean;

  @Column({ type: 'boolean', default: true })
  manageReadingLists: boolean;

  @Column({ type: 'boolean', default: true })
  allowScrobbling: boolean;

  @Column({ type: 'boolean', default: true })
  allowMetadataMatching: boolean;

  @Column({ type: 'boolean', default: true })
  enableMetadata: boolean;

  @Column({ type: 'boolean', default: false })
  removePrefixForSortName: boolean;

  @Column({ type: 'boolean', default: false })
  inheritWebLinksFromFirstChapter: boolean;

  @Column({ type: 'text', default: '' })
  defaultLanguage: string;

  @Column({ type: 'integer', default: MetadataProvider.None })
  metadataProvider: MetadataProvider;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastScanned: string;

  @Column({
    type: 'text',
    default: '{}',
    transformer: jsonTransformer<LibraryScanInfo>({ lastOutcome: ScanOutcome.Completed }),
  })
  scanInfo: LibraryScanInfo;

  @OneToMany(() => FolderPath, (fp) => fp.library, { cascade: true })
  folders: FolderPath[];

  @OneToMany(() => LibraryFileTypeGroup, (ft) => ft.library, { cascade: true })
  libraryFileTypes: LibraryFileTypeGroup[];

  @OneToMany(() => LibraryExcludePattern, (ep) => ep.library, { cascade: true })
  libraryExcludePatterns: LibraryExcludePattern[];

  @OneToMany(() => Series, (s) => s.library)
  series: Series[];

  @ManyToMany('AppUser', 'libraries')
  appUsers: AppUser[];
}

@Entity('FolderPath')
export class FolderPath {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  path: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastScanned: string;

  @Column({ type: 'integer' })
  libraryId: number;

  @ManyToOne(() => Library, (l) => l.folders, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library;
}

@Entity('LibraryFileTypeGroup')
export class LibraryFileTypeGroup {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  fileTypeGroup: FileTypeGroup;

  @Column({ type: 'integer' })
  libraryId: number;

  @ManyToOne(() => Library, (l) => l.libraryFileTypes, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library;
}

@Entity('LibraryExcludePattern')
export class LibraryExcludePattern {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  pattern: string;

  @Column({ type: 'integer' })
  libraryId: number;

  @ManyToOne(() => Library, (l) => l.libraryExcludePatterns, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library;
}

@Entity('Series')
@Index('IX_Series_LibraryId', ['libraryId'])
@Index('IX_Series_LibraryId_Format_NormalizedName', ['libraryId', 'format', 'normalizedName'])
@Index('IX_Series_LibraryId_Format_NormalizedLocalizedName', ['libraryId', 'format', 'normalizedLocalizedName'])
@Index('IX_Series_LibraryId_Format_NormalizedOriginalName', ['libraryId', 'format', 'normalizedOriginalName'])
export class Series {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  normalizedName: string;

  @Column({ type: 'text', default: '' })
  normalizedLocalizedName: string;

  @Column({ type: 'text' })
  sortName: string;

  @Column({ type: 'text', default: '' })
  localizedName: string;

  @Column({ type: 'text' })
  originalName: string;

  @Column({ type: 'text', default: '' })
  normalizedOriginalName: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'integer', default: 0 })
  pages: number;

  @Column({ type: 'text', nullable: true })
  folderPath: string | null;

  @Column({ type: 'text', nullable: true })
  lowestFolderPath: string | null;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastFolderScanned: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastFolderScannedUtc: string;

  @Column({ type: 'integer', default: MangaFormat.Unknown })
  format: MangaFormat;

  @Column({ type: 'boolean', default: false })
  sortNameLocked: boolean;

  @Column({ type: 'boolean', default: false })
  localizedNameLocked: boolean;

  @Column({ type: 'boolean', default: false })
  nameLocked: boolean;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastChapterAdded: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastChapterAddedUtc: string;

  @Column({ type: 'integer', default: 0 })
  wordCount: number;

  @Column({ type: 'integer', default: 0 })
  minHoursToRead: number;

  @Column({ type: 'integer', default: 0 })
  maxHoursToRead: number;

  @Column({ type: 'real', default: 0 })
  avgHoursToRead: number;

  @Column({ type: 'boolean', default: false })
  dontMatch: boolean;

  @Column({ type: 'boolean', default: false })
  isBlacklisted: boolean;

  @Column({ type: 'integer', nullable: true })
  metadataProviderOverride: MetadataProvider | null;

  @Column({ type: 'integer', default: 0 })
  aniListId: number;

  @Column({ type: 'integer', default: 0 })
  malId: number;

  @Column({ type: 'integer', default: 0 })
  hardcoverId: number;

  @Column({ type: 'boolean', default: false })
  isStandAlone: boolean;

  @Column({ type: 'integer', default: 0 })
  metronId: number;

  @Column({ type: 'text', default: '' })
  comicVineId: string;

  @Column({ type: 'integer', default: 0 })
  mangaBakaId: number;

  @Column({ type: 'text', default: '' })
  mangaBakaEditionId: string;

  @Column({ type: 'integer', default: 0 })
  cbrId: number;

  @Column({ type: 'integer' })
  libraryId: number;

  @ManyToOne(() => Library, (l) => l.series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library;

  @OneToMany(() => Volume, (v) => v.series)
  volumes: Volume[];

  @OneToOne('SeriesMetadata', 'series', { cascade: true })
  metadata: SeriesMetadata;

  @OneToOne('ExternalSeriesMetadata', 'series')
  externalSeriesMetadata: ExternalSeriesMetadata;

  @OneToMany('SeriesRelation', 'series')
  relations: SeriesRelation[];

  @OneToMany('SeriesRelation', 'targetSeries')
  relationOf: SeriesRelation[];

  @ManyToMany('AppUserCollection', 'items')
  collections: AppUserCollection[];

  @OneToMany('AppUserProgress', 'series')
  progress: AppUserProgress[];
}

@Entity('LibrarySeries')
@Index('IX_LibrarySeries_SeriesId', ['seriesId'])
@Index('IX_LibrarySeries_LibraryId_AddedUtc', ['libraryId', 'addedUtc'])
export class LibrarySeries {
  @PrimaryColumn({ type: 'integer' })
  libraryId: number;

  @ManyToOne(() => Library, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library;

  @PrimaryColumn({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer', nullable: true })
  addedByUserId: number | null;

  @ManyToOne('AppUser', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'addedByUserId' })
  addedByUser: AppUser | null;

  @Column({ type: 'text', default: () => 'CURRENT_TIMESTAMP' })
  addedUtc: string;
}

@Entity('Volume')
export class Volume {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text', default: '' })
  lookupName: string;

  @Column({ type: 'real', default: 0 })
  minNumber: number;

  @Column({ type: 'real', default: 0 })
  maxNumber: number;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'integer', default: 0 })
  pages: number;

  @Column({ type: 'integer', default: 0 })
  wordCount: number;

  @Column({ type: 'integer', default: 0 })
  minHoursToRead: number;

  @Column({ type: 'integer', default: 0 })
  maxHoursToRead: number;

  @Column({ type: 'real', default: 0 })
  avgHoursToRead: number;

  @Column({ type: 'integer', default: 0 })
  aniListId: number;

  @Column({ type: 'integer', default: 0 })
  malId: number;

  @Column({ type: 'integer', default: 0 })
  hardcoverId: number;

  @Column({ type: 'integer', default: 0 })
  metronId: number;

  @Column({ type: 'text', default: '' })
  comicVineId: string;

  @Column({ type: 'integer', default: 0 })
  mangaBakaId: number;

  @Column({ type: 'integer', default: 0 })
  cbrId: number;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  kPlusOverrides: number[];

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, (s) => s.volumes, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @OneToMany(() => Chapter, (c) => c.volume)
  chapters: Chapter[];
}

@Entity('Chapter')
@Index('IX_Chapter_TitleName', ['titleName'])
export class Chapter {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  range: string;

  @Column({ type: 'real', default: 0 })
  minNumber: number;

  @Column({ type: 'real', default: 0 })
  maxNumber: number;

  @Column({ type: 'real', default: 0 })
  sortOrder: number;

  @Column({ type: 'boolean', default: false })
  sortOrderLocked: boolean;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'text', nullable: true })
  coverFileWriteTimeUtc: string | null;

  @Column({ type: 'integer', default: 0 })
  pages: number;

  @Column({ type: 'boolean', default: false })
  isSpecial: boolean;

  @Column({ type: 'text', nullable: true })
  title: string | null;

  @Column({ type: 'integer', default: AgeRating.Unknown })
  ageRating: AgeRating;

  @Column({ type: 'text', default: '' })
  titleName: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  releaseDate: string;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  @Column({ type: 'text', nullable: true })
  language: string | null;

  @Column({ type: 'integer', default: 0 })
  totalCount: number;

  @Column({ type: 'integer', default: 0 })
  count: number;

  @Column({ type: 'text', default: '' })
  seriesGroup: string;

  @Column({ type: 'text', default: '' })
  storyArc: string;

  @Column({ type: 'text', default: '' })
  storyArcNumber: string;

  @Column({ type: 'text', default: '' })
  alternateNumber: string;

  @Column({ type: 'text', default: '' })
  alternateSeries: string;

  @Column({ type: 'integer', default: 0 })
  alternateCount: number;

  @Column({ type: 'integer', default: 0 })
  wordCount: number;

  @Column({ type: 'integer', default: 0 })
  minHoursToRead: number;

  @Column({ type: 'integer', default: 0 })
  maxHoursToRead: number;

  @Column({ type: 'real', default: 0 })
  avgHoursToRead: number;

  @Column({ type: 'text', default: '' })
  webLinks: string;

  @Column({ type: 'text', default: '' })
  isbn: string;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  kPlusOverrides: number[];

  @Column({ type: 'real', default: 0 })
  averageExternalRating: number;

  @Column({ type: 'integer', default: 0 })
  aniListId: number;

  @Column({ type: 'integer', default: 0 })
  malId: number;

  @Column({ type: 'integer', default: 0 })
  hardcoverId: number;

  @Column({ type: 'integer', default: 0 })
  metronId: number;

  @Column({ type: 'text', nullable: true })
  comicVineId: string | null;

  @Column({ type: 'integer', default: 0 })
  mangaBakaId: number;

  @Column({ type: 'integer', default: 0 })
  cbrId: number;

  // Locks
  @Column({ type: 'boolean', default: false }) ageRatingLocked: boolean;
  @Column({ type: 'boolean', default: false }) titleNameLocked: boolean;
  @Column({ type: 'boolean', default: false }) genresLocked: boolean;
  @Column({ type: 'boolean', default: false }) tagsLocked: boolean;
  @Column({ type: 'boolean', default: false }) writerLocked: boolean;
  @Column({ type: 'boolean', default: false }) characterLocked: boolean;
  @Column({ type: 'boolean', default: false }) coloristLocked: boolean;
  @Column({ type: 'boolean', default: false }) editorLocked: boolean;
  @Column({ type: 'boolean', default: false }) inkerLocked: boolean;
  @Column({ type: 'boolean', default: false }) imprintLocked: boolean;
  @Column({ type: 'boolean', default: false }) lettererLocked: boolean;
  @Column({ type: 'boolean', default: false }) pencillerLocked: boolean;
  @Column({ type: 'boolean', default: false }) publisherLocked: boolean;
  @Column({ type: 'boolean', default: false }) translatorLocked: boolean;
  @Column({ type: 'boolean', default: false }) teamLocked: boolean;
  @Column({ type: 'boolean', default: false }) locationLocked: boolean;
  @Column({ type: 'boolean', default: false }) coverArtistLocked: boolean;
  @Column({ type: 'boolean', default: false }) languageLocked: boolean;
  @Column({ type: 'boolean', default: false }) summaryLocked: boolean;
  @Column({ type: 'boolean', default: false }) isbnLocked: boolean;
  @Column({ type: 'boolean', default: false }) releaseDateLocked: boolean;

  @Column({ type: 'integer' })
  volumeId: number;

  @ManyToOne(() => Volume, (v) => v.chapters, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'volumeId' })
  volume: Volume;

  @OneToMany(() => MangaFile, (mf) => mf.chapter)
  files: MangaFile[];

  @OneToMany('ChapterPeople', 'chapter')
  people: ChapterPeople[];

  @ManyToMany('Genre')
  @JoinTable({
    name: 'ChapterGenre',
    joinColumn: { name: 'chapterId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'genreId', referencedColumnName: 'id' },
  })
  genres: Genre[];

  @ManyToMany('Tag')
  @JoinTable({
    name: 'ChapterTag',
    joinColumn: { name: 'chapterId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'tagId', referencedColumnName: 'id' },
  })
  tags: Tag[];

  @OneToMany('AppUserProgress', 'chapter')
  userProgress: AppUserProgress[];

  @OneToMany('ReadingListItem', 'chapter')
  readingListItems: ReadingListItem[];

  @OneToMany('ExternalReview', 'chapter')
  externalReviews: ExternalReview[];

  @OneToMany('ExternalRating', 'chapter')
  externalRatings: ExternalRating[];
}

@Entity('MangaFile')
@Index('IX_MangaFile_FilePath', ['filePath'])
export class MangaFile {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', default: '' })
  fileName: string;

  @Column({ type: 'text' })
  filePath: string;

  @Column({ type: 'text', nullable: true })
  koreaderHash: string | null;

  @Column({ type: 'integer', default: 0 })
  pages: number;

  @Column({ type: 'integer', default: MangaFormat.Unknown })
  format: MangaFormat;

  @Column({ type: 'integer', default: 0 })
  bytes: number;

  @Column({ type: 'text', nullable: true })
  extension: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'text', nullable: true })
  fileLastWriteTimeUtc: string | null;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastFileAnalysis: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastFileAnalysisUtc: string;

  @Column({ type: 'text', nullable: true })
  analyzedFileWriteTimeUtc: string | null;

  @Column({ type: 'integer' })
  chapterId: number;

  @ManyToOne(() => Chapter, (c) => c.files, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;
}

@Entity('MediaError')
export class MediaError {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  extension: string;

  @Column({ type: 'text' })
  filePath: string;

  @Column({ type: 'text', default: '' })
  comment: string;

  @Column({ type: 'text', default: '' })
  details: string;

  @Column({ type: 'integer', default: 0 })
  producer: number;

  @Column({ type: 'integer', default: 0 })
  reason: number;

  @Column({ type: 'integer', nullable: true })
  libraryId: number | null;

  @ManyToOne(() => Library, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'libraryId' })
  library: Library | null;

  @Column({ type: 'integer', nullable: true })
  seriesId: number | null;

  @ManyToOne(() => Series, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}
