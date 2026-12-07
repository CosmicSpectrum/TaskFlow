import { articleChunks, articleVersions, articles, seedArticles } from '@kb/db';
import { count, eq, isNotNull, isNull } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { kb } from '../../src/index.ts';
import { type BackfillResult, backfill } from '../../src/indexing/index.ts';
import { searchChunks } from '../../src/retrieval/index.ts';
import { type TestDeps, createTestDeps, publishVersionFixture } from '../../src/testing/index.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('runtime');

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});

async function chunkCount(): Promise<number> {
  const [row] = await testDb.db.select({ n: count() }).from(articleChunks);
  return row?.n ?? 0;
}

describeSpec(feature, ({ Background, Scenario, BeforeEachScenario }) => {
  // Every scenario starts like `docker compose up`: fresh migrated database + seed (the `migrate`
  // service), then the app without a key.
  BeforeEachScenario(async () => {
    await resetDatabase(testDb.url);
    await seedArticles(testDb.db);
  });

  let deps: TestDeps;

  Background(({ Given }) => {
    Given('the app is started with no LLM API key', () => {
      deps = createTestDeps({ db: testDb.db, llmConfigured: false });
      expect(deps.models.configured).toBe(false);
    });
  });

  // Waiting for B1's kb.editArticle: remove `.skip` when it lands.
  Scenario.skip(
    'A manual edit is keyword-searchable straight away without a key',
    ({ When, Then, And }) => {
      let versionId = '';
      When(
        'Noa saves a manual edit to kb-006 changing "up to 40 labels" to "up to 50 labels"',
        async () => {
          const current = await kb.getArticle(deps, 'kb-006');
          const edited = await kb.editArticle(deps, 'kb-006', {
            baseVersionId: current.currentVersion.id,
            author: 'Noa',
            note: undefined,
            title: current.title,
            category: current.category,
            tags: current.tags,
            bodyMd: current.bodyMd.replace('up to 40 labels', 'up to 50 labels'),
          });
          versionId = edited.currentVersion.id;
        },
      );
      Then('a keyword search for "up to 50 labels" finds kb-006 version 2', async () => {
        const { mode, hits } = await searchChunks(deps, 'up to 50 labels');
        expect(mode).toBe('keyword');
        expect(hits.find((h) => h.articleId === 'kb-006')).toMatchObject({
          versionId,
          versionNo: 2,
        });
      });
      And('kb-006 version 2 is waiting for its embedding', async () => {
        const chunks = await testDb.db
          .select({ embedding: articleChunks.embedding })
          .from(articleChunks)
          .where(eq(articleChunks.versionId, versionId));
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks.every((c) => c.embedding === null)).toBe(true);
      });
    },
  );

  Scenario('Embeddings are filled in once a key is added', ({ Given, When, Then, And }) => {
    let afterRestart: BackfillResult;
    Given('the seeded articles and a manual edit to kb-006 have no embeddings yet', async () => {
      // The worker runs the backfill at start; without a key it only creates the chunks.
      const initial = await backfill(deps);
      expect(initial).toMatchObject({ chunksCreated: 30, embedded: 0, embeddingSkipped: true });
      const edit = await publishVersionFixture(deps, {
        articleId: 'kb-006',
        replace: [['up to 40 labels', 'up to 50 labels']],
        author: 'Noa',
      });
      expect(edit.versionNo).toBe(2);
      expect(await chunkCount()).toBe(30);
      const [withEmbedding] = await testDb.db
        .select({ n: count() })
        .from(articleChunks)
        .where(isNotNull(articleChunks.embedding));
      expect(withEmbedding?.n).toBe(0);
    });
    When('the app is restarted with an LLM API key', async () => {
      deps = createTestDeps({ db: testDb.db, llmConfigured: true });
      afterRestart = await backfill(deps);
    });
    Then('the worker embeds every current article chunk that has no embedding', async () => {
      expect(afterRestart).toMatchObject({ embedded: 30, failed: 0, pending: 0, chunksCreated: 0 });
      const [missing] = await testDb.db
        .select({ n: count() })
        .from(articleChunks)
        .where(isNull(articleChunks.embedding));
      expect(missing?.n).toBe(0);
      const [kb006] = await testDb.db
        .select({ versionNo: articleVersions.versionNo })
        .from(articleChunks)
        .innerJoin(articleVersions, eq(articleVersions.id, articleChunks.versionId))
        .where(eq(articleChunks.articleId, 'kb-006'));
      expect(kb006?.versionNo).toBe(2);
    });
    And('running the backfill again embeds nothing', async () => {
      const again = await backfill(deps);
      expect(again).toMatchObject({ embedded: 0, chunksCreated: 0, pending: 0 });
    });
  });

  Scenario('Seeding twice changes nothing', ({ When, Then }) => {
    When('the seed runs a second time', async () => {
      const second = await seedArticles(testDb.db);
      expect(second.inserted).toEqual([]);
    });
    Then('there are still 30 articles, each with exactly one version', async () => {
      const [articleCount] = await testDb.db.select({ n: count() }).from(articles);
      expect(articleCount?.n).toBe(30);
      const versions = await testDb.db
        .select({ articleId: articleVersions.articleId, n: count() })
        .from(articleVersions)
        .groupBy(articleVersions.articleId);
      expect(versions).toHaveLength(30);
      expect(versions.every((v) => v.n === 1)).toBe(true);
    });
  });
});
