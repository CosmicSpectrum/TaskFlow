import { LessonFeedbackKindSchema, PersonNameSchema, UuidSchema } from '@kb/shared';
import { z } from 'zod';

/**
 * Background jobs (D5): names, payload schemas and singleton keys. Payloads are validated with these
 * schemas on enqueue and again before a handler runs.
 */
export const JOB_PAYLOAD_SCHEMAS = {
  /** Scheduled (FEED_POLL_CRON): fetch new changelog items and ingest them (B3, D8). */
  'poll-feed': z.object({}),
  /** Run the change graph for one product change (B4 `processChange`). */
  'process-change': z.object({ changeId: UuidSchema }),
  /** Re-draft one outdated proposal against the article's latest version (C4, B4). */
  'regenerate-proposal': z.object({ proposalId: UuidSchema, requestedBy: PersonNameSchema }),
  /** Distill a rejection-with-reason or an edit-and-accept into a reviewer lesson (D10, B4). */
  'extract-lesson': z.object({ proposalId: UuidSchema, kind: LessonFeedbackKindSchema }),
  /** Create missing chunks and fill missing embeddings (C1, `indexing.backfill`). */
  'backfill-embeddings': z.object({}),
} as const;

export type JobName = keyof typeof JOB_PAYLOAD_SCHEMAS;
export const JOB_NAMES = Object.keys(JOB_PAYLOAD_SCHEMAS) as [JobName, ...JobName[]];
export type JobPayload<N extends JobName> = z.infer<(typeof JOB_PAYLOAD_SCHEMAS)[N]>;

/** Job name constants, to avoid string typos at call sites: `queue.enqueue(JOBS.processChange, …)`. */
export const JOBS = {
  pollFeed: 'poll-feed',
  processChange: 'process-change',
  regenerateProposal: 'regenerate-proposal',
  extractLesson: 'extract-lesson',
  backfillEmbeddings: 'backfill-embeddings',
} as const satisfies Record<string, JobName>;

/**
 * Default singleton key per job: at most one queued/active job per key (with the pg-boss queue
 * policy chosen by the implementation). Callers may override it in `EnqueueOptions`.
 */
export function defaultSingletonKey<N extends JobName>(job: N, payload: JobPayload<N>): string {
  const p = payload as Partial<{ changeId: string; proposalId: string; kind: string }>;
  switch (job) {
    case 'process-change':
      return `change:${p.changeId}`;
    case 'regenerate-proposal':
      return `regenerate:${p.proposalId}`;
    case 'extract-lesson':
      return `lesson:${p.proposalId}:${p.kind}`;
    default:
      return job;
  }
}

/** Validates a payload for `job`; throws a ZodError when invalid. */
export function parseJobPayload<N extends JobName>(job: N, payload: unknown): JobPayload<N> {
  return JOB_PAYLOAD_SCHEMAS[job].parse(payload) as JobPayload<N>;
}
