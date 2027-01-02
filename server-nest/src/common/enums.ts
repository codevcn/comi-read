export enum LibraryType {
  Manga = 0,
  Comic = 1,
  Book = 2,
  Image = 3,
  LightNovel = 4,
  ComicVine = 5,
}

export enum MangaFormat {
  Image = 0,
  Archive = 1,
  Unknown = 2,
  Epub = 3,
  Pdf = 4,
}

export enum AgeRating {
  NotApplicable = -1,
  Unknown = 0,
  RatingPending = 1,
  EarlyChildhood = 2,
  Everyone = 3,
  G = 4,
  Everyone10Plus = 5,
  PG = 6,
  KidsToAdults = 7,
  Teen = 8,
  Mature15Plus = 9,
  Mature17Plus = 10,
  Mature = 11,
  R18Plus = 12,
  AdultsOnly = 13,
  X18Plus = 14,
}

export enum PersonRole {
  Writer = 3,
  Penciller = 4,
  Inker = 5,
  Colorist = 6,
  Letterer = 7,
  CoverArtist = 8,
  Editor = 9,
  Publisher = 10,
  Character = 11,
  Translator = 12,
  Imprint = 13,
  Team = 14,
  Location = 15,
}

export enum PublicationStatus {
  OnGoing = 0,
  Hiatus = 1,
  Completed = 2,
  Cancelled = 3,
  Ended = 4,
}

export enum ReadingDirection {
  LeftToRight = 0,
  RightToLeft = 1,
}

export enum ReaderMode {
  LeftRight = 0,
  UpDown = 1,
  Webtoon = 2,
}

export enum PageSplitOption {
  SplitLeftToRight = 0,
  SplitRightToLeft = 1,
  NoSplit = 2,
  FitSplit = 3,
}

export enum ScalingOption {
  FitToHeight = 0,
  FitToWidth = 1,
  Original = 2,
  Automatic = 3,
}

export enum LayoutMode {
  Single = 1,
  Double = 2,
  DoubleReversed = 3,
  DoubleNoCover = 4,
}

export enum PageLayoutMode {
  Cards = 0,
  List = 1,
}

export enum EncodeFormat {
  PNG = 0,
  WEBP = 1,
  AVIF = 2,
  JPEG = 3,
}

export enum CoverImageSize {
  Default = 1,
  Medium = 2,
  Large = 3,
  XLarge = 4,
}

export const COVER_IMAGE_DIMENSIONS: Record<CoverImageSize, { width: number; height: number }> = {
  [CoverImageSize.Default]: { width: 320, height: 455 },
  [CoverImageSize.Medium]: { width: 640, height: 909 },
  [CoverImageSize.Large]: { width: 900, height: 1277 },
  [CoverImageSize.XLarge]: { width: 1265, height: 1795 },
};

export enum PdfRenderResolution {
  Default = 1,
  High = 2,
  Ultra = 3,
}

export enum FolderWatchMode {
  Off = 0,
  Automatic = 1,
  FileWatcher = 2,
  Polling = 3,
}

export enum FolderWatchMethod {
  Off = 0,
  FileWatcher = 1,
  Polling = 2,
  Trial = 3,
  Failed = 4,
}

export enum RelationKind {
  Prequel = 1,
  Sequel = 2,
  SpinOff = 3,
  Adaptation = 4,
  SideStory = 5,
  Character = 6,
  Contains = 7,
  Other = 8,
  AlternativeSetting = 9,
  AlternativeVersion = 10,
  Doujinshi = 11,
  Parent = 12,
  Edition = 13,
  Annual = 14,
  Cameo = 16,
}

export enum ScrobbleProvider {
  Kavita = 0,
  AniList = 1,
  Mal = 2,
  Cbr = 4,
  Hardcover = 5,
  MangaBaka = 6,
}

export enum DashboardStreamType {
  OnDeck = 1,
  RecentlyUpdated = 2,
  NewlyAdded = 3,
  SmartFilter = 4,
}

export enum SideNavStreamType {
  Collections = 1,
  ReadingLists = 2,
  Bookmarks = 3,
  Library = 4,
  SmartFilter = 5,
  ExternalSource = 6,
  AllSeries = 7,
  WantToRead = 8,
  BrowseAuthors = 9,
}

export enum IdentityProvider {
  Kavita = 0,
  OpenIdConnect = 1,
}

export enum ImageOrigin {
  Scan = 0,
  Upload = 1,
  KavitaPlus = 2,
  CoversDb = 3,
  Oidc = 4,
  Composite = 5,
  Legacy = 6,
  Website = 7,
}

export enum ImageKind {
  Unknown = 0,
  Library = 1,
  Series = 2,
  Volume = 3,
  Chapter = 4,
  Collection = 5,
  ReadingList = 6,
  Person = 7,
  User = 8,
  Bookmark = 9,
}

export enum ReadingProfileKind {
  Default = 0,
  User = 1,
  Implicit = 2,
}

export enum WritingStyle {
  Horizontal = 0,
  Vertical = 1,
}

export enum BookPageLayoutMode {
  Default = 0,
  Column1 = 1,
  Column2 = 2,
}

export enum RatingAuthority {
  User = 0,
  Critic = 1,
}

export enum ReadingListProvider {
  None = 0,
  File = 1,
  Url = 2,
}

export enum AuthKeyProvider {
  User = 0,
  System = 1,
}

export enum ThemeProvider {
  System = 1,
  Custom = 2,
}

export enum FontProvider {
  System = 1,
  User = 2,
}

export enum ServerSettingKey {
  TaskScan = 0,
  CacheDirectory = 1,
  TaskBackup = 2,
  LoggingLevel = 3,
  Port = 4,
  BackupDirectory = 5,
  AllowStatCollection = 6,
  EnableOpds = 7,
  BaseUrl = 9,
  InstallId = 10,
  InstallVersion = 11,
  BookmarkDirectory = 12,
  TotalBackups = 16,
  EnableFolderWatching = 17,
  TotalLogs = 18,
  HostName = 20,
  IpAddresses = 21,
  EncodeMediaAs = 22,
  LicenseKey = 23,
  CacheSize = 24,
  OnDeckProgressDays = 25,
  OnDeckUpdateDays = 26,
  CoverImageSize = 27,
  EmailSenderAddress = 28,
  EmailSenderDisplayName = 29,
  EmailAuthUserName = 30,
  EmailAuthPassword = 31,
  EmailHost = 32,
  EmailPort = 33,
  EmailEnableSsl = 34,
  EmailSizeLimit = 35,
  EmailCustomizedTemplates = 36,
  TaskCleanup = 37,
  FirstInstallDate = 38,
  FirstInstallVersion = 39,
  OidcConfiguration = 40,
  PdfRenderResolution = 41,
  StatsApiHits = 42,
  TaskCblSync = 43,
  EnableKepubify = 44,
  EnableKobo = 45,
  TaskCompositeCovers = 46,
  DefaultKoboOptimizations = 47,
  AllowPublicRegistration = 48,
  LandingCarouselSeriesIds = 49,
  LandingShelfSeriesIds = 50,
  LandingShelfConfig = 51,
  LandingHeroSeriesIds = 52,
}

export enum FileTypeGroup {
  Archive = 1,
  Epub = 2,
  Pdf = 3,
  Images = 4,
}

export enum MetadataProvider {
  // DB unset sentinel matching column default 0
  None = 0,
  Hardcover = 2,
  Mangabaka = 3,
  ComicBookRoundup = 4,
}

export enum ScanOutcome {
  Completed = 0,
  CompletedEmpty = 1,
  RootEmpty = 2,
  RootUnreadable = 3,
  RootMissing = 4,
  Failed = 5,
}

export enum PdfTheme {
  Dark = 0,
  Light = 1,
}

export enum PdfScrollMode {
  Vertical = 0,
  Horizontal = 1,
  Wrapped = 2,
  Page = 3,
}

export enum PdfSpreadMode {
  None = 0,
  Odd = 1,
  Even = 2,
}

export enum PdfBookMode {
  Default = 0,
  Book = 1,
}

export enum ScrobbleEventType {
  ChapterRead = 0,
  AddWantToRead = 1,
  RemoveWantToRead = 2,
  ScoreUpdated = 3,
  Review = 4,
  ReadStatusUpdate = 5,
}
