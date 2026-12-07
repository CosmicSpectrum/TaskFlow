import { articleChunks, articleVersions, articles, productChanges, seedArticles } from '@kb/db';
import { count, eq, isNotNull, isNull } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { LlmNotConfiguredError, answer, kb } from '../../src/index.ts';
import { type BackfillResult, backfill } from '../../src/indexing/index.ts';
import { enqueueWaitingChanges, pollFeed, submitManualChange } from '../../src/intake/index.ts';
import { JOBS } from '../../src/queue/index.ts';
import { searchChunks } from '../../src/retrieval/index.ts';
import { type TestDeps, createTestDeps, publishVersionFixture } from '../../src/testing/index.ts';
import { csvItemsById, feedFetch } from './support/changelog-feed.ts';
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

  // Waiting for B1's kb.listArticles / kb.listArticleVersions: remove `.skip` when they land.
  Scenario.skip('The library loads the seeded articles', ({ Then, And }) => {
    Then('the library lists 30 articles, each at version 1 from the seed', async () => {
      const library = await kb.listArticles(deps, { page: 1, pageSize: 100 });
      expect(library.total).toBe(30);
      for (const article of library.items) {
        const { items } = await kb.listArticleVersions(deps, article.id);
        expect(items).toMatchObject([{ versionNo: 1, source: 'seed' }]);
      }
    });
    And('kb-009 version 1 is dated 2024-03-11, its original update date', async () => {
      const { items } = await kb.listArticleVersions(deps, 'kb-009');
      expect(items[0]?.createdAt).toBe('2024-03-11T00:00:00.000Z');
    });
  });

  // Waiting for B1's kb.editArticle / kb.rollbackArticle: remove `.skip` when they land.
  Scenario.skip('Editing, history and rollback work without a key', ({ When, And, Then }) => {
    When(
      'Noa saves a manual edit to kb-006 changing "up to 40 labels" to "up to 50 labels"',
      async () => {
        const current = await kb.getArticle(deps, 'kb-006');
        await kb.editArticle(deps, 'kb-006', {
          baseVersionId: current.currentVersion.id,
          author: 'Noa',
          note: undefined,
          title: current.title,
          category: current.category,
          tags: current.tags,
          bodyMd: current.bodyMd.replace('up to 40 labels', 'up to 50 labels'),
        });
      },
    );
    And('Noa rolls kb-006 back to version 1', async () => {
      const current = await kb.getArticle(deps, 'kb-006');
      const { items } = await kb.listArticleVersions(deps, 'kb-006');
      await kb.rollbackArticle(deps, 'kb-006', {
        baseVersionId: current.currentVersion.id,
        toVersionId: items.find((v) => v.versionNo === 1)!.id,
        author: 'Noa',
        note: undefined,
      });
    });
    Then(
      "kb-006's history lists version 2 from Noa's manual edit and version 3 from the rollback",
      async () => {
        const { items } = await kb.listArticleVersions(deps, 'kb-006');
        expect(items).toMatchObject([
          { versionNo: 3, source: 'rollback', author: 'Noa' },
          { versionNo: 2, source: 'manual', author: 'Noa' },
          { versionNo: 1, source: 'seed' },
        ]);
      },
    );
    And('kb-006 version 3 says "up to 40 labels"', async () => {
      expect((await kb.getArticle(deps, 'kb-006')).bodyMd).toContain('up to 40 labels');
    });
  });

  // Waiting for B2's answer.answerQuestion: remove `.skip` when it lands.
  Scenario.skip(
    'Asking a question says clearly that no model is configured',
    ({ When, Then, And }) => {
      let outcome: Promise<unknown>;
      When('a support agent asks "How many labels can a Status column have?"', () => {
        outcome = answer.answerQuestion(deps, {
          question: 'How many labels can a Status column have?',
        });
        outcome.catch(() => {}); // asserted in the next steps
      });
      Then('the response says "LLM not configured"', async () => {
        await expect(outcome).rejects.toThrow('LLM not configured');
      });
      And('no answer is given', async () => {
        await expect(outcome).rejects.toBeInstanceOf(LlmNotConfiguredError);
      });
    },
  );

  Scenario('Product changes are kept and wait for AI', ({ When, And, Then }) => {
    When('the feed releases CHG-001', async () => {
      await pollFeed(deps, feedFetch(csvItemsById('CHG-001')));
    });
    And(
      'Dana submits the manual change "Status columns can now have up to 60 labels instead of 40, on every plan."',
      async () => {
        await submitManualChange(deps, {
          text: 'Status columns can now have up to 60 labels instead of 40, on every plan.',
          author: 'Dana',
        });
      },
    );
    Then('both changes are stored', async () => {
      const rows = await testDb.db.select().from(productChanges);
      expect(rows.map((r) => r.source).sort()).toEqual(['feed', 'manual']);
    });
    // "Waiting for AI" is the Changes page's label for this status.
    And('both show "Waiting for AI" on the Changes page', async () => {
      const rows = await testDb.db.select().from(productChanges);
      expect(rows.map((r) => r.status)).toEqual(['waiting_for_ai', 'waiting_for_ai']);
    });
    And('no processing job is queued for either', () => {
      expect(deps.queue.jobsNamed(JOBS.processChange)).toEqual([]);
    });
  });

  Scenario('Waiting changes are processed once a key is added', ({ Given, When, Then, And }) => {
    let withKey: TestDeps;
    const queuedChangeIds = () =>
      withKey.queue.jobsNamed(JOBS.processChange).map((j) => j.payload.changeId);

    Given('CHG-001 and CHG-002 are stored and waiting for AI', async () => {
      await pollFeed(deps, feedFetch(csvItemsById('CHG-001', 'CHG-002')));
      const rows = await testDb.db.select().from(productChanges);
      expect(rows.map((r) => r.status)).toEqual(['waiting_for_ai', 'waiting_for_ai']);
    });
    When('the worker starts with an LLM API key', async () => {
      withKey = createTestDeps({ db: testDb.db, llmConfigured: true });
      expect(await enqueueWaitingChanges(withKey)).toBe(2);
    });
    Then('exactly one processing job is queued for CHG-001 and one for CHG-002', async () => {
      const rows = await testDb.db.select().from(productChanges);
      expect(queuedChangeIds().sort()).toEqual(rows.map((r) => r.id).sort());
    });
    And('restarting the worker again queues no further jobs for them', async () => {
      // Finish the jobs first, so the singleton key cannot be what prevents a second one.
      await withKey.queue.work(JOBS.processChange, () => Promise.resolve());
      await withKey.queue.drain();
      expect(await enqueueWaitingChanges(withKey)).toBe(0);
      expect(queuedChangeIds()).toHaveLength(2);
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
        expect(hits.find((h) => h.articleId === 'kb-006')).toMatchObject({ versionId, versionNo: 2 });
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
