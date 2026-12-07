import { seedArticles } from '@kb/db';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { JOBS, kb } from '../../src/index.ts';
import { type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import { insertProposal } from '../support/kb-fixtures.ts';

let testDb: TestDatabase;
let deps: TestDeps;

beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});
beforeEach(async () => {
  await resetDatabase(testDb.url);
  await seedArticles(testDb.db);
  deps = createTestDeps({ db: testDb.db });
});

const pendingProposal = () =>
  insertProposal(testDb.db, { articleId: 'kb-023', replace: [['250', '1,000']] });

const lessonJobs = () => deps.queue.jobsNamed(JOBS.extractLesson).map((j) => j.payload);

// learning-loop.feature "Rejections with a reason and edits queue lesson extraction, nothing else does".
describe('lesson extraction is queued', () => {
  it('for a rejection with a reason, not for one without', async () => {
    const withReason = await pendingProposal();
    await kb.rejectProposal(deps, withReason, { reviewer: 'Dana', reason: 'No limits in tips.' });
    const without = await insertProposal(testDb.db, {
      articleId: 'kb-024',
      replace: [['250', '1,000']],
    });
    await kb.rejectProposal(deps, without, { reviewer: 'Dana', reason: undefined });

    expect(lessonJobs()).toEqual([{ proposalId: withReason, kind: 'rejected' }]);
  });

  it('for edit-and-accept', async () => {
    const proposalId = await pendingProposal();
    const { proposed } = await kb.getProposal(deps, proposalId);

    await kb.acceptProposal(deps, proposalId, {
      reviewer: 'Dana',
      reason: undefined,
      edited: proposed!,
    });

    expect(lessonJobs()).toEqual([{ proposalId, kind: 'edited' }]);
  });

  it('not for an unchanged accept, even with a reason', async () => {
    await kb.acceptProposal(deps, await pendingProposal(), { reviewer: 'Dana', reason: 'good' });

    expect(lessonJobs()).toEqual([]);
  });
});

// proposals.feature "Only pending proposals are superseded by a correction".
describe('markSupersededForChange', () => {
  it('supersedes the pending proposals of that change only', async () => {
    const pending = await insertProposal(testDb.db, { articleId: 'kb-025' });
    const accepted = await insertProposal(testDb.db, { articleId: 'kb-024', status: 'accepted' });
    const rejected = await insertProposal(testDb.db, { articleId: 'kb-023', status: 'rejected' });
    const otherChange = await insertProposal(testDb.db, {
      change: 'CHG-003',
      articleId: 'kb-030',
    });
    const { change } = await kb.getProposal(deps, pending);

    expect(await kb.markSupersededForChange(testDb.db, change.id)).toBe(1);

    const statusOf = async (id: string) => (await kb.getProposal(deps, id)).status;
    expect(await statusOf(pending)).toBe('superseded');
    expect(await statusOf(accepted)).toBe('accepted');
    expect(await statusOf(rejected)).toBe('rejected');
    expect(await statusOf(otherChange)).toBe('pending');
  });
});
