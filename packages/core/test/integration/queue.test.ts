import { ensureDatabase, productChanges } from '@kb/db';
import { sql } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { noopLogger } from '../../src/deps.ts';
import { ingestFeedItems } from '../../src/intake/index.ts';
import {
  CHANGE_DEAD_LETTER_QUEUE,
  JOBS,
  JOB_POLICIES,
  type JobContext,
  PgBossJobQueue,
} from '../../src/queue/index.ts';
import { createTestDeps } from '../../src/testing/index.ts';

const CHANGE_ID = '6f1c2b4e-0d0a-4c39-9f1e-2a8c7f3b5d10';
const ITEM = {
  changeId: 'CHG-002',
  publishedAt: '2026-11-18',
  title: 'New: Automation Run History',
  changeType: 'new_feature' as const,
  plansAffected: ['Standard'],
  description: 'Every board now has an Automation Run History.',
};

let testDb: TestDatabase;
let queue: PgBossJobQueue;

beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});

// Same limits, but retry at once instead of waiting 30 s.
const { retryDelayMax: _, ...processChange } = JOB_POLICIES[JOBS.processChange];
const policies = {
  ...JOB_POLICIES,
  [JOBS.processChange]: { ...processChange, retryDelay: 0, retryBackoff: false },
};

beforeEach(async () => {
  await resetDatabase(testDb.url);
  queue = new PgBossJobQueue({
    databaseUrl: testDb.url,
    concurrency: 2,
    logger: noopLogger,
    policies,
  });
  await queue.start();
});
afterEach(async () => {
  await queue.stop();
});

async function jobCount(name: string): Promise<number> {
  const result = await testDb.db.execute(
    sql`SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${name}`,
  );
  return Number(result.rows[0]?.n);
}

const storedChanges = () => testDb.db.select().from(productChanges);

describe('PgBossJobQueue', () => {
  it('commits a change and its job together', async () => {
    const deps = { ...createTestDeps({ db: testDb.db }), queue };
    await ingestFeedItems(deps, [ITEM]);

    expect(await storedChanges()).toHaveLength(1);
    expect(await jobCount(JOBS.processChange)).toBe(1);
  });

  it('stores a change once, with one job, when two pollers insert it at the same time', async () => {
    const deps = { ...createTestDeps({ db: testDb.db }), queue };
    const results = await Promise.all([
      ingestFeedItems(deps, [ITEM]),
      ingestFeedItems(deps, [ITEM]),
    ]);

    expect(results.flatMap((r) => r.inserted)).toEqual(['CHG-002']);
    expect(await storedChanges()).toHaveLength(1);
    expect(await jobCount(JOBS.processChange)).toBe(1);
  });

  it('rolls the job back with the transaction that inserted it', async () => {
    await expect(
      testDb.db.transaction(async (tx) => {
        await tx.insert(productChanges).values({
          source: 'feed',
          externalId: 'CHG-002',
          description: ITEM.description,
          publishedAt: new Date(),
        });
        const id = await queue.enqueue(
          JOBS.processChange,
          { changeId: CHANGE_ID },
          { executor: tx },
        );
        expect(id).not.toBeNull();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    expect(await storedChanges()).toHaveLength(0);
    expect(await jobCount(JOBS.processChange)).toBe(0);
  });

  it('keeps one job per singleton key, and one waiting backfill behind a running one', async () => {
    expect(await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID })).not.toBeNull();
    expect(await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID })).toBeNull();

    let release = () => {};
    const running = new Promise<void>((resolve) => (release = resolve));
    let started = false;
    expect(await queue.enqueue(JOBS.backfillEmbeddings, {})).not.toBeNull();
    expect(await queue.enqueue(JOBS.backfillEmbeddings, {})).toBeNull();
    await queue.work(
      JOBS.backfillEmbeddings,
      async () => {
        started = true;
        await running;
      },
      { concurrency: 1 },
    );
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 10_000 });

    expect(await queue.enqueue(JOBS.backfillEmbeddings, {})).not.toBeNull();
    expect(await queue.enqueue(JOBS.backfillEmbeddings, {})).toBeNull();
    release();
  });

  it('retries a failing job, flags the last attempt and moves it to the dead letter queue', async () => {
    const attempts: Pick<JobContext, 'attempt' | 'isLastAttempt'>[] = [];
    await queue.work(JOBS.processChange, (_payload, { attempt, isLastAttempt }) => {
      attempts.push({ attempt, isLastAttempt });
      return Promise.reject(new Error('model down'));
    });
    await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID });

    await vi.waitFor(async () => expect(await jobCount(CHANGE_DEAD_LETTER_QUEUE)).toBe(1), {
      timeout: 25_000,
      interval: 250,
    });
    expect(attempts).toEqual([
      { attempt: 1, isLastAttempt: false },
      { attempt: 2, isLastAttempt: false },
      { attempt: 3, isLastAttempt: false },
      { attempt: 4, isLastAttempt: true },
    ]);
  });

  it('can try again after a failed start', async () => {
    const url = new URL(testDb.url);
    url.pathname = '/not_there_yet';
    const late = new PgBossJobQueue({
      databaseUrl: url.toString(),
      concurrency: 1,
      logger: noopLogger,
    });

    await expect(late.start()).rejects.toThrow();
    await ensureDatabase(url.toString());
    await late.start();
    await late.stop();
  });

  it('lets a producer-only instance enqueue for a worker', async () => {
    const producer = new PgBossJobQueue({
      databaseUrl: testDb.url,
      concurrency: 1,
      logger: noopLogger,
      policies,
      producerOnly: true,
    });
    await producer.start();
    const seen: string[] = [];
    await queue.work(JOBS.processChange, ({ changeId }) => {
      seen.push(changeId);
      return Promise.resolve();
    });
    await producer.enqueue(JOBS.processChange, { changeId: CHANGE_ID });

    await vi.waitFor(() => expect(seen).toEqual([CHANGE_ID]), { timeout: 10_000 });
    await producer.stop();
  });

  it('can be started and scheduled again, as on every worker restart', async () => {
    await queue.schedule(JOBS.pollFeed, '* * * * *', {});
    await queue.stop();
    await queue.start();
    await queue.schedule(JOBS.pollFeed, '*/5 * * * *', {});

    const schedules = await testDb.db.execute(sql`SELECT name, cron FROM pgboss.schedule`);
    expect(schedules.rows).toEqual([{ name: JOBS.pollFeed, cron: '*/5 * * * *' }]);
  });
});
