import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThanOrEqual, Repository } from 'typeorm';
import { TaskSchedulerConstants } from '../../common/constants';
import { JobQueueItem } from '../database/entities';

export type JobHandler<TPayload = any> = (payload: TPayload, job: JobQueueItem) => Promise<void>;

export interface EnqueueOptions {
  queue?: string;
  dedupKey?: string;
  runAtUtc?: Date;
  maxAttempts?: number;
}

/**
 * Durable SQLite-backed job queue with:
 *   - restart recovery (stuck 'running' jobs reset to 'queued')
 *   - deduplication / coalescing via dedupKey
 *   - single-concurrency 'scan' queue semantics matching Kavita TaskScheduler
 *   - delayed scheduling and push-back (for folder watcher debounce)
 *   - bounded exponential retry
 */
@Injectable()
export class JobQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobQueueService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private readonly activeQueues = new Set<string>();
  private pollTimer?: NodeJS.Timeout;
  private shuttingDown = false;
  private workersEnabled = true;

  constructor(
    @InjectRepository(JobQueueItem) private readonly jobRepo: Repository<JobQueueItem>,
  ) {}

  setWorkersEnabled(enabled: boolean): void {
    this.workersEnabled = enabled;
  }

  registerHandler<TPayload = any>(jobType: string, handler: JobHandler<TPayload>): void {
    this.handlers.set(jobType, handler);
  }

  async onModuleInit(): Promise<void> {
    // Recover any interrupted jobs from a previous process crash/restart
    await this.jobRepo
      .createQueryBuilder()
      .update(JobQueueItem)
      .set({ status: 'queued', startedAtUtc: null, updatedUtc: new Date().toISOString() })
      .where('status = :status', { status: 'running' })
      .execute();

    this.pollTimer = setInterval(() => {
      if (this.workersEnabled && !this.shuttingDown) {
        void this.tick();
      }
    }, 500);
    this.pollTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    // Wait briefly for active jobs to finish gracefully
    const deadline = Date.now() + 5_000;
    while (this.activeQueues.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async enqueue<TPayload = Record<string, unknown>>(
    jobType: string,
    payload: TPayload,
    options: EnqueueOptions = {},
  ): Promise<JobQueueItem> {
    const queue = options.queue ?? TaskSchedulerConstants.DefaultQueue;
    const nowIso = new Date().toISOString();
    const runAtIso = (options.runAtUtc ?? new Date()).toISOString();

    if (options.dedupKey) {
      const existing = await this.jobRepo.findOne({
        where: {
          dedupKey: options.dedupKey,
          status: In(['queued', 'running']),
        },
        order: { id: 'DESC' },
      });
      if (existing) {
        // Coalesce: if queued & requested runAt is later (debounce push-back), move it; otherwise keep existing
        if (existing.status === 'queued' && options.runAtUtc && options.runAtUtc.toISOString() > existing.runAtUtc) {
          existing.runAtUtc = options.runAtUtc.toISOString();
          existing.updatedUtc = nowIso;
          return this.jobRepo.save(existing);
        }
        return existing;
      }
    }

    const item = this.jobRepo.create({
      queue,
      jobType,
      dedupKey: options.dedupKey ?? null,
      payloadJson: JSON.stringify(payload ?? {}),
      status: 'queued',
      attempts: 0,
      maxAttempts: options.maxAttempts ?? 1,
      runAtUtc: runAtIso,
      createdUtc: nowIso,
      updatedUtc: nowIso,
    });
    const saved = await this.jobRepo.save(item);
    if (this.workersEnabled && !this.shuttingDown && (!options.runAtUtc || options.runAtUtc.getTime() <= Date.now())) {
      setImmediate(() => void this.tickQueue(queue));
    }
    return saved;
  }

  async isQueueBusy(queue: string): Promise<boolean> {
    const count = await this.jobRepo.count({
      where: { queue, status: 'running' },
    });
    return count > 0 || this.activeQueues.has(queue);
  }

  async listJobs(status?: string, limit = 100): Promise<JobQueueItem[]> {
    return this.jobRepo.find({
      where: status ? { status } : undefined,
      order: { id: 'DESC' },
      take: Math.min(Math.max(limit, 1), 500),
    });
  }

  async getJob(id: number): Promise<JobQueueItem | null> {
    return this.jobRepo.findOne({ where: { id } });
  }

  async cancelJob(id: number): Promise<boolean> {
    const res = await this.jobRepo.update(
      { id, status: 'queued' },
      { status: 'cancelled', updatedUtc: new Date().toISOString() },
    );
    return (res.affected ?? 0) > 0;
  }

  async tick(): Promise<void> {
    await this.tickQueue(TaskSchedulerConstants.ScanQueue);
    await this.tickQueue(TaskSchedulerConstants.DefaultQueue);
  }

  async drainQueueForTests(queue?: string): Promise<void> {
    const queues = queue ? [queue] : [TaskSchedulerConstants.ScanQueue, TaskSchedulerConstants.DefaultQueue];
    for (let i = 0; i < 100; i++) {
      let ran = false;
      for (const q of queues) {
        const processed = await this.tickQueue(q);
        if (processed) ran = true;
      }
      if (!ran) break;
    }
  }

  private async tickQueue(queue: string): Promise<boolean> {
    if (this.shuttingDown || this.activeQueues.has(queue)) return false;

    const nowIso = new Date().toISOString();
    const next = await this.jobRepo.findOne({
      where: {
        queue,
        status: 'queued',
        runAtUtc: LessThanOrEqual(nowIso),
      },
      order: { runAtUtc: 'ASC', id: 'ASC' },
    });
    if (!next) return false;

    const handler = this.handlers.get(next.jobType);
    if (!handler) {
      await this.jobRepo.update(
        { id: next.id },
        {
          status: 'failed',
          lastError: `No handler registered for jobType=${next.jobType}`,
          updatedUtc: nowIso,
        },
      );
      return true;
    }

    // Optimistic claim
    const claimed = await this.jobRepo.update(
      { id: next.id, status: 'queued' },
      {
        status: 'running',
        startedAtUtc: nowIso,
        attempts: next.attempts + 1,
        updatedUtc: nowIso,
      },
    );
    if ((claimed.affected ?? 0) === 0) return false;

    this.activeQueues.add(queue);
    try {
      const payload = JSON.parse(next.payloadJson || '{}');
      await handler(payload, next);
      await this.jobRepo.update(
        { id: next.id },
        {
          status: 'completed',
          completedAtUtc: new Date().toISOString(),
          lastError: null,
          updatedUtc: new Date().toISOString(),
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const attempt = next.attempts + 1;
      if (attempt < next.maxAttempts) {
        const backoffMs = Math.min(30_000, 1_000 * Math.pow(2, attempt));
        await this.jobRepo.update(
          { id: next.id },
          {
            status: 'queued',
            lastError: msg,
            runAtUtc: new Date(Date.now() + backoffMs).toISOString(),
            updatedUtc: new Date().toISOString(),
          },
        );
        this.logger.warn(`Job #${next.id} (${next.jobType}) failed (attempt ${attempt}/${next.maxAttempts}): ${msg}`);
      } else {
        await this.jobRepo.update(
          { id: next.id },
          {
            status: 'failed',
            lastError: msg,
            completedAtUtc: new Date().toISOString(),
            updatedUtc: new Date().toISOString(),
          },
        );
        this.logger.error(`Job #${next.id} (${next.jobType}) permanently failed: ${msg}`);
      }
    } finally {
      this.activeQueues.delete(queue);
    }
    return true;
  }

  async cleanupOldCompleted(retentionDays = 7): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    const res = await this.jobRepo
      .createQueryBuilder()
      .delete()
      .from(JobQueueItem)
      .where('status IN (:...statuses) AND updatedUtc < :cutoff', {
        statuses: ['completed', 'cancelled', 'failed'],
        cutoff,
      })
      .execute();
    return res.affected ?? 0;
  }
}
