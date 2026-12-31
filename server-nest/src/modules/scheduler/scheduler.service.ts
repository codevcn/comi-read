import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { TaskSchedulerConstants } from '../../common/constants';
import { AppUserAuthKey } from '../../infrastructure/database/entities';
import { JobQueueService } from '../../infrastructure/queue/job-queue.service';
import { StorageService } from '../../infrastructure/storage/storage.service';
import { AnalyticsCollectorService } from '../analytics/analytics-collector.service';
import { ScannerService } from '../scanner/scanner.service';

@Injectable()
export class SchedulerService implements OnModuleInit {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(
    @InjectRepository(AppUserAuthKey) private readonly authKeyRepo: Repository<AppUserAuthKey>,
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

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async scheduleDailyScan(): Promise<void> {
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
