import {
  Column,
  Entity,
  Index,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Relation,
} from 'typeorm';
import {
  AgeRating,
  AuthKeyProvider,
  BookPageLayoutMode,
  DashboardStreamType,
  IdentityProvider,
  LayoutMode,
  PageLayoutMode,
  PageSplitOption,
  PdfBookMode,
  PdfScrollMode,
  PdfSpreadMode,
  PdfTheme,
  ReaderMode,
  ReadingDirection,
  ReadingListProvider,
  ReadingProfileKind,
  ScalingOption,
  SideNavStreamType,
  WritingStyle,
} from '../../../common/enums';
import { Chapter, ImageFile, jsonTransformer, Library, Series, Volume } from './catalog.entities';
import { SiteTheme } from './system.entities';

@Entity('AspNetRoles')
export class AppRole {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', unique: true })
  name: string;

  @Column({ type: 'text', unique: true })
  normalizedName: string;

  @OneToMany(() => AppUserRole, (ur) => ur.role)
  userRoles: AppUserRole[];
}

@Entity('RoleInclusions')
export class RoleInclusion {
  @PrimaryColumn({ type: 'integer' })
  parentRoleId: number;

  @PrimaryColumn({ type: 'integer' })
  childRoleId: number;

  @ManyToOne(() => AppRole, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'parentRoleId' })
  parentRole: Relation<AppRole>;

  @ManyToOne(() => AppRole, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'childRoleId' })
  childRole: Relation<AppRole>;
}

@Entity('AspNetUsers')
export class AppUser {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', unique: true })
  userName: string;

  @Column({ type: 'text', unique: true })
  normalizedUserName: string;

  @Column({ type: 'text', default: '' })
  email: string;

  @Column({ type: 'text', default: '' })
  normalizedEmail: string;

  @Column({ type: 'boolean', default: false })
  emailConfirmed: boolean;

  @Column({ type: 'text', nullable: true })
  passwordHash: string | null;

  @Column({ type: 'text', default: '' })
  securityStamp: string;

  @Column({ type: 'text', nullable: true })
  confirmationToken: string | null;

  @Column({ type: 'integer', default: AgeRating.NotApplicable })
  ageRestriction: AgeRating;

  @Column({ type: 'boolean', default: false })
  ageRestrictionIncludeUnknowns: boolean;

  @Column({ type: 'integer', default: IdentityProvider.Kavita })
  identityProvider: IdentityProvider;

  @Column({ type: 'text', nullable: true })
  oidcId: string | null;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastActive: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastActiveUtc: string;

  @Column({ type: 'integer', default: 0 })
  accessFailedCount: number;

  @Column({ type: 'text', nullable: true })
  lockoutEnd: string | null;

  @Column({ type: 'text', nullable: true })
  aniListAccessToken: string | null;

  @Column({ type: 'text', nullable: true })
  malUserName: string | null;

  @Column({ type: 'text', nullable: true })
  malAccessToken: string | null;

  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  scrobbleProviders: Record<string, any>;

  @OneToMany(() => AppUserRole, (ur) => ur.user)
  userRoles: AppUserRole[];

  @OneToOne(() => AppUserPreferences, (p) => p.appUser, { cascade: true })
  userPreferences: Relation<AppUserPreferences>;

  @ManyToMany(() => Library, (l) => l.appUsers)
  @JoinTable({
    name: 'AppUserLibrary',
    joinColumn: { name: 'appUserId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'libraryId', referencedColumnName: 'id' },
  })
  libraries: Library[];

  @OneToMany(() => AppUserAuthKey, (k) => k.appUser)
  authKeys: AppUserAuthKey[];

  @OneToMany(() => AppUserBookmark, (b) => b.appUser)
  bookmarks: AppUserBookmark[];

  @OneToMany(() => AppUserDashboardStream, (s) => s.appUser)
  dashboardStreams: AppUserDashboardStream[];

  @OneToMany(() => AppUserSideNavStream, (s) => s.appUser)
  sideNavStreams: AppUserSideNavStream[];

  @OneToMany(() => AppUserSmartFilter, (s) => s.appUser)
  smartFilters: AppUserSmartFilter[];

  @OneToMany(() => AppUserReadingProfile, (p) => p.appUser)
  readingProfiles: AppUserReadingProfile[];

  @OneToMany(() => AppUserCollection, (c) => c.appUser)
  collections: AppUserCollection[];

  @OneToMany(() => ReadingList, (r) => r.appUser)
  readingLists: ReadingList[];

  @OneToMany(() => AppUserWantToRead, (w) => w.appUser)
  wantToRead: AppUserWantToRead[];

  @OneToMany(() => KoboDeviceProfile, (k) => k.appUser)
  koboDeviceProfiles: KoboDeviceProfile[];
}

@Entity('AspNetUserRoles')
export class AppUserRole {
  @PrimaryColumn({ type: 'integer' })
  userId: number;

  @PrimaryColumn({ type: 'integer' })
  roleId: number;

  @ManyToOne(() => AppUser, (u) => u.userRoles, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: Relation<AppUser>;

  @ManyToOne(() => AppRole, (r) => r.userRoles, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'roleId' })
  role: Relation<AppRole>;
}

@Entity('AppUserPreferences')
export class AppUserPreferences {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', unique: true })
  appUserId: number;

  @OneToOne(() => AppUser, (u) => u.userPreferences, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: Relation<AppUser>;

  @Column({ type: 'integer', nullable: true })
  themeId: number | null;

  @ManyToOne(() => SiteTheme, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'themeId' })
  theme: Relation<SiteTheme> | null;

  @Column({ type: 'text', default: 'Dark' }) bookThemeName: string;
  @Column({ type: 'text', default: '#000000' }) backgroundColor: string;
  @Column({ type: 'integer', default: PageLayoutMode.Cards }) globalPageLayoutMode: PageLayoutMode;
  @Column({ type: 'integer', default: WritingStyle.Horizontal }) bookReaderWritingStyle: WritingStyle;
  @Column({ type: 'text', default: 'en' }) locale: string;
  @Column({ type: 'boolean', default: true }) aniListScrobblingEnabled: boolean;
  @Column({ type: 'boolean', default: true }) wantToReadSync: boolean;
  @Column({ type: 'boolean', default: true }) allowAutomaticWebtoonReaderDetection: boolean;
  @Column({ type: 'boolean', default: true }) colorScapeEnabled: boolean;
  @Column({ type: 'integer', default: 30 }) promptForRereadsAfter: number;
  @Column({ type: 'integer', default: 30 }) onDeckProgressDays: number;
  @Column({ type: 'integer', default: 7 }) onDeckUpdateDays: number;
  @Column({ type: 'boolean', default: false }) blurUnreadSummaries: boolean;
  @Column({ type: 'boolean', default: true }) collapseSeriesRelationships: boolean;
  @Column({ type: 'boolean', default: false }) shareReviews: boolean;
  @Column({ type: 'boolean', default: false }) dataSaver: boolean;
  @Column({ type: 'boolean', default: false }) noTransitions: boolean;
  @Column({ type: 'boolean', default: false }) bookReaderImmersiveMode: boolean;
  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<any[]>([]) })
  bookReaderHighlightSlots: any[];
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  customKeyBinds: Record<string, any>;
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  socialPreferences: Record<string, any>;
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  opdsPreferences: Record<string, any>;
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  readingListPreferences: Record<string, any>;
}

@Entity('AppUserAuthKey')
@Index('IX_AppUserAuthKey_Key', ['key'], { unique: true })
export class AppUserAuthKey {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  key: string;

  @Column({ type: 'integer', default: AuthKeyProvider.User })
  provider: AuthKeyProvider;

  @Column({ type: 'text', nullable: true })
  expiresAtUtc: string | null;

  @Column({ type: 'text', nullable: true })
  lastAccessedAtUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdAtUtc: string;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.authKeys, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserReadingProfile')
export class AppUserReadingProfile {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  normalizedName: string;

  @Column({ type: 'integer', default: ReadingProfileKind.User })
  kind: ReadingProfileKind;

  @Column({ type: 'integer', default: ReadingDirection.LeftToRight })
  readingDirection: ReadingDirection;

  @Column({ type: 'integer', default: ScalingOption.Automatic })
  scalingOption: ScalingOption;

  @Column({ type: 'integer', default: PageSplitOption.SplitRightToLeft })
  pageSplitOption: PageSplitOption;

  @Column({ type: 'integer', default: ReaderMode.LeftRight })
  readerMode: ReaderMode;

  @Column({ type: 'integer', default: LayoutMode.Single })
  layoutMode: LayoutMode;

  @Column({ type: 'boolean', default: false }) autoCloseMenu: boolean;
  @Column({ type: 'boolean', default: true }) showScreenHints: boolean;
  @Column({ type: 'boolean', default: false }) emulateBook: boolean;
  @Column({ type: 'boolean', default: false }) swipeToPaginate: boolean;
  @Column({ type: 'boolean', default: true }) allowAutomaticWebtoonReaderDetection: boolean;
  @Column({ type: 'text', default: '#000000' }) backgroundColor: string;
  @Column({ type: 'integer', default: 0 }) widthOverride: number;
  @Column({ type: 'integer', default: 0 }) disableWidthOverride: number;

  // Book options
  @Column({ type: 'integer', default: 100 }) bookReaderFontSize: number;
  @Column({ type: 'text', default: 'default' }) bookReaderFontFamily: string;
  @Column({ type: 'integer', default: 100 }) bookReaderLineSpacing: number;
  @Column({ type: 'integer', default: 15 }) bookReaderMargin: number;
  @Column({ type: 'integer', default: ReadingDirection.LeftToRight }) bookReaderReadingDirection: ReadingDirection;
  @Column({ type: 'boolean', default: false }) bookReaderTapToPaginate: boolean;
  @Column({ type: 'integer', default: BookPageLayoutMode.Default }) bookReaderLayoutMode: BookPageLayoutMode;
  @Column({ type: 'text', default: 'Dark' }) bookThemeName: string;
  @Column({ type: 'integer', default: WritingStyle.Horizontal }) bookReaderWritingStyle: WritingStyle;
  @Column({ type: 'boolean', default: false }) bookReaderImmersiveMode: boolean;

  // PDF options
  @Column({ type: 'integer', default: PdfTheme.Dark }) pdfTheme: PdfTheme;
  @Column({ type: 'integer', default: PdfScrollMode.Vertical }) pdfScrollMode: PdfScrollMode;
  @Column({ type: 'integer', default: PdfSpreadMode.None }) pdfSpreadMode: PdfSpreadMode;
  @Column({ type: 'integer', default: PdfBookMode.Default }) pdfBookMode: PdfBookMode;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  libraryIds: number[];

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  seriesIds: number[];

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  deviceIds: number[];

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.readingProfiles, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserDashboardStream')
@Index('IX_AppUserDashboardStream_Visible', ['visible'])
export class AppUserDashboardStream {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'boolean', default: false })
  isProvided: boolean;

  @Column({ type: 'integer', default: 0 })
  order: number;

  @Column({ type: 'integer', default: DashboardStreamType.SmartFilter })
  streamType: DashboardStreamType;

  @Column({ type: 'boolean', default: true })
  visible: boolean;

  @Column({ type: 'integer', nullable: true })
  smartFilterId: number | null;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.dashboardStreams, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserSideNavStream')
@Index('IX_AppUserSideNavStream_Visible', ['visible'])
export class AppUserSideNavStream {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'boolean', default: false })
  isProvided: boolean;

  @Column({ type: 'integer', default: 0 })
  order: number;

  @Column({ type: 'integer', nullable: true })
  libraryId: number | null;

  @Column({ type: 'integer', nullable: true })
  externalSourceId: number | null;

  @Column({ type: 'integer', default: SideNavStreamType.SmartFilter })
  streamType: SideNavStreamType;

  @Column({ type: 'boolean', default: true })
  visible: boolean;

  @Column({ type: 'integer', nullable: true })
  smartFilterId: number | null;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.sideNavStreams, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserSmartFilter')
export class AppUserSmartFilter {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  filter: string;

  @Column({ type: 'integer', default: 0 })
  entityType: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.smartFilters, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserCollection')
export class AppUserCollection {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text' })
  normalizedTitle: string;

  @Column({ type: 'text', default: '' })
  summary: string;

  @Column({ type: 'boolean', default: false })
  promoted: boolean;

  @Column({ type: 'integer', default: AgeRating.Unknown })
  ageRating: AgeRating;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'integer', default: 0 })
  source: number;

  @Column({ type: 'text', nullable: true })
  sourceUrl: string | null;

  @Column({ type: 'text', nullable: true })
  lastSyncUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.collections, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @ManyToMany(() => Series, (s) => s.collections)
  @JoinTable({
    name: 'AppUserCollectionSeries',
    joinColumn: { name: 'appUserCollectionId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'seriesId', referencedColumnName: 'id' },
  })
  items: Series[];
}

@Entity('AppUserWantToRead')
@Index('IX_AppUserWantToRead_User_Series', ['appUserId', 'seriesId'], { unique: true })
export class AppUserWantToRead {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.wantToRead, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'text', default: () => 'CURRENT_TIMESTAMP' })
  createdUtc: string;
}

@Entity('AppUserRating')
@Index('IX_AppUserRating_User_Series', ['appUserId', 'seriesId'], { unique: true })
export class AppUserRating {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'real', default: 0 })
  rating: number;

  @Column({ type: 'boolean', default: false })
  hasBeenRated: boolean;

  @Column({ type: 'text', nullable: true })
  review: string | null;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('AppUserChapterRating')
@Index('IX_AppUserChapterRating_User_Chapter', ['appUserId', 'chapterId'], { unique: true })
export class AppUserChapterRating {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'real', default: 0 })
  rating: number;

  @Column({ type: 'boolean', default: false })
  hasBeenRated: boolean;

  @Column({ type: 'text', nullable: true })
  review: string | null;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  chapterId: number;

  @ManyToOne(() => Chapter, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('AppUserBookmark')
@Index('IX_AppUserBookmark_AppUserId_SeriesId', ['appUserId', 'seriesId'])
export class AppUserBookmark {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  page: number;

  @Column({ type: 'integer', default: 0 })
  imageOffset: number;

  @Column({ type: 'text', default: '' })
  fileName: string;

  @Column({ type: 'integer', nullable: true })
  imageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'imageFileId' })
  imageFile: ImageFile | null;

  @Column({ type: 'text', nullable: true })
  xPath: string | null;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  volumeId: number;

  @ManyToOne(() => Volume, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'volumeId' })
  volume: Volume;

  @Column({ type: 'integer' })
  chapterId: number;

  @ManyToOne(() => Chapter, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.bookmarks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('AppUserAnnotation')
export class AppUserAnnotation {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  xPath: string;

  @Column({ type: 'text', default: '' })
  endingXPath: string;

  @Column({ type: 'text', default: '' })
  selectedText: string;

  @Column({ type: 'text', nullable: true })
  comment: string | null;

  @Column({ type: 'text', nullable: true })
  commentHtml: string | null;

  @Column({ type: 'integer', default: 0 })
  selectedSlotIndex: number;

  @Column({ type: 'boolean', default: false })
  containsSpoiler: boolean;

  @Column({ type: 'integer', default: 0 })
  pageNumber: number;

  @Column({ type: 'text', default: '' })
  chapterTitle: string;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  likes: number[];

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  volumeId: number;

  @Column({ type: 'integer' })
  chapterId: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('AppUserTableOfContent')
export class AppUserTableOfContent {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  pageNumber: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', nullable: true })
  bookScrollId: string | null;

  @Column({ type: 'integer' })
  chapterId: number;

  @Column({ type: 'integer' })
  volumeId: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserOnDeckRemoval')
export class AppUserOnDeckRemoval {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('AppUserExternalSource')
export class AppUserExternalSource {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  host: string;

  @Column({ type: 'text' })
  apiKey: string;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('ReadingListTag')
export class ReadingListTag {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', unique: true })
  normalizedTitle: string;

  @ManyToMany(() => ReadingList, (r) => r.tags)
  readingLists: ReadingList[];
}

@Entity('ReadingList')
export class ReadingList {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text' })
  normalizedTitle: string;

  @Column({ type: 'text', default: '' })
  summary: string;

  @Column({ type: 'boolean', default: false })
  promoted: boolean;

  @Column({ type: 'integer', default: AgeRating.Unknown })
  ageRating: AgeRating;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'integer', default: 0 }) startingMonth: number;
  @Column({ type: 'integer', default: 0 }) startingYear: number;
  @Column({ type: 'integer', default: 0 }) endingMonth: number;
  @Column({ type: 'integer', default: 0 }) endingYear: number;
  @Column({ type: 'integer', default: ReadingListProvider.None }) provider: ReadingListProvider;
  @Column({ type: 'text', nullable: true }) sourcePath: string | null;
  @Column({ type: 'text', nullable: true }) lastSyncCheckUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.readingLists, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @OneToMany(() => ReadingListItem, (i) => i.readingList, { cascade: true })
  items: ReadingListItem[];

  @ManyToMany(() => ReadingListTag, (t) => t.readingLists)
  @JoinTable({
    name: 'ReadingListReadingListTag',
    joinColumn: { name: 'readingListId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'readingListTagId', referencedColumnName: 'id' },
  })
  tags: ReadingListTag[];
}

@Entity('ReadingListItem')
export class ReadingListItem {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  order: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  volumeId: number;

  @Column({ type: 'integer' })
  chapterId: number;

  @ManyToOne(() => Chapter, (c) => c.readingListItems, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;

  @Column({ type: 'integer' })
  readingListId: number;

  @ManyToOne(() => ReadingList, (r) => r.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'readingListId' })
  readingList: ReadingList;
}

@Entity('ReadingListRemapRule')
@Index('IX_ReadingListRemapRule_Lookup', ['normalizedCblSeriesName', 'isGlobal', 'appUserId'])
export class ReadingListRemapRule {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  normalizedCblSeriesName: string;

  @Column({ type: 'text' })
  cblSeriesName: string;

  @Column({ type: 'text', nullable: true })
  cblVolume: string | null;

  @Column({ type: 'text', nullable: true })
  cblNumber: string | null;

  @Column({ type: 'integer', default: 0 })
  kind: number;

  @Column({ type: 'boolean', default: false })
  isGlobal: boolean;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer', nullable: true })
  volumeId: number | null;

  @ManyToOne(() => Volume, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'volumeId' })
  volume: Volume | null;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @ManyToOne(() => Chapter, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter | null;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('Device')
export class Device {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text' })
  emailAddress: string;

  @Column({ type: 'integer', default: 0 })
  platform: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('ClientDevice')
export class ClientDevice {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  friendlyName: string;

  @Column({ type: 'text' })
  uiFingerprint: string;

  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  currentClientInfo: Record<string, any>;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  firstSeenUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastSeenUtc: string;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}

@Entity('ClientDeviceHistory')
export class ClientDeviceHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  clientDeviceId: number;

  @ManyToOne(() => ClientDevice, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'clientDeviceId' })
  clientDevice: ClientDevice;

  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  clientInfo: Record<string, any>;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  timestampUtc: string;
}

@Entity('KoboSyncPoint')
export class KoboSyncPoint {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @Column({ type: 'text' })
  koboDeviceId: string;

  @Column({ type: 'text', default: '0001-01-01T00:00:00.000Z' })
  lastSyncUtc: string;

  @Column({ type: 'integer', default: 0 })
  lastSyncedEntityId: number;

  @Column({ type: 'text', default: '' })
  syncToken: string;
}

@Entity('KoboDeviceProfile')
@Index('IX_KoboDeviceProfile_AppUserId_KoboDeviceId', ['appUserId', 'koboDeviceId'], { unique: true })
export class KoboDeviceProfile {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  koboDeviceId: string;

  @Column({ type: 'text', default: '' })
  displayName: string;

  @Column({ type: 'integer', default: 0 })
  preset: number;

  @Column({ type: 'integer', default: 1440 })
  screenWidth: number;

  @Column({ type: 'integer', default: 1920 })
  screenHeight: number;

  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  imageSteps: Record<string, any>;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, (u) => u.koboDeviceProfiles, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;
}
