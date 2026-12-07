import { articleChunks, articleVersions, articles, seedArticles } from '@kb/db';
import { count, eq, isNull, sql } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { noopLogger } from '../../src/deps.ts';
import {
  EmbeddingUnavailableError,
  backfill,
  embedChunks,
  prepareChunks,
  replaceChunks,
} from '../../src/indexing/index.ts';
import { toPgBossDb } from '../../src/queue/index.ts';
import {
  HashEmbeddings,
  createFakeModelProvider,
  createTestDeps,
} from '../../src/testing/index.ts';

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
  await seedArticles(testDb.db);
});

afterAll(async () => {
  await testDb?.stop();
});

/** Embeds `okCalls` batches, then rejects every call with `error`. */
class FailingEmbeddings extends HashEmbeddings {
  readonly error: Error;
  okCalls: number;

  constructor(error: Error, okCalls = 0) {
    super();
    this.error = error;
    this.okCalls = okCalls;
  }

  override embedDocuments(documents: string[]) {
    if (this.okCalls-- > 0) return super.embedDocuments(documents);
    this.calls.push([...documents]);
    return Promise.reject(this.error);
  }
}

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

/** Test deps whose embeddings fail as `FailingEmbeddings`, recording error-level logs. */
function failingDeps(embeddings: FailingEmbeddings, errors: unknown[] = []) {
  return createTestDeps({
    db: testDb.db,
    models: createFakeModelProvider({ embeddings }),
    logger: { ...noopLogger, error: (obj: unknown) => void errors.push(obj) },
  });
}

async function chunkCount(where = sql`true`) {
  const [row] = await testDb.db.select({ n: count() }).from(articleChunks).where(where);
  return row?.n ?? 0;
}

describe('backfill', () => {
  it('creates one chunk per seeded article without a key, and is idempotent', async () => {
    const deps = createTestDeps({ db: testDb.db, llmConfigured: false });
    const first = await backfill(deps);
    expect(first).toEqual({
      chunksDeleted: 0,
      chunksCreated: 30,
      embedded: 0,
      failed: 0,
      embeddingSkipped: true,
      pending: 30,
    });
    const second = await backfill(deps);
    expect(second).toMatchObject({ chunksCreated: 0, chunksDeleted: 0, pending: 30 });
    expect(await chunkCount()).toBe(30);
  });

  it('throws on a retryable embedding failure so the job is retried', async () => {
    for (const error of [new Error('fetch failed'), httpError(429), httpError(503)]) {
      const embeddings = new FailingEmbeddings(error);
      const failure = await backfill(failingDeps(embeddings), { batchSize: 10 }).catch(
        (thrown: unknown) => thrown,
      );
      expect(failure).toBeInstanceOf(EmbeddingUnavailableError);
      expect((failure as Error).cause).toBe(error);
      expect(embeddings.calls).toHaveLength(1);
    }
    expect(await chunkCount(isNull(articleChunks.embedding))).toBe(30);
  });

  it('does not throw on a fatal embedding failure: logs it, chunks stay NULL', async () => {
    const error = httpError(401);
    const errors: unknown[] = [];
    const embeddings = new FailingEmbeddings(error);
    const result = await backfill(failingDeps(embeddings, errors), { batchSize: 10 });
    expect(result).toMatchObject({ embedded: 0, failed: 10, pending: 30 });
    expect(embeddings.calls).toHaveLength(1);
    expect(errors).toEqual([{ err: error, batch: 10 }]);
  });

  it('keeps the batches embedded before a retryable failure, and the retry finishes the rest', async () => {
    const embeddings = new FailingEmbeddings(httpError(503), 1);
    await expect(backfill(failingDeps(embeddings), { batchSize: 10 })).rejects.toThrow(
      EmbeddingUnavailableError,
    );
    expect(await chunkCount(isNull(articleChunks.embedding))).toBe(20);

    const retry = createTestDeps({ db: testDb.db });
    const result = await backfill(retry, { batchSize: 10 });
    expect(result).toMatchObject({ embedded: 20, failed: 0, pending: 0 });
    expect(retry.models.embeddingModel.embeddedCount).toBe(20);

    await testDb.db.update(articleChunks).set({ embedding: null }); // reset for the next test
  });

  it('embeds every NULL embedding in batches once a key is configured, then embeds nothing', async () => {
    const deps = createTestDeps({ db: testDb.db });
    const result = await backfill(deps, { batchSize: 7 });
    expect(result).toMatchObject({ chunksCreated: 0, embedded: 30, failed: 0, pending: 0 });
    expect(deps.models.embeddingModel.calls.map((batch) => batch.length)).toEqual([7, 7, 7, 7, 2]);
    expect(deps.models.embeddingRequests.every((purpose) => purpose === 'document')).toBe(true);
    // The embedded text is the title + content.
    expect(deps.models.embeddingModel.calls[0]?.[0]).toMatch(/^.+\n\n/);

    const again = await backfill(deps);
    expect(again).toMatchObject({ embedded: 0, pending: 0, chunksCreated: 0 });
    expect(await chunkCount(isNull(articleChunks.embedding))).toBe(0);
  });

  it('removes chunks that do not belong to the current active version', async () => {
    const deps = createTestDeps({ db: testDb.db });
    const [v1] = await testDb.db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.articleId, 'kb-001'));
    if (!v1) throw new Error('seed missing');
    const [stale] = await testDb.db
      .insert(articleVersions)
      .values({ ...v1, id: undefined, versionNo: 99, author: 'test', createdAt: undefined })
      .returning();
    if (!stale) throw new Error('insert failed');
    await testDb.db.insert(articleChunks).values({
      articleId: 'kb-001',
      versionId: stale.id,
      ordinal: 0,
      title: 'stale',
      content: 'stale chunk',
    });
    const result = await backfill(deps);
    expect(result.chunksDeleted).toBe(1);
    expect(await chunkCount(eq(articleChunks.versionId, stale.id))).toBe(0);
    expect(await chunkCount()).toBe(30);
  });
});

describe('embedChunks / replaceChunks', () => {
  const version = {
    title: 'Title',
    bodyMd: 'Body text',
    status: 'active' as const,
  };

  it('returns null embeddings without a key, on failure and for wrong-sized vectors', async () => {
    const chunks = await prepareChunks(version);
    const noKey = createTestDeps({ db: testDb.db, llmConfigured: false });
    expect((await embedChunks(noKey, chunks))[0]?.embedding).toBeNull();

    const failing = createTestDeps({ db: testDb.db });
    failing.models.embeddingModel.failing = true;
    expect((await embedChunks(failing, chunks))[0]?.embedding).toBeNull();

    // A successful response with empty vectors.
    class EmptyEmbeddings extends HashEmbeddings {
      override embedDocuments(documents: string[]) {
        return Promise.resolve(documents.map(() => [] as number[]));
      }
    }
    const warnings: unknown[] = [];
    const empty = createTestDeps({
      db: testDb.db,
      models: createFakeModelProvider({ embeddings: new EmptyEmbeddings() }),
      logger: { ...noopLogger, warn: (obj: unknown) => void warnings.push(obj) },
    });
    expect((await embedChunks(empty, chunks))[0]?.embedding).toBeNull();
    expect(warnings).toEqual([{ purpose: 'document', invalid: 1, total: 1 }]);

    const ok = createTestDeps({ db: testDb.db });
    expect((await embedChunks(ok, chunks))[0]?.embedding).toHaveLength(768);
  });

  it('stores prepared chunks under the article and version it is given', async () => {
    const [kb002] = await testDb.db
      .select({ versionId: articles.currentVersionId })
      .from(articles)
      .where(eq(articles.id, 'kb-002'));
    if (!kb002?.versionId) throw new Error('seed missing');
    await replaceChunks(testDb.db, 'kb-002', kb002.versionId, await prepareChunks(version));
    const rows = await testDb.db
      .select({ versionId: articleChunks.versionId, content: articleChunks.content })
      .from(articleChunks)
      .where(eq(articleChunks.articleId, 'kb-002'));
    expect(rows).toEqual([{ versionId: kb002.versionId, content: 'Body text' }]);
  });
});

describe('toPgBossDb', () => {
  it('runs $n-parameterized statements inside the caller transaction', async () => {
    const { db } = testDb;
    await db.execute(sql`CREATE TABLE queue_probe (name text, tags text[], data jsonb)`);
    const insert =
      'INSERT INTO queue_probe (name, tags, data) VALUES ($1, $2, $3) RETURNING name, $1 AS again';

    await expect(
      db.transaction(async (tx) => {
        const { rows } = await toPgBossDb(tx).executeSql(insert, ['rolled-back', ['a'], { x: 1 }]);
        expect(rows).toEqual([{ name: 'rolled-back', again: 'rolled-back' }]);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    await db.transaction(async (tx) => {
      await toPgBossDb(tx).executeSql(insert, ['committed', ['a', 'b'], JSON.stringify({ x: 2 })]);
    });
    const { rows } = await db.execute<{ name: string; tags: string[]; data: unknown }>(
      sql`SELECT name, tags, data FROM queue_probe`,
    );
    expect(rows).toEqual([{ name: 'committed', tags: ['a', 'b'], data: { x: 2 } }]);
  });
});
