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
import { DEAD_LETTER_POLICY, DEAD_LETTER_QUEUE, JOB_POLICIES, type JobPolicy } from './policies.ts';
import type { EnqueueOptions, JobHandler, JobQueue, WorkOptions } from './types.ts';

/** Below Docker's 10 s stop grace period: unfinished jobs are failed (and retried), not orphaned. */
const STOP_TIMEOUT_MS = 8_000;

export interface PgBossJobQueueOptions {
  databaseUrl: string;
  /** Default parallel jobs per job name (config WORKER_CONCURRENCY). */
  concurrency: number;
  logger: Logger;
  /** For a process that only enqueues (the API): no maintenance or cron loops. */
  producerOnly?: boolean;
  /** Overridden by tests to shorten retry delays. */
  policies?: Record<JobName, JobPolicy>;
}

/** pg-boss stores an error as is, and wraps anything else (a timeout, a shutdown) in `value`. */
function failureReason(output: unknown): string {
  const { message, value } = (output ?? {}) as {
    message?: string;
    value?: string | { message?: string };
  };
  const wrapped = typeof value === 'string' ? value : value?.message;
  return message ?? wrapped ?? 'unknown reason';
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
    this.#boss = new PgBoss({
      connectionString: options.databaseUrl,
      ...(options.producerOnly && { supervise: false, schedule: false }),
    });
    this.#concurrency = options.concurrency;
    this.#logger = options.logger;
    this.#policies = options.policies ?? JOB_POLICIES;
    // Background errors (lost connection, maintenance); without a listener they would crash.
    this.#boss.on('error', (error) => this.#logger.error({ err: error }, 'job queue error'));
  }

  start(): Promise<void> {
    // A failed start is forgotten, so the next call tries again.
    this.#started ??= this.#startAndCreateQueues().catch((error: unknown) => {
      this.#started = undefined;
      throw error;
    });
    return this.#started;
  }

  async #startAndCreateQueues(): Promise<void> {
    await this.#boss.start();
    // Dead letter queues first: a queue can only point at one that exists.
    const deadLetters = new Set(
      Object.values(this.#policies).flatMap(({ deadLetter }) => deadLetter ?? []),
    );
    for (const name of deadLetters) await this.#boss.createQueue(name, DEAD_LETTER_POLICY);
    for (const job of JOB_NAMES) {
      const { policy, ...settings } = this.#policies[job];
      await this.#boss.createQueue(job, { policy, ...settings });
      // createQueue leaves an existing queue as it is: apply changed retry settings. The policy
      // (`exclusive`, `short`) cannot be updated: changing it needs a fresh database.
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

  /**
   * Consumes a job's own dead letter queue: every run that failed for good, including those no
   * handler could report (expired, crashed, stopped). pg-boss specific, so not part of `JobQueue`.
   */
  async workDeadLetters<N extends JobName>(
    job: N,
    handler: (payload: JobPayload<N>, reason: string) => Promise<void>,
  ): Promise<void> {
    const { deadLetter } = this.#policies[job];
    if (!deadLetter || deadLetter === DEAD_LETTER_QUEUE) {
      throw new Error(`${job} has no dead letter queue of its own`);
    }
    await this.#boss.work<object, void, { includeMetadata: true }>(
      deadLetter,
      { includeMetadata: true },
      async ([entry]) => {
        if (!entry) return;
        await handler(parseJobPayload(job, entry.data), failureReason(entry.sourceOutput));
      },
    );
  }

  async schedule<N extends JobName>(job: N, cron: string, payload: JobPayload<N>): Promise<void> {
    await this.#boss.schedule(job, cron, parseJobPayload(job, payload));
  }
}
