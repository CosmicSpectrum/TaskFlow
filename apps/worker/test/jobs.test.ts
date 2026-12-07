import { JOBS, changes, intake } from '@kb/core';
import { InMemoryJobQueue, createFakeModelProvider, createTestDeps } from '@kb/core/testing';
import { productChanges } from '@kb/db';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  normalizedFor,
  routedModel,
  scriptChangeModels,
} from '../../../packages/core/test/support/change-fixtures.ts';
import { type JobServices, startJobs } from '../src/jobs.ts';

const PROPOSAL_ID = '6f1c2b4e-0d0a-4c39-9f1e-2a8c7f3b5d10';

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});
beforeEach(async () => {
  await resetDatabase(testDb.url);
});

function fakeServices() {
  return {
    pollFeed: vi.fn<JobServices['pollFeed']>().mockResolvedValue({ inserted: [], skipped: [] }),
    processChange: vi
      .fn<JobServices['processChange']>()
      .mockResolvedValue({ status: 'no_impact', proposalIds: [], droppedDrafts: [] }),
    regenerateProposal: vi
      .fn<JobServices['regenerateProposal']>()
      .mockResolvedValue({ proposalId: null }),
    extractLesson: vi.fn<JobServices['extractLesson']>().mockResolvedValue({ lessonId: null }),
    backfill: vi.fn<JobServices['backfill']>().mockResolvedValue({
      chunksDeleted: 0,
      chunksCreated: 0,
      embedded: 0,
      failed: 0,
      embeddingSkipped: false,
      pending: 0,
    }),
  };
}

const submit = (deps: ReturnType<typeof createTestDeps>) =>
  intake.submitManualChange(deps, { text: 'Boards can now be archived.', author: 'Dana' });

const storedChange = async () => (await testDb.db.select().from(productChanges))[0];

describe('worker jobs', () => {
  it('schedules the feed poll, backfills and runs each job with its function', async () => {
    const deps = createTestDeps({ db: testDb.db });
    const services = fakeServices();
    await startJobs(deps, services);

    expect(deps.queue.started).toBe(true);
    expect(deps.queue.schedules.get(JOBS.pollFeed)?.cron).toBe('* * * * *');

    const change = await submit(deps);
    await deps.queue.enqueue(JOBS.pollFeed, {});
    await deps.queue.enqueue(JOBS.regenerateProposal, {
      proposalId: PROPOSAL_ID,
      requestedBy: 'Dana',
    });
    await deps.queue.enqueue(JOBS.extractLesson, { proposalId: PROPOSAL_ID, kind: 'rejected' });
    await deps.queue.drain();

    expect(services.backfill).toHaveBeenCalledOnce();
    expect(services.pollFeed).toHaveBeenCalledOnce();
    expect(services.processChange).toHaveBeenCalledWith(expect.anything(), change.id);
    expect(services.regenerateProposal).toHaveBeenCalledWith(expect.anything(), PROPOSAL_ID);
    expect(services.extractLesson).toHaveBeenCalledWith(expect.anything(), {
      proposalId: PROPOSAL_ID,
      kind: 'rejected',
    });
  });

  it('runs a change through the real change graph', async () => {
    const models = scriptChangeModels({
      normalized: normalizedFor('CHG-001'),
      affected: {},
      plan: [],
    });
    const deps = createTestDeps({ db: testDb.db, models });
    await startJobs(deps);
    await submit(deps);
    await deps.queue.drain();

    expect(await storedChange()).toMatchObject({ status: 'no_impact', error: null });
  });

  it('marks a change failed, with the error, only on the last attempt', async () => {
    const models = createFakeModelProvider({
      chat: {
        normalize: routedModel('normalize', () => {
          throw new Error('model down');
        }),
      },
    });
    const queue = new InMemoryJobQueue({ retryLimit: 2 });
    const deps = createTestDeps({ db: testDb.db, models, queue });
    const statusBeforeAttempt: (string | undefined)[] = [];
    await startJobs(deps, {
      ...fakeServices(),
      processChange: async (jobDeps, changeId) => {
        statusBeforeAttempt.push((await storedChange())?.status);
        return changes.processChange(jobDeps, changeId);
      },
    });
    await submit(deps);
    await deps.queue.drain();

    // The real graph leaves the change `processing` between attempts.
    expect(statusBeforeAttempt).toEqual(['received', 'processing', 'processing']);
    expect(await storedChange()).toMatchObject({ status: 'failed', error: 'model down' });
  });

  it('retries the backfill when it throws', async () => {
    const deps = createTestDeps({ db: testDb.db, queue: new InMemoryJobQueue({ retryLimit: 1 }) });
    const services = fakeServices();
    services.backfill.mockRejectedValueOnce(new Error('rate limited'));
    await startJobs(deps, services);
    await deps.queue.drain();

    expect(services.backfill).toHaveBeenCalledTimes(2);
  });

  it('queues waiting changes when it starts with a key', async () => {
    await submit(createTestDeps({ db: testDb.db, llmConfigured: false }));

    const deps = createTestDeps({ db: testDb.db });
    const services = fakeServices();
    await startJobs(deps, services);
    await deps.queue.drain();

    expect(services.processChange).toHaveBeenCalledOnce();
  });

  it('without a key leaves AI jobs in the queue and still polls and backfills', async () => {
    const deps = createTestDeps({ db: testDb.db, llmConfigured: false });
    const services = fakeServices();
    await startJobs(deps, services);
    await deps.queue.enqueue(JOBS.pollFeed, {});
    await deps.queue.enqueue(JOBS.extractLesson, { proposalId: PROPOSAL_ID, kind: 'edited' });
    await deps.queue.drain();

    expect(services.pollFeed).toHaveBeenCalledOnce();
    expect(services.backfill).toHaveBeenCalledOnce();
    expect(services.extractLesson).not.toHaveBeenCalled();
    expect(deps.queue.jobsNamed(JOBS.extractLesson)[0]?.state).toBe('queued');
  });
});
