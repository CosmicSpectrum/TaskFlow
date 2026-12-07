import { PgBoss } from 'pg-boss';

import type { Logger } from '../deps.ts';
import {
  JOB_NAMES,
  type JobName,
  type JobPayload,
  defaultSingletonKey,
  parseJobPayload,
} from './jobs.ts';
import { toPgBossDb } from './pgboss-db.ts';
import { DEAD_LETTER_QUEUE, JOB_POLICIES, type JobPolicy } from './policies.ts';
import type { EnqueueOptions, JobHandler, JobQueue, WorkOptions } from './types.ts';

/** Below Docker's 10 s stop grace period: unfinished jobs are failed (and retried), not orphaned. */
const STOP_TIMEOUT_MS = 8_000;

export interface PgBossJobQueueOptions {
  databaseUrl: string;
  /** Default parallel jobs per job name (config WORKER_CONCURRENCY). */
  concurrency: number;
  logger: Logger;
  /** Overridden by tests to shorten retry delays. */
  policies?: Record<JobName, JobPolicy>;
}

/**
 * `JobQueue` on pg-boss (D5): jobs live in the `pgboss` schema of the application database, so they
 * can be inserted in the same transaction as the row they belong to. Call `start()` before anything
 * else, including `enqueue`.
 */
export class PgBossJobQueue implements JobQueue {
  readonly #boss: PgBoss;
  readonly #concurrency: number;
  readonly #logger: Logger;
  readonly #policies: Record<JobName, JobPolicy>;
  #started: Promise<void> | undefined;

  constructor(options: PgBossJobQueueOptions) {
    this.#boss = new PgBoss({ connectionString: options.databaseUrl });
    this.#concurrency = options.concurrency;
    this.#logger = options.logger;
    this.#policies = options.policies ?? JOB_POLICIES;
    // Background errors (lost connection, maintenance); without a listener they would crash.
    this.#boss.on('error', (error) => this.#logger.error({ err: error }, 'job queue error'));
  }

  start(): Promise<void> {
    this.#started ??= this.#startAndCreateQueues();
    return this.#started;
  }

  async #startAndCreateQueues(): Promise<void> {
    await this.#boss.start();
    await this.#boss.createQueue(DEAD_LETTER_QUEUE);
    for (const job of JOB_NAMES) {
      const { policy, ...settings } = this.#policies[job];
      await this.#boss.createQueue(job, { policy, ...settings });
      // createQueue leaves an existing queue as it is: apply changed retry settings.
      await this.#boss.updateQueue(job, settings);
    }
  }

  async stop(): Promise<void> {
    await this.#boss.stop({ graceful: true, timeout: STOP_TIMEOUT_MS });
    this.#started = undefined;
  }

  async enqueue<N extends JobName>(
    job: N,
    payload: JobPayload<N>,
    options: EnqueueOptions = {},
  ): Promise<string | null> {
    const data = parseJobPayload(job, payload);
    return this.#boss.send(job, data, {
      singletonKey: options.singletonKey ?? defaultSingletonKey(job, data),
      ...(options.startAfter && { startAfter: options.startAfter }),
      ...(options.executor && { db: toPgBossDb(options.executor) }),
    });
  }

  async work<N extends JobName>(
    job: N,
    handler: JobHandler<N>,
    options: WorkOptions = {},
  ): Promise<void> {
    await this.#boss.work<object, void, { includeMetadata: true; localConcurrency: number }>(
      job,
      { includeMetadata: true, localConcurrency: options.concurrency ?? this.#concurrency },
      // pg-boss hands over a batch; the default batch size is 1.
      async ([received]) => {
        if (!received) return;
        const context = {
          jobId: received.id,
          job,
          attempt: received.retryCount + 1,
          isLastAttempt: received.retryCount >= received.retryLimit,
        };
        try {
          await handler(parseJobPayload(job, received.data), context);
        } catch (error) {
          this.#logger.warn({ err: error, ...context }, 'job attempt failed');
          throw error;
        }
      },
    );
  }

  async schedule<N extends JobName>(job: N, cron: string, payload: JobPayload<N>): Promise<void> {
    await this.#boss.schedule(job, cron, parseJobPayload(job, payload));
  }
}
