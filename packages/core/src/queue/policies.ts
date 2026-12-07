import type { Queue } from 'pg-boss';

import { JOBS, type JobName } from './jobs.ts';

/** Where jobs land after their final failure, kept for inspection (nothing consumes it). */
export const DEAD_LETTER_QUEUE = 'dead-letter';
/** `process-change` has its own, which the worker consumes to mark the change `failed`. */
export const CHANGE_DEAD_LETTER_QUEUE = 'process-change-dead-letter';

/** Retries of whatever consumes a dead letter queue (e.g. the database is briefly unreachable). */
export const DEAD_LETTER_POLICY = {
  retryLimit: 10,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
} as const;

export type JobPolicy = Pick<
  Queue,
  | 'policy'
  | 'retryLimit'
  | 'retryDelay'
  | 'retryBackoff'
  | 'retryDelayMax'
  | 'expireInSeconds'
  | 'deadLetter'
>;

/** Shared by the jobs that call a chat model: ~30 s, 1 min, 2 min apart (with jitter). */
const LLM_JOB = {
  /** One queued or active job per singleton key. */
  policy: 'exclusive',
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
  // The limit includes waiting for one of the worker's shared slots (apps/worker/README.md).
  expireInSeconds: 1800,
  deadLetter: DEAD_LETTER_QUEUE,
} as const satisfies JobPolicy;

/** Retry policy per job. What happens after the final failure: apps/worker/README.md. */
export const JOB_POLICIES: Record<JobName, JobPolicy> = {
  // No retries: the next scheduled poll is the retry.
  [JOBS.pollFeed]: { policy: 'exclusive', retryLimit: 0, expireInSeconds: 60 },
  [JOBS.processChange]: { ...LLM_JOB, deadLetter: CHANGE_DEAD_LETTER_QUEUE },
  [JOBS.regenerateProposal]: LLM_JOB,
  [JOBS.extractLesson]: LLM_JOB,
  [JOBS.backfillEmbeddings]: {
    // `short`: one WAITING job, even while one is running. A write that commits during a run must
    // still get its own run, or its chunks could stay without embeddings.
    policy: 'short',
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 600,
    expireInSeconds: 900,
    deadLetter: DEAD_LETTER_QUEUE,
  },
};
