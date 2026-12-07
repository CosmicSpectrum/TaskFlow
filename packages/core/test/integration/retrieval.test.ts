import { articleChunks, articleVersions, articles, createDb, seedArticles } from '@kb/db';
import { eq, sql } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { backfill } from '../../src/indexing/index.ts';
import {
  HybridRetriever,
  RRF_K,
  type ChunkHit,
  searchArticles,
  searchChunks,
} from '../../src/retrieval/index.ts';
import {
  type TestDeps,
  createTestDeps,
  hashEmbedding,
  publishVersionFixture,
} from '../../src/testing/index.ts';

let testDb: TestDatabase;
let deps: TestDeps;

beforeAll(async () => {
  testDb = await startTestDatabase();
  await seedArticles(testDb.db);
  deps = createTestDeps({ db: testDb.db });
  await backfill(deps);
});

afterAll(async () => {
  await testDb?.stop();
});

const ids = (hits: { articleId: string }[]) => hits.map((h) => h.articleId);

function expectRrfScores(hits: ChunkHit[]) {
  for (const hit of hits) {
    const expected =
      (hit.vectorRank ? 1 / (RRF_K + hit.vectorRank) : 0) +
      (hit.keywordRank ? 1 / (RRF_K + hit.keywordRank) : 0);
    expect(hit.score).toBeCloseTo(expected, 10);
  }
  const scores = hits.map((h) => h.score);
  expect(scores).toEqual([...scores].sort((a, b) => b - a));
}

describe('searchChunks (hybrid)', () => {
  it('fuses the vector and keyword rankings with RRF (k = 60)', async () => {
    const result = await searchChunks(deps, 'How long do deleted boards stay in the trash?', {
      k: 5,
    });
    expect(result.mode).toBe('hybrid');
    expect(result.hits).toHaveLength(5);
    expect(result.hits[0]?.articleId).toBe('kb-010');
    expect(result.hits[0]?.vectorRank).not.toBeNull();
    expect(result.hits[0]?.keywordRank).not.toBeNull();
    expectRrfScores(result.hits);
    expect(deps.models.embeddingRequests.at(-1)).toBe('query');
  });

  it('ranks a chunk found by both legs above chunks found by only one', async () => {
    // Vector leg pinned to kb-013's text, keyword leg to a phrase only kb-010 contains.
    const [kb013] = await testDb.db
      .select({ title: articleChunks.title, content: articleChunks.content })
      .from(articleChunks)
      .where(eq(articleChunks.articleId, 'kb-013'));
    if (!kb013) throw new Error('kb-013 chunk missing');
    const embedding = hashEmbedding(`${kb013.title}\n\n${kb013.content}`);
    const onlyVector = await searchChunks(deps, 'zzzunmatchedterm', {
      queryEmbedding: embedding,
      k: 3,
    });
    expect(onlyVector.hits[0]).toMatchObject({
      articleId: 'kb-013',
      vectorRank: 1,
      keywordRank: null,
    });

    const both = await searchChunks(deps, 'activity log', { queryEmbedding: embedding, k: 5 });
    expect(both.hits[0]).toMatchObject({ articleId: 'kb-013', vectorRank: 1 });
    expect(both.hits[0]?.keywordRank).not.toBeNull();
    expectRrfScores(both.hits);
  });

  it('attaches version, url and the version date to every hit', async () => {
    const { hits } = await searchChunks(deps, 'guests shareable board', { k: 10 });
    const kb009 = hits.find((h) => h.articleId === 'kb-009');
    expect(kb009?.versionNo).toBe(1);
    expect(kb009?.url).toContain('kb-009');
    expect(kb009?.updatedAt.toISOString()).toBe('2024-03-11T00:00:00.000Z');
  });

  it('is exposed as a LangChain retriever returning Documents with metadata', async () => {
    const retriever = new HybridRetriever({ deps, k: 3 });
    const docs = await retriever.invoke('How many labels can a Status column have?');
    expect(docs).toHaveLength(3);
    expect(docs[0]?.metadata).toMatchObject({
      articleId: 'kb-006',
      versionNo: 1,
      retrievalMode: 'hybrid',
      chunkId: docs[0]?.id,
    });
    expect(docs[0]?.pageContent).toContain('up to 40 labels');
    expect(typeof docs[0]?.metadata.updatedAt).toBe('string');
  });
});

describe('keyword-only fallback (C1)', () => {
  it('works without a key', async () => {
    const noKey = createTestDeps({ db: testDb.db, llmConfigured: false });
    const result = await searchChunks(noKey, 'Status column labels', { k: 5 });
    expect(result.mode).toBe('keyword');
    expect(result.hits[0]?.articleId).toBe('kb-006');
    expect(result.hits.every((h) => h.vectorRank === null && h.keywordRank !== null)).toBe(true);
    expectRrfScores(result.hits);
  });

  it('ORs plain terms but keeps negated terms excluded', async () => {
    const noKey = createTestDeps({ db: testDb.db, llmConfigured: false });
    const { hits } = await searchChunks(noKey, 'pro -standard limits', { k: 30 });
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(`${hit.title} ${hit.content}`.toLowerCase()).not.toContain('standard');
    }
    // Without the negation the same terms do find articles that mention Standard.
    const all = await searchChunks(noKey, 'pro limits', { k: 30 });
    expect(all.hits.some((h) => h.content.includes('Standard'))).toBe(true);
  });

  it('works when the query embedding fails', async () => {
    deps.models.embeddingModel.failing = true;
    try {
      const result = await searchChunks(deps, 'Status column labels', { k: 5 });
      expect(result.mode).toBe('keyword');
      expect(result.hits[0]?.articleId).toBe('kb-006');
    } finally {
      deps.models.embeddingModel.failing = false;
    }
  });

  it('finds a chunk whose embedding is still NULL through the keyword leg', async () => {
    deps.models.embeddingModel.failing = true;
    const v2 = await publishVersionFixture(deps, {
      articleId: 'kb-006',
      replace: [['up to 40 labels', 'up to 50 labels']],
    });
    deps.models.embeddingModel.failing = false;
    const [chunk] = await testDb.db
      .select({ embedding: articleChunks.embedding })
      .from(articleChunks)
      .where(eq(articleChunks.versionId, v2.versionId));
    expect(chunk?.embedding).toBeNull();

    const noKey = createTestDeps({ db: testDb.db, llmConfigured: false });
    const result = await searchChunks(noKey, 'up to 50 labels', { k: 5 });
    expect(result.mode).toBe('keyword');
    const hit = result.hits.find((h) => h.articleId === 'kb-006');
    expect(hit).toMatchObject({
      versionId: v2.versionId,
      versionNo: 2,
      keywordRank: 1,
      vectorRank: null,
      vectorRankFromKeyword: false,
    });
  });
});

describe('unembedded chunks in hybrid mode (C16)', () => {
  it('lets a just-published, not yet embedded version compete with its keyword rank', async () => {
    const query = 'Which plans include Timeline view?';
    const embedding = hashEmbedding(query);
    deps.models.embeddingModel.failing = true;
    const v2 = await publishVersionFixture(deps, {
      articleId: 'kb-018',
      replace: [
        [
          'Timeline view is available on the Standard plan and above.',
          'Timeline view is available on every plan.',
        ],
      ],
    });
    deps.models.embeddingModel.failing = false;
    try {
      const { mode, hits } = await searchChunks(deps, query, { queryEmbedding: embedding });
      expect(mode).toBe('hybrid');
      expect(hits).toHaveLength(8);

      // The new version is keyword rank 1 and gets the same rank for the vector leg it is missing.
      const fresh = hits.find((h) => h.versionId === v2.versionId);
      expect(fresh).toMatchObject({
        articleId: 'kb-018',
        keywordRank: 1,
        vectorRank: 1,
        vectorRankFromKeyword: true,
      });
      expect(fresh?.score).toBeCloseTo(2 / (RRF_K + 1), 10);
      expect(hits[0]?.versionId).toBe(v2.versionId);

      // Keyword leg only (the old behaviour), 1 / (60 + 1) would rank it below every chunk found
      // by both legs: outside the top 8.
      const full = await searchChunks(deps, query, { queryEmbedding: embedding, k: 50 });
      const ahead = full.hits.filter((h) => h.score > 1 / (RRF_K + 1));
      expect(ahead.length).toBeGreaterThan(8);

      // Embedded chunks keep their real vector rank and their usual RRF score.
      const vectorOnly = await searchChunks(deps, 'zzzunmatchedterm', {
        queryEmbedding: embedding,
        k: 50,
      });
      const realVectorRank = new Map(vectorOnly.hits.map((h) => [h.chunkId, h.vectorRank]));
      const embedded = full.hits.filter((h) => h.versionId !== v2.versionId);
      expect(embedded.length).toBeGreaterThan(8);
      for (const hit of embedded) {
        expect(hit.vectorRankFromKeyword).toBe(false);
        expect(hit.vectorRank).toBe(realVectorRank.get(hit.chunkId) ?? null);
      }
      expectRrfScores(full.hits);
    } finally {
      await backfill(deps); // embed the new chunk so later tests see a fully indexed table
    }
  });
});

describe('archived and non-current versions', () => {
  it('never returns an archived article, even if a stray chunk exists', async () => {
    const archived = await publishVersionFixture(deps, { articleId: 'kb-009', status: 'archived' });
    // Simulate a broken invariant: a chunk left behind for the archived version.
    await testDb.db.insert(articleChunks).values({
      articleId: 'kb-009',
      versionId: archived.versionId,
      ordinal: 0,
      title: 'Sharing a board with people outside your team',
      content: 'Guests can only view a shareable board.',
      embedding: hashEmbedding('Guests can only view a shareable board.'),
    });
    for (const search of [
      searchChunks(deps, 'Sharing a board with people outside your team guests view', { k: 30 }),
      searchChunks(
        createTestDeps({ db: testDb.db, llmConfigured: false }),
        'guests shareable board',
        {
          k: 30,
        },
      ),
    ]) {
      const { hits } = await search;
      expect(hits.length).toBeGreaterThan(0);
      expect(ids(hits)).not.toContain('kb-009');
    }
    const articlesResult = await searchArticles(deps, [
      'guests shareable board',
      'view-only guests',
    ]);
    expect(ids(articlesResult.hits)).not.toContain('kb-009');
    await testDb.db.delete(articleChunks).where(eq(articleChunks.versionId, archived.versionId));
  });

  it('only returns the current version after a new version is published', async () => {
    const { hits } = await searchChunks(deps, 'Status column labels', { k: 30 });
    const kb006 = hits.filter((h) => h.articleId === 'kb-006');
    expect(kb006).toHaveLength(1);
    expect(kb006[0]?.versionNo).toBe(2);
    const [{ n } = { n: 0 }] = await testDb.db
      .select({ n: sql<number>`count(*)::int` })
      .from(articleVersions)
      .where(eq(articleVersions.articleId, 'kb-006'));
    expect(n).toBe(2);
  });
});

describe('searchArticles', () => {
  it('aggregates chunk hits per article across several queries', async () => {
    const result = await searchArticles(
      deps,
      [
        'automation action limits per month',
        'Standard plan 250 actions',
        '  ',
        'Standard plan 250 actions',
      ],
      { k: 5 },
    );
    expect(result.mode).toBe('hybrid');
    expect(result.hits.length).toBeLessThanOrEqual(5);
    expect(new Set(ids(result.hits)).size).toBe(result.hits.length);
    const kb024 = result.hits.find((h) => h.articleId === 'kb-024');
    expect(kb024?.matchedQueries).toEqual([
      'automation action limits per month',
      'Standard plan 250 actions',
    ]);
    const scores = result.hits.map((h) => h.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    // Queries are embedded in one batch with the query task type.
    expect(deps.models.embeddingModel.calls.at(-1)).toHaveLength(2);
  });

  it('degrades to keyword-only without a key', async () => {
    const result = await searchArticles(createTestDeps({ db: testDb.db, llmConfigured: false }), [
      'automation actions',
    ]);
    expect(result.mode).toBe('keyword');
    expect(ids(result.hits)).toContain('kb-024');
  });
});

describe('vector leg size', () => {
  it('returns more candidates than the HNSW default ef_search (40)', async () => {
    const [kb001] = await testDb.db
      .select({ versionId: articles.currentVersionId })
      .from(articles)
      .where(eq(articles.id, 'kb-001'));
    const versionId = kb001?.versionId;
    if (!versionId) throw new Error('seed missing');
    // ~90 embedded chunks: the seeded ones plus 60 extra chunks of kb-001.
    const extra = Array.from({ length: 60 }, (_, i) => ({
      articleId: 'kb-001',
      versionId,
      ordinal: i + 1,
      title: 'What is a board?',
      content: `extra chunk ${i}`,
      embedding: hashEmbedding(`extra chunk ${i}`),
    }));
    await testDb.db.insert(articleChunks).values(extra);

    // On a table this small the planner prefers a sequential scan; force the HNSW index scan.
    const url = new URL(testDb.url);
    url.searchParams.set('options', '-c enable_seqscan=off');
    const indexOnlyDb = createDb(url.toString(), { max: 1 });
    try {
      const { hits } = await searchChunks({ ...deps, db: indexOnlyDb }, 'zzzunmatchedterm', {
        queryEmbedding: hashEmbedding('extra chunk 0'),
        k: 60,
        candidates: 60,
      });
      // HNSW is approximate, so not exactly 60, but no longer capped at 40.
      expect(hits.length).toBeGreaterThan(55);
      expect(hits.every((h) => h.vectorRank !== null)).toBe(true);
    } finally {
      await indexOnlyDb.$client.end();
      await testDb.db.delete(articleChunks).where(sql`${articleChunks.ordinal} > 0`);
    }
  });
});
