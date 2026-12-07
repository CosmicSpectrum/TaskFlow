import { articleVersions, articles, proposals, seedArticles } from '@kb/db';
import { count, sql } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { JOBS, kb } from '../../src/index.ts';
import type { EnqueueOptions, JobName, JobPayload } from '../../src/queue/index.ts';
import { InMemoryJobQueue, type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import { chunksOf, currentVersion, ensureChange, insertProposal } from '../support/kb-fixtures.ts';

/**
 * Stands in for pg-boss: inserts a row through the caller's executor, so the test can see whether the
 * job commits and rolls back with the write.
 */
class TableQueue extends InMemoryJobQueue {
  /** Fails when this job is queued, after its row was inserted. */
  failOn: JobName | null = null;

  override async enqueue<N extends JobName>(
    job: N,
    payload: JobPayload<N>,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    await options?.executor?.execute(sql`INSERT INTO test_jobs (name) VALUES (${job})`);
    if (this.failOn === job) throw new Error('queue is down');
    return super.enqueue(job, payload, options);
  }
}

let testDb: TestDatabase;
let deps: TestDeps;
let queue: TableQueue;

beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});
beforeEach(async () => {
  await resetDatabase(testDb.url);
  await seedArticles(testDb.db);
  await testDb.db.execute(sql`DROP TABLE IF EXISTS test_jobs`);
  await testDb.db.execute(sql`CREATE TABLE test_jobs (name text NOT NULL)`);
  queue = new TableQueue();
  deps = createTestDeps({ db: testDb.db, queue });
});

async function editRequest(articleId: string, bodyMd: string, author = 'Noa') {
  const version = await currentVersion(testDb.db, articleId);
  const { title, category, tags } = version;
  return { baseVersionId: version.id, author, note: undefined, title, category, tags, bodyMd };
}

async function storedJobs(): Promise<string[]> {
  const { rows } = await testDb.db.execute<{ name: string }>(sql`SELECT name FROM test_jobs`);
  return rows.map((r) => r.name);
}

async function rowCounts() {
  const [a] = await testDb.db.select({ n: count() }).from(articles);
  const [v] = await testDb.db.select({ n: count() }).from(articleVersions);
  return { articles: a?.n, versions: v?.n };
}

describe('manual writes', () => {
  it('stores unembedded chunks and queues the backfill, without calling the embedding API', async () => {
    const article = await kb.editArticle(
      deps,
      'kb-006',
      await editRequest('kb-006', 'New body about labels.'),
    );

    expect(article).toMatchObject({ source: 'manual', author: 'Noa', note: null });
    const chunks = await chunksOf(testDb.db, 'kb-006');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      versionId: article.currentVersion.id,
      content: 'New body about labels.',
      embedding: null,
    });
    expect(await storedJobs()).toEqual([JOBS.backfillEmbeddings]);
    expect(deps.models.embeddingModel.calls).toEqual([]);
  });

  it('rolls the version back when the job cannot be queued, and the job with it', async () => {
    queue.failOn = JOBS.backfillEmbeddings;

    await expect(
      kb.editArticle(deps, 'kb-006', await editRequest('kb-006', 'Never saved.')),
    ).rejects.toThrow('queue is down');

    expect((await currentVersion(testDb.db, 'kb-006')).versionNo).toBe(1);
    expect(await rowCounts()).toEqual({ articles: 30, versions: 30 });
    expect(await chunksOf(testDb.db, 'kb-006')).toEqual([]);
    expect(await storedJobs()).toEqual([]);
  });

  it('lets one of two concurrent edits win and refuses the other as outdated', async () => {
    const request = await editRequest('kb-006', 'First.');

    const results = await Promise.allSettled([
      kb.editArticle(deps, 'kb-006', request),
      kb.editArticle(deps, 'kb-006', { ...request, bodyMd: 'Second.' }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost?.reason).toBeInstanceOf(kb.OutdatedError);
    expect((await currentVersion(testDb.db, 'kb-006')).versionNo).toBe(2);
  });

  it('keeps an edited archived article archived, with no chunks', async () => {
    const base = await currentVersion(testDb.db, 'kb-009');
    await kb.archiveArticle(deps, 'kb-009', {
      baseVersionId: base.id,
      author: 'Noa',
      note: 'stale',
    });

    const edited = await kb.editArticle(deps, 'kb-009', await editRequest('kb-009', 'Fixed typo.'));

    expect(edited).toMatchObject({ status: 'archived', currentVersion: { versionNo: 3 } });
    expect(await chunksOf(testDb.db, 'kb-009')).toEqual([]);
  });

  it('refuses archive and rollback based on an old version', async () => {
    const old = await currentVersion(testDb.db, 'kb-006');
    await kb.editArticle(deps, 'kb-006', await editRequest('kb-006', 'Newer.'));
    const request = { baseVersionId: old.id, author: 'Dana', note: undefined };

    await expect(kb.archiveArticle(deps, 'kb-006', request)).rejects.toThrow(kb.OutdatedError);
    await expect(
      kb.rollbackArticle(deps, 'kb-006', { ...request, toVersionId: old.id }),
    ).rejects.toThrow(kb.OutdatedError);
  });

  it('reports an unknown article, and a rollback target of another article, as not found', async () => {
    const own = await currentVersion(testDb.db, 'kb-006');
    const other = await currentVersion(testDb.db, 'kb-007');

    await expect(
      kb.editArticle(deps, 'kb-999', await editRequest('kb-006', 'x')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'article' });
    await expect(
      kb.rollbackArticle(deps, 'kb-006', {
        baseVersionId: own.id,
        toVersionId: other.id,
        author: 'Dana',
        note: undefined,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', entity: 'version' });
    expect((await currentVersion(testDb.db, 'kb-006')).versionNo).toBe(1);
  });
});

describe('the article lock', () => {
  it('does not block a proposal that references the article by foreign key', async () => {
    const base = await currentVersion(testDb.db, 'kb-006');
    const changeId = await ensureChange(testDb.db, 'CHG-001');

    await testDb.db.transaction(async (writer) => {
      await kb.lockArticleForWrite(writer, 'kb-006', base.id);
      // A second connection, as the change graph has, while the write holds its lock.
      await testDb.db.transaction(async (other) => {
        await other.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await other.insert(proposals).values({
          changeId,
          type: 'update',
          articleId: 'kb-006',
          baseVersionId: base.id,
          rationale: 'inserted during a write',
        });
      });
    });

    expect((await kb.getArticle(deps, 'kb-006')).pendingProposals).toBe(1);
  });
});

describe('lesson jobs', () => {
  const proposal = () =>
    insertProposal(testDb.db, { articleId: 'kb-023', replace: [['250', '1,000']] });

  async function editAndAccept(proposalId: string) {
    const { proposed } = await kb.getProposal(deps, proposalId);
    return kb.acceptProposal(deps, proposalId, {
      reviewer: 'Dana',
      reason: undefined,
      edited: proposed!,
    });
  }

  it("are queued inside the review's transaction", async () => {
    const rejected = await proposal();
    await kb.rejectProposal(deps, rejected, { reviewer: 'Dana', reason: 'no' });
    expect(await storedJobs()).toEqual([JOBS.extractLesson]);

    await editAndAccept(await proposal());

    expect(await storedJobs()).toEqual([
      JOBS.extractLesson,
      JOBS.backfillEmbeddings,
      JOBS.extractLesson,
    ]);
  });

  it('roll a rejection back when they cannot be queued', async () => {
    const proposalId = await proposal();
    queue.failOn = JOBS.extractLesson;

    await expect(
      kb.rejectProposal(deps, proposalId, { reviewer: 'Dana', reason: 'no' }),
    ).rejects.toThrow('queue is down');

    expect(await kb.getProposal(deps, proposalId)).toMatchObject({
      status: 'pending',
      reviewer: null,
    });
    expect(await storedJobs()).toEqual([]);
  });

  it('roll an edit-and-accept back when they cannot be queued', async () => {
    const proposalId = await proposal();
    queue.failOn = JOBS.extractLesson;

    await expect(editAndAccept(proposalId)).rejects.toThrow('queue is down');

    expect((await kb.getProposal(deps, proposalId)).status).toBe('pending');
    expect((await currentVersion(testDb.db, 'kb-023')).versionNo).toBe(1);
    expect(await storedJobs()).toEqual([]);
  });
});

describe('article ids past 999', () => {
  it('are listed in numeric order', async () => {
    await testDb.db.execute(sql`SELECT setval('article_id_seq', 998)`);
    for (const title of ['First', 'Second']) {
      const proposalId = await insertProposal(testDb.db, {
        type: 'create',
        content: { title, category: 'Boards', tags: [], bodyMd: 'Body.' },
      });
      await kb.acceptProposal(deps, proposalId, { reviewer: 'Dana', reason: undefined });
    }

    const { items } = await kb.listArticles(deps, { page: 1, pageSize: 100 });

    expect(items.slice(-3).map((a) => a.id)).toEqual(['kb-030', 'kb-999', 'kb-1000']);
  });
});

describe('accepting a proposal', () => {
  const newArticle = {
    title: 'Automation Run History',
    category: 'Automations' as const,
    tags: [],
    bodyMd: 'Open Automate > Run history.',
  };

  it('leaves nothing behind when publishing fails: the proposal stays pending', async () => {
    const proposalId = await insertProposal(testDb.db, { type: 'create', content: newArticle });
    queue.failOn = JOBS.backfillEmbeddings;

    await expect(
      kb.acceptProposal(deps, proposalId, { reviewer: 'Dana', reason: undefined }),
    ).rejects.toThrow('queue is down');

    expect(await kb.getProposal(deps, proposalId)).toMatchObject({
      status: 'pending',
      article: null,
    });
    expect(await rowCounts()).toEqual({ articles: 30, versions: 30 });
  });

  it('publishes once when the same proposal is accepted twice at the same time', async () => {
    const proposalId = await insertProposal(testDb.db, { type: 'create', content: newArticle });

    const results = await Promise.allSettled([
      kb.acceptProposal(deps, proposalId, { reviewer: 'Dana', reason: undefined }),
      kb.acceptProposal(deps, proposalId, { reviewer: 'Noa', reason: undefined }),
    ]);

    const lost = results.filter((r) => r.status === 'rejected');
    expect(lost).toHaveLength(1);
    expect(lost[0]?.reason).toBeInstanceOf(kb.NotPendingError);
    expect(await rowCounts()).toEqual({ articles: 31, versions: 31 });
  });

  it('lets one of two proposals on the same base win; the other stays pending and outdated', async () => {
    const first = await insertProposal(testDb.db, {
      change: 'CHG-004',
      articleId: 'kb-030',
      replace: [['250 actions', '1,500 actions']],
    });
    const second = await insertProposal(testDb.db, {
      change: 'CHG-003',
      articleId: 'kb-030',
      replace: [['Classic Gantt view', 'Timeline view']],
    });

    const results = await Promise.allSettled([
      kb.acceptProposal(deps, first, { reviewer: 'Dana', reason: undefined }),
      kb.acceptProposal(deps, second, { reviewer: 'Noa', reason: undefined }),
    ]);

    const lost = results.filter((r) => r.status === 'rejected');
    expect(lost).toHaveLength(1);
    expect(lost[0]?.reason).toBeInstanceOf(kb.OutdatedError);
    const { items } = await kb.listProposals(deps, { status: 'pending' });
    expect(items).toHaveLength(1);
    expect(items[0]?.isOutdated).toBe(true);
  });

  it("publishes the reviewer's content for a new article", async () => {
    const proposalId = await insertProposal(testDb.db, { type: 'create', content: newArticle });

    const accepted = await kb.acceptProposal(deps, proposalId, {
      reviewer: 'Dana',
      reason: 'clearer title',
      edited: { ...newArticle, title: 'Run history' },
    });

    expect(accepted).toMatchObject({
      article: { id: 'kb-031', title: 'Run history' },
      reviewerEdited: true,
      reviewReason: 'clearer title',
      currentVersion: { versionNo: 1 },
      isOutdated: false,
    });
    expect(await currentVersion(testDb.db, 'kb-031')).toMatchObject({ note: 'clearer title' });
  });

  it('refuses edited content on an archive proposal', async () => {
    const proposalId = await insertProposal(testDb.db, { type: 'archive', articleId: 'kb-009' });

    await expect(
      kb.acceptProposal(deps, proposalId, {
        reviewer: 'Dana',
        reason: undefined,
        edited: newArticle,
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { issues: [{ path: 'body.edited' }] },
    });

    expect((await kb.getProposal(deps, proposalId)).status).toBe('pending');
    expect((await currentVersion(testDb.db, 'kb-009')).versionNo).toBe(1);
  });
});
