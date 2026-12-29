import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { ALL_VALID_ROLES, DEFAULT_HIGHLIGHT_SLOTS, DEFAULT_ROLE_INCLUSIONS } from '../../common/constants';
import {
  CoverImageSize,
  DashboardStreamType,
  EncodeFormat,
  FontProvider,
  PdfRenderResolution,
  PersonRole,
  ServerSettingKey,
  SideNavStreamType,
  ThemeProvider,
} from '../../common/enums';
import { generateSecureToken } from '../../common/password-hasher';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppRole,
  AppUser,
  AppUserDashboardStream,
  AppUserPreferences,
  AppUserSideNavStream,
  EpubFont,
  ManualMigrationHistory,
  MetadataSettings,
  RoleInclusion,
  ServerSetting,
  SiteTheme,
} from './entities';

@Injectable()
export class SeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SeedService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(AppRole) private readonly roleRepo: Repository<AppRole>,
    @InjectRepository(RoleInclusion) private readonly roleInclusionRepo: Repository<RoleInclusion>,
    @InjectRepository(ManualMigrationHistory) private readonly manualMigRepo: Repository<ManualMigrationHistory>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    @InjectRepository(SiteTheme) private readonly themeRepo: Repository<SiteTheme>,
    @InjectRepository(EpubFont) private readonly fontRepo: Repository<EpubFont>,
    @InjectRepository(MetadataSettings) private readonly metadataSettingsRepo: Repository<MetadataSettings>,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(AppUserPreferences) private readonly prefsRepo: Repository<AppUserPreferences>,
    @InjectRepository(AppUserDashboardStream) private readonly dashboardRepo: Repository<AppUserDashboardStream>,
    @InjectRepository(AppUserSideNavStream) private readonly sideNavRepo: Repository<AppUserSideNavStream>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.seedAll();
  }

  async seedAll(): Promise<void> {
    await this.seedRoles();
    await this.seedSettings();
    await this.seedThemes();
    await this.seedFonts();
    await this.seedMetadataSettings();
    await this.seedUserDefaults();
  }

  private async seedRoles(): Promise<void> {
    for (const name of ALL_VALID_ROLES) {
      const normalizedName = name.toUpperCase();
      const exists = await this.roleRepo.findOne({ where: { normalizedName } });
      if (!exists) {
        await this.roleRepo.save(this.roleRepo.create({ name, normalizedName }));
      }
    }

    // Seed default parent -> child role graph once so future admin edits survive restarts
    const markerName = 'SeedRoleInclusionsV1';
    const done = await this.manualMigRepo.findOne({ where: { name: markerName } });
    if (!done) {
      const allRoles = await this.roleRepo.find();
      const byNorm = new Map(allRoles.map((r) => [r.normalizedName, r.id]));
      for (const [parentName, children] of DEFAULT_ROLE_INCLUSIONS) {
        const parentId = byNorm.get(parentName.toUpperCase());
        if (!parentId) continue;
        for (const childName of children) {
          const childId = byNorm.get(childName.toUpperCase());
          if (!childId || childId === parentId) continue;
          const exists = await this.roleInclusionRepo.findOne({
            where: { parentRoleId: parentId, childRoleId: childId },
          });
          if (!exists) {
            await this.roleInclusionRepo.save(
              this.roleInclusionRepo.create({ parentRoleId: parentId, childRoleId: childId }),
            );
          }
        }
      }
      await this.manualMigRepo.save(
        this.manualMigRepo.create({
          name: markerName,
          productVersion: this.config.version,
          executedAtUtc: new Date().toISOString(),
        }),
      );
      this.logger.log('Seeded default RoleInclusions hierarchy');
    }
  }

  private async seedSettings(): Promise<void> {
    const nowIso = new Date().toISOString();
    const defaults: Array<[ServerSettingKey, string]> = [
      [ServerSettingKey.CacheDirectory, this.config.cacheDir],
      [ServerSettingKey.TaskScan, 'daily'],
      [ServerSettingKey.TaskBackup, 'daily'],
      [ServerSettingKey.TaskCleanup, 'daily'],
      [ServerSettingKey.TaskCblSync, '0 4 * * *'],
      [ServerSettingKey.TaskCompositeCovers, '0 5 * * *'],
      [ServerSettingKey.LoggingLevel, this.config.loggingLevel],
      [ServerSettingKey.BackupDirectory, this.config.backupsDir],
      [ServerSettingKey.Port, String(this.config.port)],
      [ServerSettingKey.IpAddresses, this.config.ipAddresses],
      // Fork privacy default (P09-T04): outbound telemetry disabled by default
      [ServerSettingKey.AllowStatCollection, String(this.config.allowOutboundTelemetryDefault)],
      [ServerSettingKey.EnableOpds, 'true'],
      [ServerSettingKey.BaseUrl, this.config.baseUrl],
      [ServerSettingKey.InstallId, generateSecureToken(16)],
      [ServerSettingKey.InstallVersion, this.config.version],
      [ServerSettingKey.BookmarkDirectory, this.config.bookmarksDir],
      [ServerSettingKey.TotalBackups, '30'],
      [ServerSettingKey.TotalLogs, '30'],
      [ServerSettingKey.EnableFolderWatching, 'true'],
      [ServerSettingKey.HostName, ''],
      [ServerSettingKey.EncodeMediaAs, EncodeFormat[EncodeFormat.PNG]],
      [ServerSettingKey.LicenseKey, ''],
      [ServerSettingKey.OnDeckProgressDays, '30'],
      [ServerSettingKey.OnDeckUpdateDays, '7'],
      [ServerSettingKey.CoverImageSize, CoverImageSize[CoverImageSize.Default]],
      [ServerSettingKey.PdfRenderResolution, PdfRenderResolution[PdfRenderResolution.Default]],
      [ServerSettingKey.CacheSize, String(this.config.cacheSizeMb)],
      [
        ServerSettingKey.OidcConfiguration,
        JSON.stringify({
          authority: this.config.oidc.authority,
          clientId: this.config.oidc.clientId,
          secret: this.config.oidc.secret,
          customScopes: this.config.oidc.customScopes,
          provisionAccounts: false,
          requireVerifiedEmail: true,
          syncUserSettings: false,
          rolesPrefix: '',
          rolesClaim: 'roles',
          autoLogin: false,
          disablePasswordAuthentication: false,
          defaultRoles: [],
          defaultLibraries: [],
          defaultAgeRestriction: -1,
          defaultIncludeUnknowns: false,
          enabled: Boolean(this.config.oidc.authority && this.config.oidc.clientId),
        }),
      ],
      [ServerSettingKey.EmailHost, ''],
      [ServerSettingKey.EmailPort, ''],
      [ServerSettingKey.EmailAuthPassword, ''],
      [ServerSettingKey.EmailAuthUserName, ''],
      [ServerSettingKey.EmailSenderAddress, ''],
      [ServerSettingKey.EmailSenderDisplayName, ''],
      [ServerSettingKey.EmailEnableSsl, 'true'],
      [ServerSettingKey.EmailSizeLimit, String(26_214_400)],
      [ServerSettingKey.EmailCustomizedTemplates, 'false'],
      [ServerSettingKey.FirstInstallVersion, this.config.version],
      [ServerSettingKey.FirstInstallDate, nowIso],
      [ServerSettingKey.StatsApiHits, '0'],
      [ServerSettingKey.EnableKobo, 'true'],
      [ServerSettingKey.EnableKepubify, 'false'],
      [ServerSettingKey.AllowPublicRegistration, 'true'],
      [
        ServerSettingKey.DefaultKoboOptimizations,
        JSON.stringify({
          lockToDefaults: false,
          enabled: false,
          outputFormat: 'jpeg',
          maxWidth: 0,
          maxHeight: 0,
          quality: 85,
          greyscale: false,
          cropMargins: false,
        }),
      ],
    ];

    const useDefaultIfEmpty = new Set<ServerSettingKey>([
      ServerSettingKey.TaskScan,
      ServerSettingKey.TaskBackup,
      ServerSettingKey.TaskCleanup,
      ServerSettingKey.TaskCblSync,
      ServerSettingKey.TaskCompositeCovers,
    ]);

    for (const [key, value] of defaults) {
      const existing = await this.settingRepo.findOne({ where: { key } });
      if (!existing) {
        await this.settingRepo.save(this.settingRepo.create({ key, value }));
      } else if (useDefaultIfEmpty.has(key) && !existing.value) {
        existing.value = value;
        await this.settingRepo.save(existing);
      }
    }

    // Sync runtime-owned settings from config
    const syncKeys: Array<[ServerSettingKey, string]> = [
      [ServerSettingKey.Port, String(this.config.port)],
      [ServerSettingKey.IpAddresses, this.config.ipAddresses],
      [ServerSettingKey.CacheDirectory, this.config.cacheDir],
      [ServerSettingKey.BackupDirectory, this.config.backupsDir],
      [ServerSettingKey.BookmarkDirectory, this.config.bookmarksDir],
      [ServerSettingKey.CacheSize, String(this.config.cacheSizeMb)],
      [ServerSettingKey.InstallVersion, this.config.version],
      [ServerSettingKey.BaseUrl, this.config.baseUrl],
    ];
    for (const [key, value] of syncKeys) {
      await this.settingRepo.update({ key }, { value });
    }
  }

  private async seedThemes(): Promise<void> {
    const existing = await this.themeRepo.findOne({ where: { normalizedName: 'dark' } });
    if (!existing) {
      await this.themeRepo.save(
        this.themeRepo.create({
          name: 'Dark',
          normalizedName: 'dark',
          fileName: 'dark.scss',
          isDefault: true,
          provider: ThemeProvider.System,
          selector: 'bg-dark',
          compatibleVersion: this.config.version,
          author: 'Kavita / Comi Read',
          description: 'Default dark theme',
        }),
      );
    }
  }

  private async seedFonts(): Promise<void> {
    const existing = await this.fontRepo.findOne({ where: { name: 'Default' } });
    if (!existing) {
      await this.fontRepo.save(
        this.fontRepo.create({
          name: 'Default',
          fileName: '',
          provider: FontProvider.System,
        }),
      );
    }
  }

  private async seedMetadataSettings(): Promise<void> {
    const count = await this.metadataSettingsRepo.count();
    if (count === 0) {
      await this.metadataSettingsRepo.save(
        this.metadataSettingsRepo.create({
          enabled: true,
          enablePeople: true,
          enableRelationships: true,
          enableSummary: true,
          enablePublicationStatus: true,
          enableStartDate: true,
          enableTags: false,
          enableGenres: true,
          enableLocalizedName: false,
          enableName: false,
          firstLastPeopleNaming: true,
          enableCoverImage: true,
          enableAgeRating: true,
          enableChapterTitle: false,
          enableChapterSummary: true,
          enableChapterPublisher: true,
          enableChapterCoverImage: false,
          enableChapterReleaseDate: true,
          personRoles: [PersonRole.Writer, PersonRole.CoverArtist, PersonRole.Character],
          globalNameLanguages: 'en',
          globalLocalizedNameLanguages: 'ja-Latn',
          blacklist: [],
          whitelist: [],
          overrides: [],
          ageRatingMappings: {},
          externalAgeRatingMappings: {},
          libraryLanguageTitleOverrides: {},
        }),
      );
      this.logger.log('Seeded default MetadataSettings');
    }
  }

  async ensureUserDefaults(userId: number): Promise<void> {
    const defaultTheme = await this.themeRepo.findOne({ where: { isDefault: true } });
    let prefs = await this.prefsRepo.findOne({ where: { appUserId: userId } });
    if (!prefs) {
      prefs = this.prefsRepo.create({
        appUserId: userId,
        themeId: defaultTheme?.id ?? null,
        bookReaderHighlightSlots: DEFAULT_HIGHLIGHT_SLOTS,
      });
      await this.prefsRepo.save(prefs);
    } else if (!prefs.bookReaderHighlightSlots || prefs.bookReaderHighlightSlots.length === 0) {
      prefs.bookReaderHighlightSlots = DEFAULT_HIGHLIGHT_SLOTS;
      await this.prefsRepo.save(prefs);
    }

    const dashCount = await this.dashboardRepo.count({ where: { appUserId: userId } });
    if (dashCount === 0) {
      const streams = [
        { name: 'on-deck', streamType: DashboardStreamType.OnDeck, order: 0 },
        { name: 'recently-updated', streamType: DashboardStreamType.RecentlyUpdated, order: 1 },
        { name: 'newly-added', streamType: DashboardStreamType.NewlyAdded, order: 2 },
      ];
      for (const s of streams) {
        await this.dashboardRepo.save(
          this.dashboardRepo.create({ ...s, isProvided: true, visible: true, appUserId: userId }),
        );
      }
    }

    const defaultNavItems = [
      { name: 'want-to-read', streamType: SideNavStreamType.WantToRead, order: 0 },
      { name: 'collections', streamType: SideNavStreamType.Collections, order: 1 },
      { name: 'reading-lists', streamType: SideNavStreamType.ReadingLists, order: 2 },
      { name: 'bookmarks', streamType: SideNavStreamType.Bookmarks, order: 3 },
      { name: 'all-series', streamType: SideNavStreamType.AllSeries, order: 4 },
    ];
    const existingNavs = await this.sideNavRepo.find({ where: { appUserId: userId } });
    if (existingNavs.length === 0) {
      for (const item of defaultNavItems) {
        await this.sideNavRepo.save(
          this.sideNavRepo.create({ ...item, isProvided: true, visible: true, appUserId: userId }),
        );
      }
    } else {
      // Repair built-in rows seeded with legacy enum values
      const expectedByName = new Map(defaultNavItems.map((i) => [i.name, i.streamType]));
      for (const nav of existingNavs) {
        const expected = nav.isProvided ? expectedByName.get(nav.name) : undefined;
        if (expected !== undefined && nav.streamType !== expected) {
          await this.sideNavRepo.update({ id: nav.id }, { streamType: expected });
        }
      }
    }
  }

  private async seedUserDefaults(): Promise<void> {
    const users = await this.userRepo.find();
    for (const u of users) {
      await this.ensureUserDefaults(u.id);
    }
  }

  static normalizeKey(name: string): string {
    return normalizeSeriesName(name);
  }
}
