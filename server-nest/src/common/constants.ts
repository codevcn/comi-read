export const PolicyConstants = {
  AdminRole: 'Admin',
  PlebRole: 'Pleb',
  DownloadRole: 'Download',
  ChangePasswordRole: 'Change Password',
  BookmarkRole: 'Bookmark',
  ChangeRestrictionRole: 'Change Restriction',
  LoginRole: 'Login',
  ReadOnlyRole: 'Read Only',
  PromoteRole: 'Promote',
  UserRole: 'User',
  LibraryRole: 'Library',
  UploadRole: 'Upload',
  AssignRole: 'Assign',
} as const;

export const ALL_VALID_ROLES = Object.values(PolicyConstants);

/**
 * Initial seed graph written once into the database table `RoleInclusions`.
 * Runtime authorization evaluates the DB graph via RoleHierarchyService (not this constant).
 */
export const DEFAULT_ROLE_INCLUSIONS: Array<[string, string[]]> = [
  [
    PolicyConstants.UserRole,
    [
      PolicyConstants.LoginRole,
      PolicyConstants.DownloadRole,
      PolicyConstants.BookmarkRole,
      PolicyConstants.ChangePasswordRole,
      PolicyConstants.ChangeRestrictionRole,
      PolicyConstants.PromoteRole,
      PolicyConstants.LibraryRole,
      PolicyConstants.UploadRole,
    ],
  ],
  [
    PolicyConstants.AdminRole,
    [
      PolicyConstants.UserRole,
      PolicyConstants.LibraryRole,
      PolicyConstants.UploadRole,
      PolicyConstants.AssignRole,
      PolicyConstants.LoginRole,
      PolicyConstants.DownloadRole,
      PolicyConstants.BookmarkRole,
      PolicyConstants.ChangePasswordRole,
      PolicyConstants.ChangeRestrictionRole,
      PolicyConstants.PromoteRole,
    ],
  ],
];

export const MAX_PERSONAL_LIBRARIES_PER_USER = 5;

export const AuthKeyNames = {
  ImageOnly: 'image-only',
  Opds: 'opds',
  KoboSync: 'Kobo Sync',
} as const;

export const PolicyGroups = {
  AdminPolicy: 'RequireAdminRole',
  DownloadPolicy: 'RequireDownloadRole',
  ChangePasswordPolicy: 'RequireChangePasswordRole',
  BookmarkPolicy: 'RequireBookmarkRole',
} as const;

export const Headers = {
  ApiKey: 'x-api-key',
  RobotsTag: 'X-Robots-Tag',
  Pagination: 'Pagination',
  ContentDisposition: 'Content-Disposition',
  DeviceToken: 'x-kobo-synctoken',
} as const;

export const ParserConstants = {
  DefaultChapter: '-100000',
  LooseLeafVolume: '-100000',
  DefaultChapterNumber: -100_000,
  LooseLeafVolumeNumber: -100_000,
  SpecialVolumeNumber: 100_000,
  SpecialVolume: '100000',
} as const;

export const TaskSchedulerConstants = {
  ScanQueue: 'scan',
  DefaultQueue: 'default',
  RemoveFromWantToReadTaskId: 'remove-from-want-to-read',
  UpdateYearlyStatsTaskId: 'update-yearly-stats',
  SyncThemesTaskId: 'sync-themes',
  CheckForUpdateId: 'check-updates',
  CleanupDbTaskId: 'cleanup-db',
  CleanupTaskId: 'cleanup',
  TaskCblSyncId: 'cbl-sync',
  RefreshCompositeCoversId: 'refresh-composite-covers',
  BackupTaskId: 'backup',
  ScanLibrariesTaskId: 'scan-libraries',
  ReportStatsTaskId: 'report-stats',
  CheckScrobblingTokensId: 'check-scrobbling-tokens',
  ProcessScrobblingEventsId: 'process-scrobbling-events',
  ProcessProcessedScrobblingEventsId: 'clear-processed-scrobbling-events',
  LicenseCheckId: 'license-check',
  KavitaPlusDataRefreshId: 'kavita-plus-data-refresh',
  KavitaPlusStackSyncId: 'kavita-plus-stack-sync',
  KavitaPlusWantToReadSyncId: 'kavita-plus-want-to-read-sync',
  ReadingHistoryAggregationId: 'reading-history-aggregation',
  AuthKeyExpirationId: 'auth-key-expiration',
  EnsureSideNavId: 'ensure-side-nav',
  FlushUserActiveTaskId: 'flush-user-active',
  PurgeKavitaPlusAuditLogsId: 'purge-kavita-plus-audit-logs',
  RefreshConnectedTokensId: 'refresh-connected-tokens',
  CreateReadStatusTransitionRuleEventsId: 'create-read-status-transition-rule-events',
} as const;

export const MessageFactory = {
  UpdateAvailable: 'UpdateAvailable',
  ScanSeries: 'ScanSeries',
  SeriesAdded: 'SeriesAdded',
  SeriesRemoved: 'SeriesRemoved',
  VolumeRemoved: 'VolumeRemoved',
  ChapterRemoved: 'ChapterRemoved',
  ChapterUpdated: 'ChapterUpdated',
  OnlineUsers: 'OnlineUsers',
  CollectionUpdated: 'CollectionUpdated',
  Error: 'Error',
  Info: 'Info',
  BackupDatabaseProgress: 'BackupDatabaseProgress',
  DebugExportProgress: 'DebugExportProgress',
  CleanupProgress: 'CleanupProgress',
  DownloadProgress: 'DownloadProgress',
  NotificationProgress: 'NotificationProgress',
  FileScanProgress: 'FileScanProgress',
  ScanProgress: 'ScanProgress',
  SiteThemeProgress: 'SiteThemeProgress',
  BookThemeProgress: 'BookThemeProgress',
  CoverUpdate: 'CoverUpdate',
  CoverUpdateProgress: 'CoverUpdateProgress',
  LibraryModified: 'LibraryModified',
  UserProgressUpdate: 'UserProgressUpdate',
  UserUpdate: 'UserUpdate',
  ConvertMediaProgress: 'ConvertMediaProgress',
  WordCountAnalyzerProgress: 'WordCountAnalyzerProgress',
  SendingToDevice: 'SendingToDevice',
  ScrobblingKeyExpired: 'ScrobblingKeyExpired',
  ScrobbleSyncCompleted: 'ScrobbleSyncCompleted',
  DashboardUpdate: 'DashboardUpdate',
  SideNavUpdate: 'SideNavUpdate',
  SiteThemeUpdated: 'SiteThemeUpdated',
  SmartCollectionSync: 'SmartCollectionSync',
  PersonMerged: 'PersonMerged',
  ExternalMatchRateLimitError: 'ExternalMatchRateLimitError',
  AnnotationUpdate: 'AnnotationUpdate',
  ReadingSessionClose: 'ReadingSessionClose',
  ReadingSessionUpdate: 'ReadingSessionUpdate',
  AuthKeyUpdate: 'AuthKeyUpdate',
  AuthKeyDeleted: 'AuthKeyDeleted',
  ReadingListUpdated: 'ReadingListUpdated',
  SeriesUpdated: 'SeriesUpdated',
  ScrobbleProviderUpdated: 'ScrobbleProviderUpdated',
  LicenseInfoUpdate: 'LicenseInfoUpdate',
  ExternalMetadataUpdate: 'ExternalMetadataUpdate',
  RerunMetadataMappingsProgress: 'RerunMetadataMappingsProgress',
  ScanRescheduled: 'ScanRescheduled',
} as const;

export const ResponseCacheProfiles = {
  Minute: 60,
  FiveMinute: 300,
  TenMinute: 600,
  Hour: 3600,
  Statistics: 21600,
  Month: 2592000,
  LicenseCache: 14400,
} as const;

export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.tiff', '.tif',
]);

export const SUPPORTED_ARCHIVE_EXTENSIONS = new Set([
  '.cbz', '.zip', '.cbr', '.rar', '.cb7', '.7z', '.cbt', '.tar',
]);

export const SUPPORTED_EPUB_EXTENSIONS = new Set(['.epub']);
export const SUPPORTED_PDF_EXTENSIONS = new Set(['.pdf']);

export const DEFAULT_HIGHLIGHT_SLOTS = [
  { id: 0, slotNumber: 0, color: { r: 255, g: 235, b: 59, a: 0.4 } },
  { id: 1, slotNumber: 1, color: { r: 129, g: 199, b: 132, a: 0.4 } },
  { id: 2, slotNumber: 2, color: { r: 100, g: 181, b: 246, a: 0.4 } },
  { id: 3, slotNumber: 3, color: { r: 240, g: 98, b: 146, a: 0.4 } },
  { id: 4, slotNumber: 4, color: { r: 255, g: 183, b: 77, a: 0.4 } },
];

export const DEFAULT_ALLOWED_USERNAME_CHARS = /^[a-zA-Z0-9\-._@+/]+$/;
