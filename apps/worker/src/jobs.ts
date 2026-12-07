/** Which function runs for each job, and what the worker does at start-up (retries: ../README.md). */
import { type CoreDeps, JOBS, changes, indexing, intake, lessons } from '@kb/core';
import { productChanges } from '@kb/db';
import { eq } from '@kb/db/orm';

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

async function markChangeFailed(deps: CoreDeps, changeId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await deps.db
    .update(productChanges)
    .set({ status: 'failed', error: message.slice(0, MAX_ERROR_CHARS) })
    .where(eq(productChanges.id, changeId));
}

async function registerHandlers(deps: CoreDeps, services: JobServices): Promise<void> {
  const { queue } = deps;

  await queue.work(
    JOBS.pollFeed,
    async () => {
      await services.pollFeed(deps);
    },
    { concurrency: 1 },
  );
  // A retryable embedding failure throws, so the queue retries with backoff.
  await queue.work(
    JOBS.backfillEmbeddings,
    async () => {
      await services.backfill(deps);
    },
    { concurrency: 1 },
  );

  // Without a key the AI jobs are not consumed: they wait for a restart with one.
  if (!deps.models.configured) return;

  await queue.work(JOBS.processChange, async ({ changeId }, { jobId, isLastAttempt }) => {
    const logger = deps.logger.child({ changeId, jobId });
    try {
      const { status } = await services.processChange({ ...deps, logger }, changeId);
      logger.info({ status }, 'product change processed');
    } catch (error) {
      // Earlier attempts leave the status alone: a retry follows.
      if (isLastAttempt) await markChangeFailed(deps, changeId, error);
      throw error;
    }
  });
  await queue.work(JOBS.regenerateProposal, async ({ proposalId, requestedBy }, { jobId }) => {
    const logger = deps.logger.child({ proposalId, jobId, requestedBy });
    await services.regenerateProposal({ ...deps, logger }, proposalId);
  });
  await queue.work(JOBS.extractLesson, async (payload, { jobId }) => {
    const logger = deps.logger.child({ proposalId: payload.proposalId, jobId });
    await services.extractLesson({ ...deps, logger }, payload);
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
