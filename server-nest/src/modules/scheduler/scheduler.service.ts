import { Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression, SchedulerRegistry } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { CronJob } from 'cron';
import { LessThan, Repository } from 'typeorm';
import { TaskSchedulerConstants } from '../../common/constants';
import { ServerSettingKey } from '../../common/enums';
import { AppUserAuthKey, ServerSetting } from '../../infrastructure/database/entities';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';
import { ScannerService } from '../scanner/scanner.service';

export const DYNAMIC_SCAN_JOB_NAME = 'dynamic.task-scan';

export function resolveTaskScanCron(raw?: string | null): string | null {
  const value = (raw ?? 'daily').trim();
  const lower = value.toLowerCase();
  if (!value || lower === 'daily') return CronExpression.EVERY_DAY_AT_2AM;
  if (lower === 'weekly') return '0 2 * * 0';
  if (lower === 'disabled') return null;
  return value;
}

@Injectable()
export class SchedulerService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulerService.name);
  private currentScanCron: string | null = null;

  constructor(
    @InjectRepository(AppUserAuthKey) private readonly authKeyRepo: Repository<AppUserAuthKey>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly jobQueue: JobQueueService,
    private readonly storage: StorageService,
    private readonly scanner: ScannerService,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  onModuleInit(): void {
    this.jobQueue.registerHandler('system.cleanup', async () => {
      await this.storage.clearDirectory(this.storage.tempDir);
      await this.jobQueue.cleanupOldCompleted(7);
      const pruned = await this.analytics.cleanupExpired();
      this.logger.log(
        `Scheduled cleanup finished (analytics pruned: daily=${pruned.dailyDeleted}, readerDay=${pruned.readerDeleted}, search=${pruned.searchDeleted})`,
      );
    });
    this.jobQueue.registerHandler('system.auth-key-expiration', async () => {
      const nowIso = new Date().toISOString();
      const expired = await this.authKeyRepo.find({
        where: { expiresAtUtc: LessThan(nowIso) },
      });
      if (expired.length > 0) {
        this.logger.log(`Found ${expired.length} expired auth keys`);
      }
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.reconcileScanSchedule();
  }

  getActiveScanCron(): string | null {
    return this.currentScanCron;
  }

  async reconcileScanSchedule(rawOverride?: string): Promise<string | null> {
    const raw =
      rawOverride !== undefined
        ? rawOverride
        : (await this.settingRepo.findOne({ where: { key: ServerSettingKey.TaskScan } }))?.value;
    const nextCron = resolveTaskScanCron(raw);

    if (this.schedulerRegistry.doesExist('cron', DYNAMIC_SCAN_JOB_NAME)) {
      try {
        this.schedulerRegistry.getCronJob(DYNAMIC_SCAN_JOB_NAME).stop();
      } catch {
        // ignore stop errors
      }
      this.schedulerRegistry.deleteCronJob(DYNAMIC_SCAN_JOB_NAME);
    }

    if (!nextCron) {
      this.currentScanCron = null;
      this.logger.log('Scheduled TaskScan disabled by server setting');
      return null;
    }

    const job = new CronJob(nextCron, () => {
      void this.triggerScheduledScan();
    });
    this.schedulerRegistry.addCronJob(DYNAMIC_SCAN_JOB_NAME, job);
    if (process.env.NODE_ENV !== 'test') {
      job.start();
    }
    this.currentScanCron = nextCron;
    this.logger.log(`Scheduled TaskScan reconciled (cron="${nextCron}")`);
    return nextCron;
  }

  async triggerScheduledScan(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.scanner.enqueueAllLibrariesScan(false);
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async scheduleDailyCleanup(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.jobQueue.enqueue(
      'system.cleanup',
      {},
      { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: TaskSchedulerConstants.CleanupTaskId },
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async scheduleAuthKeyCheck(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.jobQueue.enqueue(
      'system.auth-key-expiration',
      {},
      { queue: TaskSchedulerConstants.DefaultQueue, dedupKey: TaskSchedulerConstants.AuthKeyExpirationId },
    );
  }
}
