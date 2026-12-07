import { type JobQueue, NotImplementedError } from '@kb/core';

const missing = (what: string) => () =>
  Promise.reject(new NotImplementedError(what, 'B3 (core/intake)'));

/**
 * Stand-in until B3's pg-boss `JobQueue` is merged; only `index.ts` uses it. It starts and stops
 * quietly so the api boots, and fails loudly instead of dropping a job.
 */
export const unavailableQueue: JobQueue = {
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  enqueue: missing('queue.enqueue'),
  work: missing('queue.work'),
  schedule: missing('queue.schedule'),
};
