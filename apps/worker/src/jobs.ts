/** Which function runs for each job, and what the worker does at start-up (retries: ../README.md). */
import { type CoreDeps, JOBS, changes, indexing, intake, lessons, type queue } from '@kb/core';
import { productChanges } from '@kb/db';
import { and, eq, inArray } from '@kb/db/orm';
import pLimit from 'p-limit';

const MAX_ERROR_CHARS = 1000;

/** The core functions behind the jobs. Tests pass fakes. */
export interface JobServices {
  pollFeed: typeof intake.pollFeed;
  processChange: typeof changes.processChange;
  regenerateProposal: typeof changes.regenerateProposal;
  extractLesson: typeof lessons.extractLesson;
  backfill: typeof indexing.backfill;
}

const coreServices: JobServices = {
  pollFeed: intake.pollFeed,
  processChange: changes.processChange,
  regenerateProposal: changes.regenerateProposal,
  extractLesson: lessons.extractLesson,
  backfill: indexing.backfill,
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Only an unfinished change can fail: a stored result or an earlier error is left as it is. */
async function markChangeFailed(deps: CoreDeps, changeId: string, reason: string): Promise<void> {
  await deps.db
    .update(productChanges)
    .set({ status: 'failed', error: reason.slice(0, MAX_ERROR_CHARS) })
    .where(
      and(
        eq(productChanges.id, changeId),
        inArray(productChanges.status, ['received', 'processing']),
      ),
    );
}

async function registerHandlers(deps: CoreDeps, services: JobServices): Promise<void> {
  await deps.queue.work(
    JOBS.pollFeed,
    async () => {
      await services.pollFeed(deps);
    },
    { concurrency: 1 },
  );
  // A retryable embedding failure throws, so the queue retries with backoff.
  await deps.queue.work(
    JOBS.backfillEmbeddings,
    async () => {
      await services.backfill(deps);
    },
    { concurrency: 1 },
  );

  // Without a key the AI jobs are not consumed: they wait for a restart with one.
  if (!deps.models.configured) return;

  // One limit shared by the three AI jobs (C16): WORKER_CONCURRENCY is the worker's total, so it
  // also bounds the load on the model provider. A job fetched beyond it waits here.
  const llmSlot = pLimit(deps.config.WORKER_CONCURRENCY);

  await deps.queue.work(JOBS.processChange, ({ changeId }, { jobId, isLastAttempt }) =>
    llmSlot(async () => {
      const logger = deps.logger.child({ changeId, jobId });
      try {
        const { status } = await services.processChange({ ...deps, logger }, changeId);
        logger.info({ status }, 'product change processed');
      } catch (error) {
        // Earlier attempts leave the status alone: a retry follows.
        if (isLastAttempt) {
          await markChangeFailed(deps, changeId, errorMessage(error)).catch(
            // The dead letter handler marks it later; the job still fails with the original error.
            (markError: unknown) => {
              logger.error(
                { err: markError, processingError: errorMessage(error) },
                'could not mark the change failed',
              );
            },
          );
        }
        throw error;
      }
    }),
  );
  await deps.queue.work(JOBS.regenerateProposal, ({ proposalId, requestedBy }, { jobId }) =>
    llmSlot(async () => {
      const logger = deps.logger.child({ proposalId, jobId, requestedBy });
      await services.regenerateProposal({ ...deps, logger }, proposalId);
    }),
  );
  await deps.queue.work(JOBS.extractLesson, (payload, { jobId }) =>
    llmSlot(async () => {
      const logger = deps.logger.child({ proposalId: payload.proposalId, jobId });
      await services.extractLesson({ ...deps, logger }, payload);
    }),
  );
}

/**
 * Catches the `process-change` runs no handler could report: the last attempt expired, crashed or
 * was stopped. Needs no key, and needs the started pg-boss queue.
 */
export async function watchFailedChanges(
  deps: CoreDeps,
  jobQueue: Pick<queue.PgBossJobQueue, 'workDeadLetters'>,
): Promise<void> {
  await jobQueue.workDeadLetters(JOBS.processChange, async ({ changeId }, reason) => {
    await markChangeFailed(deps, changeId, `Processing did not finish: ${reason}`);
  });
}

export async function startJobs(
  deps: CoreDeps,
  services: JobServices = coreServices,
): Promise<void> {
  await deps.queue.start();
  await registerHandlers(deps, services);
  await deps.queue.schedule(JOBS.pollFeed, deps.config.FEED_POLL_CRON, {});
  // Start-up backfill as a job, so it gets the same retries: chunks the seeded articles and, with a
  // key, embeds whatever is missing (C1, D14).
  await deps.queue.enqueue(JOBS.backfillEmbeddings, {});
  const enqueued = await intake.enqueueWaitingChanges(deps);
  deps.logger.info(
    { llmConfigured: deps.models.configured, waitingChangesEnqueued: enqueued },
    'worker ready',
  );
}
