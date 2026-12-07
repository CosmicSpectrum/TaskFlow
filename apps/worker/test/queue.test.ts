/** The worker's jobs on the real pg-boss queue: the shared AI limit and runs that never report. */
import { JOBS, intake, noopLogger, queue } from '@kb/core';
import { createTestDeps, testConfig } from '@kb/core/testing';
import { productChanges } from '@kb/db';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type JobServices, startJobs, watchFailedChanges } from '../src/jobs.ts';

let testDb: TestDatabase;
let jobQueue: queue.PgBossJobQueue;
const open: queue.PgBossJobQueue[] = [];

beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});
beforeEach(async () => {
  await resetDatabase(testDb.url);
});
afterEach(async () => {
  for (const instance of open.splice(0)) await instance.stop();
});

/** One attempt per `process-change`, so a run that fails is immediately the last one. */
function createQueue(expireInSeconds = 60): queue.PgBossJobQueue {
  const instance = new queue.PgBossJobQueue({
    databaseUrl: testDb.url,
    concurrency: 2,
    logger: noopLogger,
    policies: {
      ...queue.JOB_POLICIES,
      [JOBS.processChange]: {
        policy: 'exclusive',
        retryLimit: 0,
        expireInSeconds,
        deadLetter: queue.CHANGE_DEAD_LETTER_QUEUE,
      },
    },
  });
  open.push(instance);
  return instance;
}

const config = testConfig({ env: { WORKER_CONCURRENCY: '2', FEED_POLL_CRON: '0 0 1 1 *' } });
const createDeps = () => ({ ...createTestDeps({ db: testDb.db, config }), queue: jobQueue });

function services(overrides: Partial<JobServices>): JobServices {
  return {
    pollFeed: () => Promise.resolve({ inserted: [], skipped: [] }),
    processChange: () =>
      Promise.resolve({ status: 'no_impact', proposalIds: [], droppedDrafts: [] }),
    regenerateProposal: () => Promise.resolve({ proposalId: null }),
    extractLesson: () => Promise.resolve({ lessonId: null }),
    backfill: () =>
      Promise.resolve({
        chunksDeleted: 0,
        chunksCreated: 0,
        embedded: 0,
        failed: 0,
        embeddingSkipped: false,
        pending: 0,
      }),
    ...overrides,
  };
}

const submit = () =>
  intake.submitManualChange(createDeps(), { text: 'Boards can be archived.', author: 'Dana' });
const storedChange = async () => (await testDb.db.select().from(productChanges))[0];

/** Never settles: a run that hangs until the queue gives up on it. */
const hang = () => new Promise<never>(() => {});

describe('worker on pg-boss', () => {
  it('runs at most WORKER_CONCURRENCY AI jobs across all AI job types', async () => {
    jobQueue = createQueue();
    let running = 0;
    let most = 0;
    let finished = 0;
    let polls = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const aiJob = async () => {
      running += 1;
      most = Math.max(most, running);
      await gate;
      running -= 1;
      finished += 1;
    };
    await startJobs(
      createDeps(),
      services({
        processChange: async () => {
          await aiJob();
          return { status: 'no_impact', proposalIds: [], droppedDrafts: [] };
        },
        regenerateProposal: async () => {
          await aiJob();
          return { proposalId: null };
        },
        extractLesson: async () => {
          await aiJob();
          return { lessonId: null };
        },
        pollFeed: () => {
          polls += 1;
          return Promise.resolve({ inserted: [], skipped: [] });
        },
      }),
    );

    for (let i = 0; i < 2; i += 1) {
      const id = crypto.randomUUID();
      await jobQueue.enqueue(JOBS.processChange, { changeId: id });
      await jobQueue.enqueue(JOBS.regenerateProposal, { proposalId: id, requestedBy: 'Dana' });
      await jobQueue.enqueue(JOBS.extractLesson, { proposalId: id, kind: 'edited' });
    }
    await jobQueue.enqueue(JOBS.pollFeed, {});

    // The poll runs although both AI slots are taken.
    await vi.waitFor(() => expect([running, polls]).toEqual([2, 1]), { timeout: 10_000 });
    // Give the other job types time to fetch: they must wait.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(running).toBe(2);

    release();
    await vi.waitFor(() => expect(finished).toBe(6), { timeout: 15_000 });
    expect(most).toBe(2);
  });

  it('marks a change failed when its last attempt runs out of time', async () => {
    jobQueue = createQueue(1);
    await startJobs(createDeps(), services({ processChange: hang }));
    await watchFailedChanges(createDeps(), jobQueue);
    await submit();

    await vi.waitFor(async () => expect((await storedChange())?.status).toBe('failed'), {
      timeout: 20_000,
      interval: 250,
    });
    expect((await storedChange())?.error).toMatch(/^Processing did not finish: .+/);
  });

  it('marks a change failed after the worker stopped during its last attempt', async () => {
    jobQueue = createQueue();
    let started = false;
    await startJobs(
      createDeps(),
      services({
        processChange: () => {
          started = true;
          return hang();
        },
      }),
    );
    await submit();
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 10_000 });
    await jobQueue.stop();

    // The next worker picks the dead letter up.
    jobQueue = createQueue();
    await jobQueue.start();
    await watchFailedChanges(createDeps(), jobQueue);

    await vi.waitFor(async () => expect((await storedChange())?.status).toBe('failed'), {
      timeout: 15_000,
      interval: 250,
    });
    expect((await storedChange())?.error).toBe(
      'Processing did not finish: pg-boss shut down while active',
    );
  });
});
