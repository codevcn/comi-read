import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import archiver from 'archiver';
import { CronExpressionParser } from 'cron-parser';
import { DataSource, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { PolicyConstants } from '../../common/constants';
import { CoverImageSize, EncodeFormat, LibraryType, MangaFormat, PdfRenderResolution, ServerSettingKey, ThemeProvider } from '../../common/enums';
import { paginateArray } from '../../common/pagination';
import { normalizeSeriesName } from '../../common/path-safety';
import {
  AppUser,
  AppUserProgress,
  AppUserRating,
  AppUserReadingHistory,
  Chapter,
  EmailHistory,
  Genre,
  Library,
  MangaFile,
  MediaError,
  MetadataSettings,
  Person,
  Series,
  ServerSetting,
  SiteTheme,
  Tag,
  Volume,
} from '../../infrastructure/database/entities';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { SignalRService } from '../../infrastructure/realtime/signalr.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AccessControlService, AuthenticatedRequest, Public, RequireRoles } from '../auth/auth.guards';
import { AuthService } from '../auth/auth.service';
import { FolderWatchService } from '../scanner/folder-watch.service';
import { SchedulerService } from '../scheduler/scheduler.service';

const SECRET_KEYS = new Set<ServerSettingKey>([
  ServerSettingKey.LicenseKey,
  ServerSettingKey.EmailAuthPassword,
]);

function isValidCronOrPreset(val: string): boolean {
  if (!val) return false;
  if (['disabled', 'daily', 'weekly'].includes(val.toLowerCase())) return true;
  try {
    CronExpressionParser.parse(val);
    return true;
  } catch {
    return false;
  }
}

@ApiTags('Admin')
@Controller('api/Admin')
export class AdminController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Get('exists')
  async exists() {
    return this.authService.hasAdminUser();
  }
}

@ApiTags('Activity')
@Controller('api/Activity')
export class ActivityController {
  constructor(private readonly jobQueue: JobQueueService) {}

  @Get('current')
  @RequireRoles(PolicyConstants.AdminRole)
  async current() {
    // UI ServerActivityComponent expects ReadingSession[] array
    return [];
  }
}

@ApiTags('Panels')
@Controller('api/Panels')
export class PanelsController {
  @Get('get-progress')
  getProgress() {
    return { pageNum: 0 };
  }

  @Post('save-progress')
  @HttpCode(200)
  saveProgress() {
    return { ok: true };
  }
}

@ApiTags('Settings')
@Controller('api/Settings')
export class SettingsController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    @InjectRepository(MetadataSettings) private readonly metaSettingsRepo: Repository<MetadataSettings>,
    private readonly watcher: FolderWatchService,
    private readonly scheduler: SchedulerService,
  ) {}

  private async getSettingMap(): Promise<Map<ServerSettingKey, string>> {
    const rows = await this.settingRepo.find();
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  private maskOidc(raw?: string) {
    const defaults = {
      enabled: false,
      autoLogin: false,
      disablePasswordAuthentication: false,
      providerName: '',
      authority: '',
      clientId: '',
      secret: '',
      rolesPrefix: '',
      rolesClaim: '',
      customScopes: [] as string[],
      syncUserSettings: false,
      defaultLibraries: [] as number[],
      defaultRoles: [] as string[],
      defaultAgeRestriction: -1,
      defaultIncludeUnknowns: false,
      requireVerifiedEmail: false,
      provisionAccounts: false,
    };
    try {
      const parsed = JSON.parse(raw || '{}');
      return { ...defaults, ...parsed, secret: parsed.secret ? '********' : '' };
    } catch {
      return defaults;
    }
  }

  private parseEnumSetting<T extends Record<string, string | number>>(
    enumObj: T,
    raw: string,
    fallback: number,
  ): number {
    const num = Number(raw);
    if (Number.isInteger(num) && String(num) === raw.trim()) return num;
    const byName = enumObj[raw];
    return typeof byName === 'number' ? byName : fallback;
  }

  @Get()
  @RequireRoles(PolicyConstants.AdminRole)
  async getSettings() {
    const m = await this.getSettingMap();
    const g = (k: ServerSettingKey, d = '') => m.get(k) ?? d;
    return {
      cacheDirectory: g(ServerSettingKey.CacheDirectory, this.config.cacheDir),
      taskScan: g(ServerSettingKey.TaskScan, 'daily'),
      taskBackup: g(ServerSettingKey.TaskBackup, 'daily'),
      taskCleanup: g(ServerSettingKey.TaskCleanup, 'daily'),
      taskCblSync: g(ServerSettingKey.TaskCblSync, '0 4 * * *'),
      taskCompositeCovers: g(ServerSettingKey.TaskCompositeCovers, '0 5 * * *'),
      loggingLevel: g(ServerSettingKey.LoggingLevel, this.config.loggingLevel),
      port: Number(g(ServerSettingKey.Port, String(this.config.port))),
      ipAddresses: g(ServerSettingKey.IpAddresses, this.config.ipAddresses),
      allowStatCollection: g(ServerSettingKey.AllowStatCollection, 'false') === 'true',
      enableOpds: g(ServerSettingKey.EnableOpds, 'true') === 'true',
      enableKobo: g(ServerSettingKey.EnableKobo, 'true') === 'true',
      enableKepubify: g(ServerSettingKey.EnableKepubify, 'false') === 'true',
      allowPublicRegistration: g(ServerSettingKey.AllowPublicRegistration, 'true') !== 'false',
      baseUrl: g(ServerSettingKey.BaseUrl, this.config.baseUrl),
      bookmarkDirectory: g(ServerSettingKey.BookmarkDirectory, this.config.bookmarksDir),
      bookmarksDirectory: g(ServerSettingKey.BookmarkDirectory, this.config.bookmarksDir),
      emailServiceUrl: '',
      totalBackups: Number(g(ServerSettingKey.TotalBackups, '30')),
      totalLogs: Number(g(ServerSettingKey.TotalLogs, '30')),
      enableFolderWatching: g(ServerSettingKey.EnableFolderWatching, 'true') === 'true',
      hostName: g(ServerSettingKey.HostName, ''),
      encodeMediaAs: this.parseEnumSetting(EncodeFormat, g(ServerSettingKey.EncodeMediaAs, String(EncodeFormat.PNG)), EncodeFormat.PNG),
      coverImageSize: this.parseEnumSetting(CoverImageSize, g(ServerSettingKey.CoverImageSize, String(CoverImageSize.Default)), CoverImageSize.Default),
      pdfRenderResolution: this.parseEnumSetting(PdfRenderResolution, g(ServerSettingKey.PdfRenderResolution, String(PdfRenderResolution.Default)), PdfRenderResolution.Default),
      cache: Number(g(ServerSettingKey.CacheSize, String(this.config.cacheSizeMb))),
      cacheSize: Number(g(ServerSettingKey.CacheSize, String(this.config.cacheSizeMb))),
      onDeckProgressDays: Number(g(ServerSettingKey.OnDeckProgressDays, '30')),
      onDeckUpdateDays: Number(g(ServerSettingKey.OnDeckUpdateDays, '7')),
      installId: g(ServerSettingKey.InstallId, ''),
      installVersion: g(ServerSettingKey.InstallVersion, this.config.version),
      oidcConfig: this.maskOidc(m.get(ServerSettingKey.OidcConfiguration)),
      smtpConfig: {
        host: g(ServerSettingKey.EmailHost, ''),
        port: Number(g(ServerSettingKey.EmailPort, '0')),
        userName: g(ServerSettingKey.EmailAuthUserName, ''),
        password: g(ServerSettingKey.EmailAuthPassword) ? '********' : '',
        senderAddress: g(ServerSettingKey.EmailSenderAddress, ''),
        senderDisplayName: g(ServerSettingKey.EmailSenderDisplayName, ''),
        enableSsl: g(ServerSettingKey.EmailEnableSsl, 'true') === 'true',
        sizeLimit: Number(g(ServerSettingKey.EmailSizeLimit, '26214400')),
        customizedTemplates: g(ServerSettingKey.EmailCustomizedTemplates, 'false') === 'true',
      },
      licenseKey: '',
    };
  }

  @Post()
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateSettings(@Body() body: Record<string, any>) {
    const map: Array<[ServerSettingKey, unknown]> = [
      [ServerSettingKey.TaskScan, body.taskScan],
      [ServerSettingKey.TaskBackup, body.taskBackup],
      [ServerSettingKey.TaskCleanup, body.taskCleanup],
      [ServerSettingKey.TaskCblSync, body.taskCblSync],
      [ServerSettingKey.TaskCompositeCovers, body.taskCompositeCovers],
      [ServerSettingKey.AllowStatCollection, body.allowStatCollection],
      [ServerSettingKey.EnableOpds, body.enableOpds],
      [ServerSettingKey.EnableKobo, body.enableKobo],
      [ServerSettingKey.EnableFolderWatching, body.enableFolderWatching],
      [ServerSettingKey.AllowPublicRegistration, body.allowPublicRegistration],
      [ServerSettingKey.TotalBackups, body.totalBackups],
      [ServerSettingKey.TotalLogs, body.totalLogs],
      [ServerSettingKey.HostName, body.hostName],
      [ServerSettingKey.EncodeMediaAs, body.encodeMediaAs],
      [ServerSettingKey.CoverImageSize, body.coverImageSize],
      [ServerSettingKey.PdfRenderResolution, body.pdfRenderResolution],
    ];
    for (const [k, v] of map) {
      if (v === undefined || SECRET_KEYS.has(k)) continue;
      if (
        (k === ServerSettingKey.TaskScan || k === ServerSettingKey.TaskBackup || k === ServerSettingKey.TaskCleanup) &&
        !isValidCronOrPreset(String(v))
      ) {
        throw new BadRequestException(`Invalid cron expression for setting ${ServerSettingKey[k]}`);
      }
      await this.settingRepo.save(this.settingRepo.create({ key: k, value: String(v) }));
    }
    if (body.smtpConfig && typeof body.smtpConfig === 'object') {
      const s = body.smtpConfig;
      const smtpMap: Array<[ServerSettingKey, unknown]> = [
        [ServerSettingKey.EmailHost, s.host],
        [ServerSettingKey.EmailPort, s.port],
        [ServerSettingKey.EmailAuthUserName, s.userName],
        [ServerSettingKey.EmailSenderAddress, s.senderAddress],
        [ServerSettingKey.EmailSenderDisplayName, s.senderDisplayName],
        [ServerSettingKey.EmailEnableSsl, s.enableSsl],
        [ServerSettingKey.EmailSizeLimit, s.sizeLimit],
        [ServerSettingKey.EmailCustomizedTemplates, s.customizedTemplates],
      ];
      for (const [k, v] of smtpMap) {
        if (v !== undefined) await this.settingRepo.save(this.settingRepo.create({ key: k, value: String(v) }));
      }
      if (s.password && s.password !== '********') {
        await this.settingRepo.save(this.settingRepo.create({ key: ServerSettingKey.EmailAuthPassword, value: String(s.password) }));
      }
    }
    await this.watcher.reconcileWatchers();
    if (body.taskScan !== undefined) {
      await this.scheduler.reconcileScanSchedule(String(body.taskScan));
    }
    return this.getSettings();
  }

  @Public()
  @Get('registration-status')
  async registrationStatus() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.AllowPublicRegistration } });
    return { enabled: !s || s.value !== 'false' };
  }

  @Public()
  @Get('base-url')
  async baseUrl() {
    return this.config.baseUrl;
  }

  @Public()
  @Get('oidc')
  async oidcPublic() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.OidcConfiguration } });
    const parsed = JSON.parse(s?.value || '{}');
    return {
      enabled: Boolean(parsed.authority && parsed.clientId && parsed.enabled),
      autoLogin: Boolean(parsed.autoLogin),
      disablePasswordAuthentication: Boolean(parsed.disablePasswordAuthentication),
    };
  }

  @Public()
  @Get('opds-enabled')
  async opdsEnabled() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableOpds } });
    return s?.value !== 'false';
  }

  @Public()
  @Get('kobo-enabled')
  async koboEnabled() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableKobo } });
    return s?.value !== 'false';
  }

  @Get('hostname')
  async hostname() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.HostName } });
    return s?.value ?? '';
  }

  @Get('is-email-setup')
  async isEmailSetup() {
    const h = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EmailHost } });
    const a = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EmailSenderAddress } });
    return Boolean(h?.value && a?.value);
  }

  @Get('is-valid-cron')
  isValidCron(@Query('cronExpression') expr: string) {
    return isValidCronOrPreset(expr);
  }

  @Get('task-frequencies')
  taskFrequencies() {
    return ['disabled', 'daily', 'weekly'];
  }

  @Get('log-levels')
  logLevels() {
    return ['Verbose', 'Debug', 'Information', 'Warning', 'Error', 'Fatal'];
  }

  @Get('library-types')
  libraryTypes() {
    return Object.entries(LibraryType)
      .filter(([, v]) => typeof v === 'number')
      .map(([name, value]) => ({ name, value }));
  }

  @Get('kepubify-supported')
  kepubifySupported() {
    return false;
  }

  @Get('metadata-settings')
  @RequireRoles(PolicyConstants.AdminRole)
  async getMetadataSettings() {
    const row = await this.metaSettingsRepo.findOne({ where: {}, relations: { fieldMappings: true } });
    if (!row) return null;
    return {
      ...row,
      enableExtendedMetadataProcessing: Boolean((row as any).enableExtendedMetadataProcessing ?? false),
      filterAboveWeight: (row as any).filterAboveWeight ?? null,
      blacklist: Array.isArray(row.blacklist) ? row.blacklist : [],
      whitelist: Array.isArray(row.whitelist) ? row.whitelist : [],
      ageRatingMappings: row.ageRatingMappings ?? {},
      externalAgeRatingMappings: row.externalAgeRatingMappings ?? {},
      fieldMappings: Array.isArray(row.fieldMappings) ? row.fieldMappings : [],
    };
  }

  @Post('metadata-settings')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateMetadataSettings(@Body() body: Record<string, any>) {
    const current = await this.metaSettingsRepo.findOne({ where: {} });
    if (!current) return body;
    Object.assign(current, body, { id: current.id });
    return this.metaSettingsRepo.save(current);
  }

  @Get('kobo-defaults')
  async koboDefaults() {
    const s = await this.settingRepo.findOne({ where: { key: ServerSettingKey.DefaultKoboOptimizations } });
    return JSON.parse(s?.value || '{}');
  }

  @Post('kobo-defaults')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async setKoboDefaults(@Body() body: Record<string, any>) {
    await this.settingRepo.save(
      this.settingRepo.create({ key: ServerSettingKey.DefaultKoboOptimizations, value: JSON.stringify(body) }),
    );
    return body;
  }

  @Get('kobo-image-processing') koboImgProc() { return { enabled: false }; }
  @Post('kepubify') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) kepubify() { return { ok: false, message: 'kepubify not bundled' }; }
  @Post('is-valid-authority') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) isValidAuthority() { return false; }
  @Post('import-field-mappings') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) importMappings() { return { ok: true }; }
  @Post('run-metadata-mappings') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) runMappings() { return { ok: true }; }
  @Post('test-email-url') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) testEmail() { return { successful: false, errorMessage: 'Configure SMTP host first' }; }
  @Post('reset') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) reset() { return { ok: true }; }
  @Post('reset-base-url') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) async resetBaseUrl() {
    await this.settingRepo.update({ key: ServerSettingKey.BaseUrl }, { value: '/' });
    return '/';
  }
  @Post('reset-ip-addresses') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) resetIp() { return { ok: true }; }
  @Post('reset-external-ids') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) resetExtIds() { return { ok: true }; }
}

@ApiTags('Server')
@Controller('api/Server')
export class ServerController {
  private readonly logger = new Logger(ServerController.name);
  private readonly startedUtc = new Date().toISOString();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly jobQueue: JobQueueService,
    private readonly signalR: SignalRService,
    @InjectRepository(MediaError) private readonly mediaErrorRepo: Repository<MediaError>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
  ) {}

  @Get('server-info-slim')
  async serverInfoSlim() {
    const installId = await this.settingRepo.findOne({ where: { key: ServerSettingKey.InstallId } });
    return {
      installId: installId?.value ?? '',
      kavitaVersion: this.config.version,
      isDocker: fs.existsSync('/.dockerenv'),
      baseUrl: this.config.baseUrl,
      runtime: `Node.js ${process.version} (NestJS)`,
    };
  }

  @Get('jobs')
  @RequireRoles(PolicyConstants.AdminRole)
  async getJobs() {
    return this.jobQueue.listJobs(undefined, 100);
  }

  @Get('activity')
  @RequireRoles(PolicyConstants.AdminRole)
  async getActivity() {
    return {
      bootId: this.config.bootId,
      startedUtc: this.startedUtc,
      running: [],
      scheduled: [],
      scheduledTotal: 0,
      scheduledFolderScans: [],
      upcoming: [],
      recentJobs: [],
      recentEntries: [],
    };
  }

  @Get('is-task-running')
  @RequireRoles(PolicyConstants.AdminRole)
  async isTaskRunning() {
    const running = await this.jobQueue.listJobs('running', 1);
    return running.length > 0;
  }

  @Post('backup-db')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async backupDb() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dbBackupPath = path.join(this.storage.tempDir, `comi-read-${stamp}.db`);
    const zipPath = this.storage.resolveBackupPath(`comi-read_backup_${stamp}.zip`);
    await fsp.mkdir(this.storage.tempDir, { recursive: true });

    // WAL-safe online SQLite backup via better-sqlite3's native backup API!
    const driver = this.dataSource.driver as any;
    const db = driver.databaseConnection;
    if (db && typeof db.backup === 'function') {
      await db.backup(dbBackupPath);
    } else if (this.config.dbPath !== ':memory:') {
      await fsp.copyFile(this.config.dbPath, dbBackupPath);
    } else {
      throw new BadRequestException('Cannot backup in-memory database');
    }

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 6 } });
      output.on('close', resolve);
      archive.on('error', reject);
      archive.pipe(output);
      archive.file(dbBackupPath, { name: 'comi-read.db' });
      archive.append(
        JSON.stringify({ version: this.config.version, createdUtc: new Date().toISOString(), engine: 'comi-read-nest' }, null, 2),
        { name: 'manifest.json' },
      );
      void archive.finalize();
    });
    await this.storage.removeIfExists(dbBackupPath);
    this.logger.log(`Database backup created: ${path.basename(zipPath)}`);
    return { ok: true, fileName: path.basename(zipPath) };
  }

  @Post('clear-cache')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async clearCache() {
    const removed = await this.storage.clearDirectory(this.storage.cacheDir);
    return { ok: true, removed };
  }

  @Post('cleanup')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async cleanup() {
    const removedTemp = await this.storage.clearDirectory(this.storage.tempDir);
    const cleanedJobs = await this.jobQueue.cleanupOldCompleted(7);
    return { ok: true, removedTemp, cleanedJobs };
  }

  @Post('cleanup-want-to-read')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async cleanupWantToRead() {
    return { ok: true };
  }

  @Get('media-errors')
  @RequireRoles(PolicyConstants.AdminRole)
  async getMediaErrors() {
    return this.mediaErrorRepo.find({ order: { createdUtc: 'DESC' }, take: 200 });
  }

  @Get('media-errors-for-series')
  async getMediaErrorsForSeries(@Query('seriesId') seriesId: string) {
    return this.mediaErrorRepo.find({ where: { seriesId: Number(seriesId) } });
  }

  @Post('clear-media-alerts')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async clearMediaAlerts() {
    await this.mediaErrorRepo.clear();
    return { ok: true };
  }

  @Post('media-errors/dismiss') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) dismiss() { return { ok: true }; }
  @Post('media-errors/undismiss') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) undismiss() { return { ok: true }; }
  @Post('analyze-files') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) analyzeFiles() { return { ok: true }; }
  @Post('convert-media') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) convertMedia() { return { ok: true }; }
  @Post('sync-themes') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) syncThemes() { return { ok: true }; }
  @Post('bust-kavitaplus-cache') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) bust() { return { ok: true }; }
  @Get('changelog') changelog() { return []; }
  @Get('check-for-updates') checkUpdates() { return null; }
  @Get('check-update') checkUpdate() { return null; }
  @Get('check-out-of-date') checkOutOfDate() { return 0; }
  @Get('logs')
  @RequireRoles(PolicyConstants.AdminRole)
  async logs() {
    try {
      const files = await fsp.readdir(this.storage.logsDir);
      return files.filter((f) => f.endsWith('.log')).sort().reverse();
    } catch {
      return [];
    }
  }
  @Post('debug-export') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) debugExport() { return { ok: false, message: 'Use backup-db for state export' }; }
  @Get('debug-export/:exportId') @RequireRoles(PolicyConstants.AdminRole) debugExportGet(@Param('exportId') _id: string) { return null; }
}

@ApiTags('Stats')
@Controller('api/Stats')
export class StatsController {
  constructor(
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    @InjectRepository(MangaFile) private readonly fileRepo: Repository<MangaFile>,
    @InjectRepository(Genre) private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Tag) private readonly tagRepo: Repository<Tag>,
    @InjectRepository(Person) private readonly personRepo: Repository<Person>,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(AppUserProgress) private readonly progressRepo: Repository<AppUserProgress>,
    @InjectRepository(AppUserReadingHistory) private readonly historyRepo: Repository<AppUserReadingHistory>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    private readonly dataSource: DataSource,
  ) {}

  @Get('server/stats')
  @RequireRoles(PolicyConstants.AdminRole)
  async serverStats() {
    const [seriesCount, volumeCount, chapterCount, totalFiles, totalGenres, totalTags, totalPeople, totalUsers] =
      await Promise.all([
        this.seriesRepo.count(),
        this.volumeRepo.count(),
        this.chapterRepo.count(),
        this.fileRepo.count(),
        this.genreRepo.count(),
        this.tagRepo.count(),
        this.personRepo.count(),
        this.userRepo.count(),
      ]);
    const files = await this.fileRepo.find({ select: { bytes: true, pages: true } });
    const totalSize = files.reduce((s, f) => s + (f.bytes || 0), 0);
    const totalPages = files.reduce((s, f) => s + (f.pages || 0), 0);
    return {
      chapterCount,
      volumeCount,
      seriesCount,
      totalFiles,
      totalSize,
      totalPages,
      totalGenres,
      totalTags,
      totalPeople,
      totalReadingTime: 0,
      totalUsers,
      mostActiveUsers: [],
      mostActiveLibraries: [],
      mostReadSeries: [],
    };
  }

  @Get('user-stats')
  async userStats(@Req() req: AuthenticatedRequest, @Query('userId') userId?: string) {
    const parsed = userId !== undefined ? Number(userId) : NaN;
    const targetId = req.user!.isAdmin && Number.isInteger(parsed) && parsed > 0 ? parsed : req.user!.userId;
    const [progs, ratings] = await Promise.all([
      this.progressRepo.find({ where: { appUserId: targetId }, relations: { series: true } }),
      this.dataSource.getRepository(AppUserRating).find({ where: { appUserId: targetId } }),
    ]);
    const pagesRead = progs.reduce((s, p) => s + p.pagesRead, 0);
    const chaptersRead = progs.length;
    const seriesIds = new Set(progs.map((p) => p.seriesId));
    const booksRead = progs.filter((p) => p.series?.format === MangaFormat.Epub || p.series?.format === MangaFormat.Pdf).length;
    const comicsRead = progs.filter((p) => p.series && p.series.format !== MangaFormat.Epub && p.series.format !== MangaFormat.Pdf).length;
    return {
      booksRead,
      comicsRead,
      chaptersRead,
      pagesRead,
      wordsRead: 0,
      authorsRead: 0,
      reviews: ratings.filter((r) => Boolean(r.review)).length,
      ratings: ratings.filter((r) => r.hasBeenRated || r.rating > 0).length,
      totalHoursRead: Math.round((pagesRead * 0.5) / 60),
      percentReadPerLibrary: [],
      seriesRead: seriesIds.size,
    };
  }

  @Get('reading-counts')
  async readingCounts() {
    return [];
  }

  @Get('reading-history')
  async readingHistory(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rows = await this.historyRepo.find({ where: { appUserId: req.user!.userId }, order: { dateUtc: 'DESC' }, take: 90 });
    const items = rows.map((r) => ({
      sessionDataIds: [],
      id: r.id,
      isGeneratedSession: true,
      sessionId: r.id,
      startTimeUtc: r.dateUtc,
      endTimeUtc: r.dateUtc,
      localDate: r.dateUtc,
      seriesId: Number(r.data?.seriesId ?? 0),
      seriesName: String(r.data?.seriesName ?? ''),
      seriesFormat: Number(r.data?.seriesFormat ?? MangaFormat.Unknown),
      chapters: Array.isArray(r.data?.chapters) ? r.data.chapters : [],
      libraryId: Number(r.data?.libraryId ?? 0),
      libraryName: String(r.data?.libraryName ?? ''),
      pagesRead: Number(r.data?.pagesRead ?? 0),
      wordsRead: Number(r.data?.wordsRead ?? 0),
      durationSeconds: Number(r.data?.durationSeconds ?? 0),
      totalPages: Number(r.data?.totalPages ?? 0),
    }));
    return paginateArray(res, items, pageNumber, pageSize);
  }

  @Get('reading-history/series/:seriesId')
  async readingHistorySeries(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return paginateArray(res, [], pageNumber, pageSize);
  }

  @Get('server/count/manga-format')
  @RequireRoles(PolicyConstants.AdminRole)
  async countByFormat() {
    const rows = await this.seriesRepo.find({ select: { format: true } });
    const counts = new Map<number, number>();
    for (const r of rows) counts.set(r.format, (counts.get(r.format) ?? 0) + 1);
    return [...counts.entries()].map(([value, count]) => ({ value, count }));
  }

  @Get('server/count/publication-status')
  @RequireRoles(PolicyConstants.AdminRole)
  async countPubStatus() {
    const rows = await this.dataSource.query(
      `SELECT publicationStatus as value, COUNT(*) as count FROM "SeriesMetadata" GROUP BY publicationStatus`,
    );
    return rows.map((r: any) => ({ value: Number(r.value), count: Number(r.count) }));
  }

  @Get('server/file-breakdown')
  @RequireRoles(PolicyConstants.AdminRole)
  async fileBreakdown() {
    const files = await this.fileRepo.find({ select: { extension: true, bytes: true, format: true } });
    const map = new Map<string, { format: MangaFormat; totalSize: number; totalFiles: number }>();
    let totalFileSize = 0;
    for (const f of files) {
      const ext = (f.extension || 'unknown').toLowerCase();
      const cur = map.get(ext) ?? { format: f.format ?? MangaFormat.Unknown, totalSize: 0, totalFiles: 0 };
      cur.totalSize += f.bytes || 0;
      cur.totalFiles += 1;
      totalFileSize += f.bytes || 0;
      map.set(ext, cur);
    }
    return {
      fileBreakdown: [...map.entries()].map(([extension, v]) => ({ extension, ...v })),
      totalFileSize,
    };
  }

  @Get('server/file-extension')
  @RequireRoles(PolicyConstants.AdminRole)
  async fileExt() {
    const bd = await this.fileBreakdown();
    return bd.fileBreakdown.map((e) => ({ value: e.extension, count: e.totalFiles }));
  }
  @Get('avg-time-by-hour') avgTime() { return { dataSince: new Date().toISOString(), stats: [] }; }
  @Get('day-breakdown') dayBreakdown() { return []; }
  @Get('device/client-type') clientType() { return { records: [], totalCount: 0 }; }
  @Get('device/device-type') deviceType() { return []; }
  @Get('favorite-authors') favAuthors() { return []; }
  @Get('files-added-over-time') filesOverTime() { return []; }
  @Get('genre-breakdown') genreBreakdown() { return { data: [], total: 0, totalOptions: 0, missing: 0 }; }
  @Get('most-active-users') mostActive() { return []; }
  @Get('page-spread') pageSpread() { return { buckets: [], totalCount: 0 }; }
  @Get('pages-per-year') pagesPerYear() { return []; }
  @Get('popular-decades') popDecades() { return []; }
  @Get('popular-genres') popGenres() { return []; }
  @Get('popular-libraries') async popLibs() { return (await this.libraryRepo.find()).map((l) => ({ value: { id: l.id, name: l.name, type: l.type }, count: 0 })); }
  @Get('popular-people') popPeople() { return []; }
  @Get('popular-reading-list') popRl() { return []; }
  @Get('popular-series') popSeries() { return []; }
  @Get('popular-tags') popTags() { return []; }
  @Get('preferred-format') preferredFormat() { return []; }
  @Get('reading-activity') readingActivity() { return {}; }
  @Get('reading-pace') readingPace() { return { hoursRead: 0, pagesRead: 0, wordsRead: 0, booksRead: 0, comicsRead: 0, daysInRange: 0 }; }
  @Get('reads-by-month') readsByMonth() { return []; }
  @Get('tag-breakdown') tagBreakdown() { return { data: [], total: 0, totalOptions: 0, missing: 0 }; }
  @Get('total-reads') totalReads() { return 0; }
  @Get('user-read')
  async userRead(@Req() req: AuthenticatedRequest, @Query('userId') userId?: string) {
    const parsed = userId !== undefined ? Number(userId) : NaN;
    const targetId = req.user!.isAdmin && Number.isInteger(parsed) && parsed > 0 ? parsed : req.user!.userId;
    const progs = await this.progressRepo.find({ where: { appUserId: targetId } });
    const totalPagesRead = progs.reduce((s, p) => s + p.pagesRead, 0);
    return {
      totalPagesRead,
      totalWordsRead: 0,
      timeSpentReading: Math.round(totalPagesRead * 0.5),
      lastActiveUtc: new Date().toISOString(),
      avgHoursPerWeekSpentReading: 0,
    };
  }
  @Get('word-spread') wordSpread() { return { buckets: [], totalCount: 0 }; }
  @Get('words-per-year') wordsPerYear() { return []; }
}

@ApiTags('Theme')
@Controller('api/Theme')
export class ThemeController {
  constructor(@InjectRepository(SiteTheme) private readonly themeRepo: Repository<SiteTheme>) {}

  @Public()
  @Get()
  async getThemes() {
    return this.themeRepo.find({ order: { id: 'ASC' } });
  }

  @Get('browse') browse() { return []; }
  @Get('download-content') downloadContent() { return ''; }
  @Post('download-theme') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) downloadTheme() { return { ok: false, message: 'Custom theme download not configured' }; }
  @Post('upload-theme') @RequireRoles(PolicyConstants.AdminRole) @HttpCode(200) uploadTheme(@Body() body: { name: string }) {
    return this.themeRepo.save(
      this.themeRepo.create({
        name: body.name,
        normalizedName: normalizeSeriesName(body.name),
        provider: ThemeProvider.Custom,
      }),
    );
  }
  @Post('update-default')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateDefault(@Query('themeId') themeId: string) {
    await this.themeRepo.update({}, { isDefault: false });
    await this.themeRepo.update({ id: Number(themeId) }, { isDefault: true });
    return { ok: true };
  }
  @Delete() @RequireRoles(PolicyConstants.AdminRole) async remove(@Query('themeId') themeId: string) {
    await this.themeRepo.delete({ id: Number(themeId) });
    return { ok: true };
  }
}

@ApiTags('Email')
@Controller('api/Email')
export class EmailController {
  constructor(@InjectRepository(EmailHistory) private readonly repo: Repository<EmailHistory>) {}

  @Get('all')
  @RequireRoles(PolicyConstants.AdminRole)
  async getAll() {
    return this.repo.find({ order: { id: 'DESC' }, take: 200 });
  }
}

@ApiTags('Manage')
@Controller('api/Manage')
export class ManageController {
  constructor(@InjectRepository(Series) private readonly seriesRepo: Repository<Series>) {}

  @Get('matched-series-counts')
  @RequireRoles(PolicyConstants.AdminRole)
  async matchedCounts() {
    const total = await this.seriesRepo.count();
    return { total, matched: 0, blacklisted: 0, dontMatch: 0 };
  }

  @Post('series-metadata')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async seriesMetadata(
    @Res({ passthrough: true }) res: Response,
    @Query('pageNumber') pageNumber?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return paginateArray(res, [], pageNumber, pageSize);
  }
}
