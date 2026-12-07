import type { DbExecutor } from '@kb/db';

import type { JobName, JobPayload } from './jobs.ts';

export interface EnqueueOptions {
  /**
   * At most one queued/active job per key (pg-boss `singletonKey`). Defaults to
   * `defaultSingletonKey(job, payload)`.
   */
  singletonKey?: string;
  /**
   * Insert the job through this executor, i.e. inside the caller's open Drizzle transaction, so a
   * change row and its `process-change` job commit or roll back together (D5, D8). Without it the job
   * is inserted on the queue's own connection.
   *
   * pg-boss implementation: pass `{ db: toPgBossDb(executor) }` in pg-boss `send` options; its
   * `IDatabase.executeSql(text, values)` then runs on the transaction (see `./pgboss-db.ts`).
   */
  executor?: DbExecutor;
  /** Delay the job until this time. */
  startAfter?: Date;
}

export interface JobContext {
  /** Queue-assigned job id. */
  jobId: string;
  job: JobName;
  /** 1 for the first run, 2 for the first retry, … (pg-boss: `retryCount + 1`). */
  attempt: number;
  /**
   * True when no retry follows if this attempt throws (pg-boss: `retryCount >= retryLimit`, which
   * needs `includeMetadata: true` in `work` options). Handlers record a permanent failure only then,
   * e.g. `process-change` sets the change to `failed`.
   */
  isLastAttempt: boolean;
}

/** Handles one job. Throwing marks the attempt failed; the queue retries with backoff (D5). */
export type JobHandler<N extends JobName> = (
  payload: JobPayload<N>,
  context: JobContext,
) => Promise<void>;

export interface WorkOptions {
  /** Jobs of this name processed in parallel by this process (default: config WORKER_CONCURRENCY). */
  concurrency?: number;
}

/**
 * The job queue behind the worker (D5). A small interface so pg-boss can be swapped for SQS or Kafka
 * at scale. Implementations: pg-boss (`core/queue`, B3) and `InMemoryJobQueue` (`@kb/core/testing`).
 *
 * Contract for implementations:
 * - `enqueue` validates the payload against `JOB_PAYLOAD_SCHEMAS[job]` and throws on invalid input.
 * - `enqueue` returns the job id, or `null` when an equivalent job (same singleton key) is already
 *   queued or active. Exception in pg-boss: `backfill-embeddings` collapses only into a job that is
 *   still waiting, so work written during a run is not missed (`./policies.ts`).
 * - With `executor`, the insert participates in that transaction (rolled back with it).
 * - Retries with backoff and a dead-letter for jobs that fail every retry. Handlers get `attempt` and
 *   `isLastAttempt` in `JobContext`; `process-change` sets the change to `failed` when an attempt
 *   with `isLastAttempt` throws, and leaves the status alone on earlier attempts (B3/B4).
 */
export interface JobQueue {
  /** Starts the queue (creates queues, begins polling for registered workers). Idempotent. */
  start(): Promise<void>;
  /** Stops polling and waits for in-flight jobs (graceful shutdown). */
  stop(): Promise<void>;
  enqueue<N extends JobName>(
    job: N,
    payload: JobPayload<N>,
    options?: EnqueueOptions,
  ): Promise<string | null>;
  /** Registers the handler for a job name (worker only). */
  work<N extends JobName>(job: N, handler: JobHandler<N>, options?: WorkOptions): Promise<void>;
  /** Runs `job` on a cron schedule (e.g. `poll-feed` every minute, FEED_POLL_CRON). Idempotent. */
  schedule<N extends JobName>(job: N, cron: string, payload: JobPayload<N>): Promise<void>;
}
