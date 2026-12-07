import {
  lessonSources,
  productChanges,
  proposalLessons,
  proposals,
  reviewLessons,
  seedArticles,
} from '@kb/db';
import { eq } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import {
  ArticleDetailSchema,
  ArticleListResponseSchema,
  ArticleVersionsResponseSchema,
  ChangeListResponseSchema,
  LessonSchema,
  ListArticlesQuerySchema,
  ProposalListResponseSchema,
  ProposalSchema,
} from '@kb/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { kb } from '../../src/index.ts';
import { type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import { currentVersion, ensureChange, insertProposal } from '../support/kb-fixtures.ts';

// One shared state: kb-009 archived, two pending proposals (CHG-001, CHG-004) and one lesson.
let testDb: TestDatabase;
let deps: TestDeps;
let chg001 = '';
let chg004 = '';
let proposalId = '';
let lessonId = '';

beforeAll(async () => {
  testDb = await startTestDatabase();
  await seedArticles(testDb.db);
  deps = createTestDeps({ db: testDb.db });

  const base = await currentVersion(testDb.db, 'kb-009');
  await kb.archiveArticle(deps, 'kb-009', {
    baseVersionId: base.id,
    author: 'Noa',
    note: undefined,
  });

  proposalId = await insertProposal(testDb.db, {
    articleId: 'kb-024',
    replace: [['250 actions', '1,000 actions']],
  });
  await insertProposal(testDb.db, { change: 'CHG-004', articleId: 'kb-024' });
  chg001 = await ensureChange(testDb.db, 'CHG-001');
  chg004 = await ensureChange(testDb.db, 'CHG-004');
  await testDb.db
    .update(productChanges)
    .set({ supersedesChangeId: chg001, publishedAt: new Date('2026-11-19T00:00:00Z') })
    .where(eq(productChanges.id, chg004));

  const [lesson] = await testDb.db
    .insert(reviewLessons)
    .values({ rule: 'Do not repeat plan limits.', scope: ['update'] })
    .returning({ id: reviewLessons.id });
  lessonId = lesson!.id;
  await testDb.db.insert(lessonSources).values({ lessonId, proposalId, kind: 'rejected' });
  await testDb.db.insert(proposalLessons).values({ proposalId, lessonId });
  await testDb.db
    .update(proposals)
    .set({
      warnings: [{ kind: 'lesson_conflict', lessonId, message: 'may conflict with lesson #1' }],
      trace: [{ name: 'draft', startedAt: '2026-12-07T12:00:00.000Z', latencyMs: 5, output: {} }],
    })
    .where(eq(proposals.id, proposalId));
});

afterAll(async () => {
  await testDb?.stop();
});

const list = (query: Record<string, unknown> = {}) =>
  kb.listArticles(deps, ListArticlesQuerySchema.parse(query));

describe('articles', () => {
  it('paginates every article by id, archived ones included', async () => {
    const page = ArticleListResponseSchema.parse(await list({ page: 2, pageSize: 5 }));

    expect(page).toMatchObject({ total: 30, page: 2, pageSize: 5 });
    expect(page.items.map((a) => a.id)).toEqual(['kb-006', 'kb-007', 'kb-008', 'kb-009', 'kb-010']);
    expect((await list({ page: 99 })).items).toEqual([]);
  });

  it('filters by keyword, category and status', async () => {
    expect((await list({ q: 'guests view-only', status: 'archived' })).items).toMatchObject([
      { id: 'kb-009' },
    ]);
    const limits = await list({ q: 'monthly limit', category: 'Automations' });
    expect(limits.total).toBeGreaterThan(0);
    expect(limits.items.map((a) => a.id)).toContain('kb-024');
    expect(limits.items.every((a) => a.category === 'Automations')).toBe(true);
    expect((await list({ q: 'zebra' })).total).toBe(0);
    expect((await list({ q: '   ' })).total).toBe(30);
  });

  it('counts pending proposals per article', async () => {
    const article = ArticleDetailSchema.parse(await kb.getArticle(deps, 'kb-024'));

    expect(article.pendingProposals).toBe(2);
    expect((await kb.getArticle(deps, 'kb-023')).pendingProposals).toBe(0);
    expect((await list({ q: 'actions counted' })).items).toContainEqual(
      expect.objectContaining({ id: 'kb-024', pendingProposals: 2 }),
    );
  });

  it('returns history without bodies and single versions with them', async () => {
    const { items } = ArticleVersionsResponseSchema.parse(
      await kb.listArticleVersions(deps, 'kb-009'),
    );

    expect(items.map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'archived'],
      [1, 'active'],
    ]);
    expect(items[0]).not.toHaveProperty('bodyMd');
    const first = await kb.getArticleVersion(deps, 'kb-009', items[1]!.id);
    expect(first.bodyMd).toContain('Guests have view-only access.');
  });

  it('reports unknown ids as not found', async () => {
    const other = await currentVersion(testDb.db, 'kb-006');

    await expect(kb.getArticle(deps, 'kb-999')).rejects.toThrow(kb.NotFoundError);
    await expect(kb.listArticleVersions(deps, 'kb-999')).rejects.toThrow(kb.NotFoundError);
    await expect(kb.getArticleVersion(deps, 'kb-009', other.id)).rejects.toThrow(kb.NotFoundError);
    await expect(kb.getProposal(deps, crypto.randomUUID())).rejects.toThrow(kb.NotFoundError);
    await expect(kb.getChange(deps, crypto.randomUUID())).rejects.toThrow(kb.NotFoundError);
  });
});

describe('proposals', () => {
  it('lists without trace, with base content, lessons and warnings, newest first', async () => {
    const { items } = ProposalListResponseSchema.parse(await kb.listProposals(deps, {}));

    expect(items.map((p) => p.change.externalId)).toEqual(['CHG-004', 'CHG-001']);
    expect(items[1]).toMatchObject({
      article: { id: 'kb-024' },
      baseVersion: { versionNo: 1 },
      currentVersion: { versionNo: 1 },
      isOutdated: false,
      appliedLessons: [{ id: lessonId, rule: 'Do not repeat plan limits.' }],
      warnings: [{ lessonId }],
    });
    expect(items[1]?.base?.bodyMd).toContain('250 actions');
    expect(items[1]?.proposed?.bodyMd).toContain('1,000 actions');
    expect(items[1]).not.toHaveProperty('trace');
  });

  it('adds the trace on the detail read', async () => {
    const proposal = ProposalSchema.parse(await kb.getProposal(deps, proposalId));

    expect(proposal.trace).toMatchObject([{ name: 'draft' }]);
  });

  it('filters by change, article, type and status', async () => {
    const count = async (query: Parameters<typeof kb.listProposals>[1]) =>
      (await kb.listProposals(deps, query)).items.length;

    expect(await count({ changeId: chg004 })).toBe(1);
    expect(await count({ articleId: 'kb-024', type: 'update', status: 'pending' })).toBe(2);
    expect(await count({ articleId: 'kb-023' })).toBe(0);
    expect(await count({ type: 'archive' })).toBe(0);
    expect(await count({ status: 'accepted' })).toBe(0);
  });
});

describe('changes and lessons', () => {
  it('lists changes newest published first, with what they correct and proposal counts', async () => {
    const { items } = ChangeListResponseSchema.parse(await kb.listChanges(deps, {}));

    expect(items.map((c) => c.externalId)).toEqual(['CHG-004', 'CHG-001']);
    expect(items[0]).toMatchObject({
      supersedes: { id: chg001, externalId: 'CHG-001' },
      proposalCounts: { pending: 1, accepted: 0, rejected: 0, superseded: 0 },
    });
    expect((await kb.getChange(deps, chg001)).supersedes).toBeNull();
    expect((await kb.listChanges(deps, { status: 'failed' })).items).toEqual([]);
  });

  it('returns lessons with their sources, skipping unknown ids', async () => {
    const lessons = await kb.getLessons(deps, [crypto.randomUUID(), lessonId]);

    expect(lessons.map((l) => LessonSchema.parse(l))).toMatchObject([
      { id: lessonId, scope: ['update'], sources: [{ proposalId, kind: 'rejected' }] },
    ]);
    expect(await kb.getLessons(deps, [])).toEqual([]);
  });
});
