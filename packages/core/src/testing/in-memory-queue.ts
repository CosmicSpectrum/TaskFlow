import { randomUUID } from 'node:crypto';

import {
  type JobName,
  type JobPayload,
  defaultSingletonKey,
  parseJobPayload,
} from '../queue/jobs.ts';
import type { EnqueueOptions, JobHandler, JobQueue, WorkOptions } from '../queue/types.ts';

export type InMemoryJobState = 'queued' | 'active' | 'completed' | 'failed';

export interface InMemoryJob<N extends JobName = JobName> {
  id: string;
  job: N;
  payload: JobPayload<N>;
  singletonKey: string;
  state: InMemoryJobState;
  /** True when enqueued with an `executor` (the in-memory queue cannot join the transaction). */
  inTransaction: boolean;
  startAfter: Date | null;
  error: string | null;
}

/**
 * `JobQueue` for tests. Jobs are kept in memory and run only when you call `drain()`.
 *
 * - Singleton keys are honoured: enqueuing while an equivalent job is queued/active returns `null`.
 * - `executor` is recorded (`inTransaction`) but NOT transactional: the job stays even if the caller's
 *   transaction rolls back. Atomicity is covered by the pg-boss integration tests.
 * - `failNextEnqueue(error)` makes the next `enqueue` throw (e.g. "queuing a processing job fails").
 */
export class InMemoryJobQueue implements JobQueue {
  readonly jobs: InMemoryJob[] = [];
  readonly schedules = new Map<JobName, { cron: string; payload: unknown }>();
  readonly #handlers = new Map<JobName, JobHandler<JobName>>();
  #failNext: Error | null = null;
  started = false;

  start(): Promise<void> {
    this.started = true;
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.started = false;
    return Promise.resolve();
  }

  failNextEnqueue(error: Error = new Error('InMemoryJobQueue: enqueue failed')): void {
    this.#failNext = error;
  }

  enqueue<N extends JobName>(
    job: N,
    payload: JobPayload<N>,
    options: EnqueueOptions = {},
  ): Promise<string | null> {
    try {
      const parsed = parseJobPayload(job, payload);
      if (this.#failNext) {
        const error = this.#failNext;
        this.#failNext = null;
        throw error;
      }
      const singletonKey = options.singletonKey ?? defaultSingletonKey(job, parsed);
      const duplicate = this.jobs.some(
        (j) =>
          j.job === job &&
          j.singletonKey === singletonKey &&
          (j.state === 'queued' || j.state === 'active'),
      );
      if (duplicate) return Promise.resolve(null);
      const id = randomUUID();
      this.jobs.push({
        id,
        job,
        payload: parsed,
        singletonKey,
        state: 'queued',
        inTransaction: options.executor !== undefined,
        startAfter: options.startAfter ?? null,
        error: null,
      });
      return Promise.resolve(id);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  work<N extends JobName>(job: N, handler: JobHandler<N>, _options?: WorkOptions): Promise<void> {
    this.#handlers.set(job, handler);
    return Promise.resolve();
  }

  schedule<N extends JobName>(job: N, cron: string, payload: JobPayload<N>): Promise<void> {
    this.schedules.set(job, { cron, payload: parseJobPayload(job, payload) });
    return Promise.resolve();
  }

  /** Jobs with this name (any state), in enqueue order. */
  jobsNamed<N extends JobName>(job: N): InMemoryJob<N>[] {
    return this.jobs.filter((j): j is InMemoryJob<N> => j.job === job);
  }

  /**
   * Runs queued jobs that have a registered handler, including jobs enqueued by handlers, until none
   * are left (bounded by `maxJobs`). A throwing handler marks its job `failed` (no retries here).
   * Returns the number of jobs run.
   */
  async drain(options: { maxJobs?: number } = {}): Promise<number> {
    const maxJobs = options.maxJobs ?? 1000;
    let ran = 0;
    for (;;) {
      const next = this.jobs.find((j) => j.state === 'queued' && this.#handlers.has(j.job));
      if (!next || ran >= maxJobs) return ran;
      const handler = this.#handlers.get(next.job);
      next.state = 'active';
      ran += 1;
      try {
        await handler?.(next.payload, { jobId: next.id, job: next.job });
        next.state = 'completed';
      } catch (error) {
        next.state = 'failed';
        next.error = error instanceof Error ? error.message : String(error);
      }
    }
  }
}
