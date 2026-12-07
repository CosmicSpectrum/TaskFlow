import { readFile } from 'node:fs/promises';

import { EMBEDDING_DIMENSIONS } from '@kb/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  articleChunks,
  articleVersions,
  articles,
  formatArticleId,
  nextArticleId,
  productChanges,
  proposals,
  questions,
  reviewLessons,
} from '../src/index.ts';
import { asc, count, eq, sql } from '../src/orm.ts';
import { runMigrations } from '../src/migrate.ts';
import { loadSeedArticles, seedArticles } from '../src/seed.ts';
import {
  TEST_POSTGRES_IMAGE,
  resetDatabase,
  startTestDatabase,
  type TestDatabase,
} from '../src/testing.ts';

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
});

afterAll(async () => {
  await testDb?.stop();
});

/** Postgres error code of a failed query (drizzle wraps driver errors in `cause`). */
async function pgErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code;
  }
  return undefined;
}

describe('migrations', () => {
  it('creates the schema and the pgvector extension on an empty database', async () => {
    const { db } = testDb;
    const ext = await db.execute<{ extname: string }>(
      sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`,
    );
    expect(ext.rows).toHaveLength(1);
    const tables = await db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      'article_chunks',
      'article_versions',
      'articles',
      'feed_cursors',
      'lesson_sources',
      'product_changes',
      'proposal_lessons',
      'proposals',
      'questions',
      'review_lessons',
    ]);
  });

  it('runs on the same Postgres image as docker-compose.yml', async () => {
    const compose = await readFile(new URL('../../../docker-compose.yml', import.meta.url), 'utf8');
    expect(compose).toContain(`image: ${TEST_POSTGRES_IMAGE}`);
  });

  it('can run concurrently (advisory lock) and again without changes', async () => {
    await Promise.all([runMigrations(testDb.url), runMigrations(testDb.url)]);
  });
});

describe('seed', () => {
  it('is idempotent: seeding twice yields 30 articles with version 1 each', async () => {
    const { db } = testDb;
    const first = await seedArticles(db);
    const second = await seedArticles(db);
    expect(first.inserted).toHaveLength(30);
    expect(second).toEqual({ inserted: [], skipped: first.inserted });

    const [articleCount] = await db.select({ n: count() }).from(articles);
    const [versionCount] = await db.select({ n: count() }).from(articleVersions);
    expect(articleCount?.n).toBe(30);
    expect(versionCount?.n).toBe(30);
  });

  it('dates version 1 with the JSON updated_at and sets the current-version pointer', async () => {
    const { db } = testDb;
    const json = new Map((await loadSeedArticles()).map((a) => [a.id, a]));
    const rows = await db
      .select({ article: articles, version: articleVersions })
      .from(articles)
      .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
      .orderBy(asc(articles.id));

    expect(rows).toHaveLength(30);
    for (const { article, version } of rows) {
      const source = json.get(article.id);
      expect(source).toBeDefined();
      expect(version.createdAt.toISOString()).toBe(`${source?.updated_at}T00:00:00.000Z`);
      expect(version).toMatchObject({
        articleId: article.id,
        versionNo: 1,
        title: source?.title,
        category: source?.category,
        tags: source?.tags,
        url: source?.url,
        bodyMd: source?.body,
        status: 'active',
        source: 'seed',
        author: 'seed',
      });
    }
  });

  it('supports relational queries (current version + history)', async () => {
    const article = await testDb.db.query.articles.findFirst({
      where: eq(articles.id, 'kb-024'),
      with: { currentVersion: true, versions: true },
    });
    expect(article?.currentVersion?.versionNo).toBe(1);
    expect(article?.versions).toHaveLength(1);
  });

  it('continues new article ids after the highest seeded number', async () => {
    await seedArticles(testDb.db); // re-seeding keeps the sequence where it belongs
    expect(await nextArticleId(testDb.db)).toBe('kb-031');
    expect(await nextArticleId(testDb.db)).toBe('kb-032');
    expect(formatArticleId(1000)).toBe('kb-1000');
  });

  it('creates no chunks', async () => {
    const [chunkCount] = await testDb.db.select({ n: count() }).from(articleChunks);
    expect(chunkCount?.n).toBe(0);
  });
});

describe('constraints', () => {
  it('rejects a duplicate (article_id, version_no)', async () => {
    const code = await pgErrorCode(
      testDb.db.insert(articleVersions).values({
        articleId: 'kb-001',
        versionNo: 1,
        title: 'Duplicate',
        category: 'Boards',
        bodyMd: 'x',
        source: 'manual',
        author: 'Noa',
      }),
    );
    expect(code).toBe('23505');
  });

  it('rejects a duplicate (source, external_id) product change', async () => {
    const change = {
      source: 'feed' as const,
      externalId: 'CHG-001',
      title: 'Higher monthly automation limits',
      changeType: 'update' as const,
      plansAffected: ['Standard', 'Pro'],
      description: 'Limits are increasing.',
      publishedAt: new Date('2026-11-16T00:00:00Z'),
    };
    await testDb.db.insert(productChanges).values(change);
    expect(await pgErrorCode(testDb.db.insert(productChanges).values(change))).toBe('23505');

    // The same external id from another source is a different change.
    await testDb.db.insert(productChanges).values({ ...change, source: 'manual' });
  });

  it('allows one pending proposal per (change, article); creates are not constrained', async () => {
    const [change] = await testDb.db
      .insert(productChanges)
      .values({
        source: 'manual',
        externalId: crypto.randomUUID(),
        description: 'Pending proposal uniqueness.',
        publishedAt: new Date(),
      })
      .returning({ id: productChanges.id });
    if (!change) throw new Error('insert failed');
    const update = {
      changeId: change.id,
      type: 'update' as const,
      articleId: 'kb-024',
      rationale: 'r',
    };
    const create = { changeId: change.id, type: 'create' as const, rationale: 'r' };

    await testDb.db.insert(proposals).values([{ ...update, status: 'superseded' }, update]);
    expect(await pgErrorCode(testDb.db.insert(proposals).values(update))).toBe('23505');
    await testDb.db.insert(proposals).values([create, create]);
  });

  it('requires a decline reason exactly when the outcome is declined', async () => {
    const base = { conversationId: crypto.randomUUID(), question: 'SSO?', answer: 'Not covered.' };
    await testDb.db
      .insert(questions)
      .values({ ...base, outcome: 'declined', declineReason: 'not_covered' });
    expect(
      await pgErrorCode(testDb.db.insert(questions).values({ ...base, outcome: 'declined' })),
    ).toBe('23514');
    expect(
      await pgErrorCode(
        testDb.db
          .insert(questions)
          .values({ ...base, outcome: 'answered', declineReason: 'off_topic' }),
      ),
    ).toBe('23514');
  });
});

describe('article_chunks', () => {
  async function currentVersion(articleId: string) {
    const [row] = await testDb.db
      .select({ versionId: articles.currentVersionId })
      .from(articles)
      .where(eq(articles.id, articleId));
    if (!row?.versionId) throw new Error(`no current version for ${articleId}`);
    return row.versionId;
  }

  it('stores a 768-dim embedding and a NULL embedding (C1), and generates tsv', async () => {
    const { db } = testDb;
    const versionId = await currentVersion('kb-024');
    const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i % 10) / 10);

    const inserted = await db
      .insert(articleChunks)
      .values([
        {
          articleId: 'kb-024',
          versionId,
          ordinal: 0,
          title: 'Automation actions and monthly limits',
          content: 'Standard: 250 actions per month.',
          embedding,
        },
        {
          articleId: 'kb-024',
          versionId,
          ordinal: 1,
          title: 'Automation actions and monthly limits',
          content: 'Pro: 25,000 actions per month.',
          embedding: null,
        },
      ])
      .returning();

    expect(inserted[0]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(inserted[1]?.embedding).toBeNull();
    expect(inserted[0]?.tsv).toContain("'limit':5A"); // title weighted A, content B

    const matches = await db
      .select({ ordinal: articleChunks.ordinal })
      .from(articleChunks)
      .where(sql`${articleChunks.tsv} @@ websearch_to_tsquery('english', 'monthly limits')`);
    expect(matches).toHaveLength(2);

    const nearest = await db
      .select({ ordinal: articleChunks.ordinal })
      .from(articleChunks)
      .where(sql`${articleChunks.embedding} IS NOT NULL`)
      .orderBy(sql`${articleChunks.embedding} <=> ${JSON.stringify(embedding)}::vector`)
      .limit(1);
    expect(nearest[0]?.ordinal).toBe(0);
  });

  it('rejects an embedding with the wrong dimension', async () => {
    const versionId = await currentVersion('kb-001');
    const code = await pgErrorCode(
      testDb.db.insert(articleChunks).values({
        articleId: 'kb-001',
        versionId,
        ordinal: 0,
        title: 'What is a board?',
        content: 'x',
        embedding: [0.1, 0.2, 0.3],
      }),
    );
    expect(code).toBe('22000');
  });
});

describe('review_lessons', () => {
  it('stores a change-type scope and a NULL embedding', async () => {
    const [lesson] = await testDb.db
      .insert(reviewLessons)
      .values({
        rule: 'Do not repeat plan limit numbers in tips.',
        scope: ['update', 'new_feature'],
      })
      .returning();
    expect(lesson?.scope).toEqual(['update', 'new_feature']);
    expect(lesson?.embedding).toBeNull();
    expect(
      await pgErrorCode(testDb.db.insert(reviewLessons).values({ rule: 'Empty scope', scope: [] })),
    ).toBe('23514');
  });
});

describe('resetDatabase', () => {
  it('creates a missing database and leaves it migrated and empty', async () => {
    const url = new URL(testDb.url);
    url.pathname = '/knowledge_brain_eval';
    await resetDatabase(url.toString());

    // Seed, then reset again: everything is gone but the schema is back.
    const { createDb } = await import('../src/client.ts');
    const evalDb = createDb(url.toString());
    try {
      await seedArticles(evalDb);
      await resetDatabase(url.toString());
      const [articleCount] = await evalDb.select({ n: count() }).from(articles);
      expect(articleCount?.n).toBe(0);
    } finally {
      await evalDb.$client.end();
    }
  });
});
