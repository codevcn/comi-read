import * as crypto from 'crypto';
import * as os from 'os';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, LessThanOrEqual, Repository } from 'typeorm';
import { TaskSchedulerConstants } from '../../common/constants';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { JobQueueItem } from '../database/entities';

export interface JobHandlerResult {
  status?: 'completed' | 'failed';
  outcome?: string | null;
  error?: string | null;
  result?: Record<string, unknown> | null;
}

export type JobHandler<TPayload = any> = (payload: TPayload, job: JobQueueItem) => Promise<void | JobHandlerResult>;

export type PayloadMerger<TPayload = any> = (existing: TPayload, incoming: TPayload) => TPayload;

export interface RegisterHandlerOptions<TPayload = any> {
  mergePayload?: PayloadMerger<TPayload>;
}

export interface EnqueueOptions<TPayload = any> {
  queue?: string;
  dedupKey?: string;
  runAtUtc?: Date;
  maxAttempts?: number;
  mergePayload?: PayloadMerger<TPayload>;
  beforeEnqueue?: (manager: EntityManager) => Promise<void>;
}

const LEASE_HEARTBEAT_MS = 15_000;
const LEASE_STALE_MS = 90_000;

function isLocalPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function safeParsePayload<T>(raw: string | null | undefined): T {
  try {
    return JSON.parse(raw || '{}') as T;
  } catch {
    return {} as T;
  }
}

/**
 * Durable SQLite-backed job queue with:
 *   - cross-process atomic lease claiming + heartbeat + stale recovery
 *   - deduplication / payload coalescing via dedupKey (preserving force/scope upgrades)
 *   - follow-up scheduling when a matching dedupKey arrives while a job is running
 *   - explicit business outcome persistence (completed vs failed + outcome + resultJson)
 *   - single-concurrency 'scan' queue semantics matching Kavita TaskScheduler
 *   - delayed scheduling and push-back (for folder watcher debounce)
 *   - bounded exponential retry on unexpected handler exceptions
 */
@Injectable()
export class JobQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobQueueService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private readonly mergers = new Map<string, PayloadMerger>();
  private readonly activeQueues = new Set<string>();
  private readonly workerId = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
  private pollTimer?: NodeJS.Timeout;
  private shuttingDown = false;
  private workersEnabled = true;

  constructor(
    @InjectRepository(JobQueueItem) private readonly jobRepo: Repository<JobQueueItem>,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {
    if (this.config && typeof this.config.queueWorkersEnabled === 'boolean') {
      this.workersEnabled = this.config.queueWorkersEnabled;
    }
  }

  getWorkerId(): string {
    return this.workerId;
  }

  setWorkersEnabled(enabled: boolean): void {
    this.workersEnabled = enabled;
  }

  registerHandler<TPayload = any>(
    jobType: string,
    handler: JobHandler<TPayload>,
    options?: RegisterHandlerOptions<TPayload>,
  ): void {
    this.handlers.set(jobType, handler);
    if (options?.mergePayload) {
      this.mergers.set(jobType, options.mergePayload);
    }
  }

  async onModuleInit(): Promise<void> {
    await this.recoverStaleRunningJobs(LEASE_STALE_MS, true);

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

  async recoverStaleRunningJobs(staleMs = LEASE_STALE_MS, checkLocalPids = false): Promise<number> {
    const nowIso = new Date().toISOString();
    const cutoffIso = new Date(Date.now() - staleMs).toISOString();
    const running = await this.jobRepo.find({ where: { status: 'running' } });
    const hostPrefix = `${os.hostname()}:`;
    let recovered = 0;

    for (const job of running) {
      let shouldRecover = !job.heartbeatAtUtc || job.heartbeatAtUtc <= cutoffIso;
      if (!shouldRecover && checkLocalPids && job.workerId?.startsWith(hostPrefix)) {
        const parts = job.workerId.split(':');
        const pid = Number(parts[1]);
        if (!isLocalPidAlive(pid)) {
          shouldRecover = true;
        }
      }
      if (!shouldRecover) continue;

      const res = await this.jobRepo.update(
        { id: job.id, status: 'running' },
        {
          status: 'queued',
          startedAtUtc: null,
          heartbeatAtUtc: null,
          workerId: null,
          updatedUtc: nowIso,
        },
      );
      if ((res.affected ?? 0) > 0) {
        recovered++;
        this.logger.warn(`Recovered stale running job #${job.id} (${job.jobType}) back to queued`);
      }
    }
    return recovered;
  }

  async enqueue<TPayload = Record<string, unknown>>(
    jobType: string,
    payload: TPayload,
    options: EnqueueOptions<TPayload> = {},
  ): Promise<JobQueueItem> {
    const queue = options.queue ?? TaskSchedulerConstants.DefaultQueue;
    const nowIso = new Date().toISOString();
    const runAtIso = (options.runAtUtc ?? new Date()).toISOString();
    const merger = options.mergePayload ?? this.mergers.get(jobType);

    const saved = await this.jobRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(JobQueueItem);
      if (options.beforeEnqueue) await options.beforeEnqueue(manager);

      if (options.dedupKey) {
        const existing = await repo
          .createQueryBuilder('j')
          .where('j.dedupKey = :dedupKey AND j.status IN (:...statuses)', {
            dedupKey: options.dedupKey,
            statuses: ['queued', 'running'],
          })
          .orderBy('j.id', 'DESC')
          .getOne();

        if (existing && existing.status === 'queued') {
          let dirty = false;
          if (merger) {
            const merged = merger(safeParsePayload<TPayload>(existing.payloadJson), payload);
            const mergedJson = JSON.stringify(merged ?? {});
            if (mergedJson !== existing.payloadJson) {
              existing.payloadJson = mergedJson;
              dirty = true;
            }
          }
          if (options.runAtUtc && options.runAtUtc.toISOString() > existing.runAtUtc) {
            existing.runAtUtc = options.runAtUtc.toISOString();
            dirty = true;
          }
          if (dirty) {
            existing.updatedUtc = nowIso;
            return repo.save(existing);
          }
          return existing;
        }

        if (existing && existing.status === 'running') {
          const basePayload = existing.pendingPayloadJson
            ? safeParsePayload<TPayload>(existing.pendingPayloadJson)
            : null;
          const nextPending = basePayload && merger
            ? merger(basePayload, payload)
            : payload;
          const nextPendingJson = JSON.stringify(nextPending ?? {});
          const upd = await repo.update(
            { id: existing.id, status: 'running' },
            { pendingPayloadJson: nextPendingJson, updatedUtc: nowIso },
          );
          if ((upd.affected ?? 0) > 0) {
            existing.pendingPayloadJson = nextPendingJson;
            existing.updatedUtc = nowIso;
            return existing;
          }
          // Job finished concurrently before we stamped pendingPayloadJson; fall through to insert new job
        }
      }

      const item = repo.create({
        queue,
        jobType,
        dedupKey: options.dedupKey ?? null,
        payloadJson: JSON.stringify(payload ?? {}),
        status: 'queued',
        attempts: 0,
        maxAttempts: options.maxAttempts ?? 1,
        outcome: null,
        resultJson: null,
        pendingPayloadJson: null,
        workerId: null,
        heartbeatAtUtc: null,
        runAtUtc: runAtIso,
        createdUtc: nowIso,
        updatedUtc: nowIso,
      });
      return repo.save(item);
    });

    if (
      saved.status === 'queued' &&
      this.workersEnabled &&
      !this.shuttingDown &&
      (!options.runAtUtc || options.runAtUtc.getTime() <= Date.now())
    ) {
      setImmediate(() => void this.tickQueue(queue));
    }
    return saved;
  }

  async isQueueBusy(queue: string): Promise<boolean> {
    const cutoffIso = new Date(Date.now() - LEASE_STALE_MS).toISOString();
    const rows: Array<{ cnt: number }> = await this.jobRepo.query(
      `SELECT COUNT(*) AS cnt FROM "JobQueueItem" WHERE "queue" = ? AND "status" = 'running' AND "heartbeatAtUtc" IS NOT NULL AND "heartbeatAtUtc" > ?`,
      [queue, cutoffIso],
    );
    return Number(rows[0]?.cnt ?? 0) > 0 || this.activeQueues.has(queue);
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

  /**
   * Attempt to claim and run at most one queued job from `queue`.
   * Exported as `processNextOnce` for deterministic multi-instance contention tests.
   */
  async processNextOnce(queue: string): Promise<boolean> {
    return this.tickQueue(queue);
  }

  private async tickQueue(queue: string): Promise<boolean> {
    if (this.shuttingDown || this.activeQueues.has(queue)) return false;

    await this.recoverStaleRunningJobs(LEASE_STALE_MS, false);

    const nowIso = new Date().toISOString();
    const staleCutoffIso = new Date(Date.now() - LEASE_STALE_MS).toISOString();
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
        { id: next.id, status: 'queued' },
        {
          status: 'failed',
          outcome: 'Failed',
          lastError: `No handler registered for jobType=${next.jobType}`,
          completedAtUtc: nowIso,
          updatedUtc: nowIso,
        },
      );
      return true;
    }

    // Atomic single-statement cross-process claim & single-concurrency queue lease
    await this.jobRepo.query(
      `UPDATE "JobQueueItem"
       SET "status" = 'running',
           "startedAtUtc" = ?,
           "heartbeatAtUtc" = ?,
           "workerId" = ?,
           "attempts" = "attempts" + 1,
           "updatedUtc" = ?
       WHERE "id" = ?
         AND "status" = 'queued'
         AND NOT EXISTS (
           SELECT 1 FROM "JobQueueItem" AS r
           WHERE r."queue" = ?
             AND r."status" = 'running'
             AND r."heartbeatAtUtc" IS NOT NULL
             AND r."heartbeatAtUtc" > ?
         )`,
      [nowIso, nowIso, this.workerId, nowIso, next.id, queue, staleCutoffIso],
    );

    const verify = await this.jobRepo.findOne({ where: { id: next.id } });
    if (!verify || verify.status !== 'running' || verify.workerId !== this.workerId) {
      return false;
    }

    this.activeQueues.add(queue);
    const heartbeatTimer = setInterval(() => {
      const hb = new Date().toISOString();
      void this.jobRepo
        .update(
          { id: next.id, status: 'running', workerId: this.workerId },
          { heartbeatAtUtc: hb, updatedUtc: hb },
        )
        .catch(() => undefined);
    }, LEASE_HEARTBEAT_MS);
    heartbeatTimer.unref();

    let followUpEnqueued = false;
    try {
      const payload = safeParsePayload<any>(verify.payloadJson);
      const handlerResult = await handler(payload, verify);
      const doneIso = new Date().toISOString();
      const finalStatus = handlerResult?.status === 'failed' ? 'failed' : 'completed';
      const finalOutcome = handlerResult?.outcome ?? (finalStatus === 'failed' ? 'Failed' : 'Completed');
      const finalError = finalStatus === 'failed' ? (handlerResult?.error ?? 'Job reported failure') : null;
      const resultJson = handlerResult?.result != null ? JSON.stringify(handlerResult.result) : null;

      followUpEnqueued = await this.finishJobAndEnqueueFollowUp(verify, {
        status: finalStatus,
        outcome: finalOutcome,
        lastError: finalError,
        resultJson,
        completedAtUtc: doneIso,
        updatedUtc: doneIso,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const doneIso = new Date().toISOString();
      const attempt = verify.attempts;
      if (attempt < verify.maxAttempts) {
        const backoffMs = Math.min(30_000, 1_000 * Math.pow(2, attempt));
        await this.jobRepo.update(
          { id: verify.id, workerId: this.workerId },
          {
            status: 'queued',
            lastError: msg,
            startedAtUtc: null,
            heartbeatAtUtc: null,
            workerId: null,
            runAtUtc: new Date(Date.now() + backoffMs).toISOString(),
            updatedUtc: doneIso,
          },
        );
        this.logger.warn(`Job #${verify.id} (${verify.jobType}) failed (attempt ${attempt}/${verify.maxAttempts}): ${msg}`);
      } else {
        followUpEnqueued = await this.finishJobAndEnqueueFollowUp(verify, {
          status: 'failed',
          outcome: 'Failed',
          lastError: msg,
          resultJson: null,
          completedAtUtc: doneIso,
          updatedUtc: doneIso,
        });
        this.logger.error(`Job #${verify.id} (${verify.jobType}) permanently failed: ${msg}`);
      }
    } finally {
      clearInterval(heartbeatTimer);
      this.activeQueues.delete(queue);
    }

    if (followUpEnqueued && this.workersEnabled && !this.shuttingDown) {
      setImmediate(() => void this.tickQueue(queue));
    }
    return true;
  }

  private async finishJobAndEnqueueFollowUp(
    job: JobQueueItem,
    patch: {
      status: 'completed' | 'failed';
      outcome: string;
      lastError: string | null;
      resultJson: string | null;
      completedAtUtc: string;
      updatedUtc: string;
    },
  ): Promise<boolean> {
    return this.jobRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(JobQueueItem);
      const current = await repo.findOne({ where: { id: job.id } });
      const pendingPayloadJson = current?.pendingPayloadJson ?? null;

      await repo.update(
        { id: job.id },
        {
          status: patch.status,
          outcome: patch.outcome,
          lastError: patch.lastError,
          resultJson: patch.resultJson,
          pendingPayloadJson: null,
          heartbeatAtUtc: null,
          workerId: null,
          completedAtUtc: patch.completedAtUtc,
          updatedUtc: patch.updatedUtc,
        },
      );

      if (pendingPayloadJson !== null) {
        const nowIso = new Date().toISOString();
        await repo.save(
          repo.create({
            queue: job.queue,
            jobType: job.jobType,
            dedupKey: job.dedupKey,
            payloadJson: pendingPayloadJson,
            status: 'queued',
            attempts: 0,
            maxAttempts: job.maxAttempts,
            outcome: null,
            resultJson: null,
            pendingPayloadJson: null,
            workerId: null,
            heartbeatAtUtc: null,
            runAtUtc: nowIso,
            createdUtc: nowIso,
            updatedUtc: nowIso,
          }),
        );
        return true;
      }
      return false;
    });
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
