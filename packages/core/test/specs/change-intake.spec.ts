import { articleVersions, articles, feedCursors, productChanges, seedArticles } from '@kb/db';
import { count, eq } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { releasedItems } from '../../../../apps/changelog-mock/src/feed.ts';
import { startJobs } from '../../../../apps/worker/src/jobs.ts';
import { processChange } from '../../src/changes/index.ts';
import { kb } from '../../src/index.ts';
import { backfill } from '../../src/indexing/index.ts';
import { type FeedItem, pollFeed, submitManualChange } from '../../src/intake/index.ts';
import { JOBS } from '../../src/queue/index.ts';
import { JOB_POLICIES } from '../../src/queue/policies.ts';
import {
  type FakeModelProvider,
  type TestDeps,
  InMemoryJobQueue,
  createFakeModelProvider,
  createTestDeps,
} from '../../src/testing/index.ts';
import {
  type ChangeScript,
  editsReply,
  insertFeedChange,
  normalizedFor,
  proposalsOf,
  routedModel,
  scriptChangeModels,
  updateAction,
} from '../support/change-fixtures.ts';
import { csvItems, csvItemsById, feedFetch } from './support/changelog-feed.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('change-intake');

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});

const storedChanges = (externalId: string) =>
  testDb.db.select().from(productChanges).where(eq(productChanges.externalId, externalId));

/** Seeds and indexes the 30 articles, so the change graph's search finds candidates. */
async function seedKnowledgeBase(): Promise<void> {
  await seedArticles(testDb.db);
  await backfill(createTestDeps({ db: testDb.db }));
}

const KB026_NO_HISTORY = "TaskFlow doesn't keep a history of automation runs.";
const KB027_NOT_YET = 'Not at the moment.';

/** CHG-002 → update kb-026 and kb-027, and create an Automation Run History article. */
function chg002Script(): ChangeScript {
  return {
    normalized: normalizedFor('CHG-002'),
    affected: {
      'kb-026': { quote: KB026_NO_HISTORY },
      'kb-027': { quote: KB027_NOT_YET },
    },
    plan: [
      updateAction('kb-026', 'Every board now has an Automation Run History.'),
      updateAction('kb-027', 'It lists every automation run on the board.'),
      {
        type: 'create',
        articleId: null,
        title: 'Automation Run History',
        category: 'Automations',
        replacementArticleId: null,
        changeQuote: 'Open it from Automate > Run history.',
        rationale: 'No article covers run history.',
      },
    ],
    drafts: {
      'kb-026': [
        editsReply({
          find: KB026_NO_HISTORY,
          replace: 'Open **Automate** > **Run history** to see every automation run.',
          reason: 'CHG-002 adds Automation Run History',
        }),
      ],
      'kb-027': [
        editsReply({
          find: KB027_NOT_YET,
          replace: 'Yes. Open **Automate** > **Run history** on the board.',
          reason: 'CHG-002 adds Automation Run History',
        }),
      ],
      new: [
        {
          title: 'Automation Run History',
          category: 'Automations',
          tags: ['automations', 'history'],
          bodyMd: 'Open it from **Automate** > **Run history**.',
        },
      ],
    },
  };
}

/** Scripted models that make CHG-002's processing end each way of the status outline. */
const processingOutcomes: Record<string, () => FakeModelProvider> = {
  'produces at least one proposal': () => scriptChangeModels(chg002Script()),
  'finds no affected article and nothing to create': () =>
    scriptChangeModels({ normalized: normalizedFor('CHG-002'), affected: {}, plan: [] }),
  'fails on every retry': () =>
    createFakeModelProvider({
      chat: {
        normalize: routedModel('normalize', () => {
          throw new Error('model down');
        }),
      },
    }),
};

/**
 * Step definitions for specs/change-intake.feature (see specs/README.md, "Running the specs").
 * Processing runs the real change graph with scripted models; "how processing ended" runs it through
 * the worker's job handlers, which set `failed` after the last retry.
 */
describeSpec(feature, ({ Background, Scenario, ScenarioOutline, BeforeEachScenario }) => {
  let deps: TestDeps;

  BeforeEachScenario(async () => {
    await resetDatabase(testDb.url);
    deps = createTestDeps({ db: testDb.db });
  });

  Background(({ Given }) => {
    Given('the mock changelog feed serves the 4 changes in taskflow-product-changes.csv', () => {
      expect(csvItems).toHaveLength(4);
    });
  });

  Scenario('The feed releases changes in published order, not file order', ({ When, Then }) => {
    let released: FeedItem[] = [];
    When('the feed has released every change', () => {
      released = releasedItems(csvItems, 60, 4 * 60_000);
    });
    Then(
      'the changes arrive in this order:',
      (_ctx, table: { change: string; published_at: string }[]) => {
        expect(released.map((c) => ({ change: c.changeId, published_at: c.publishedAt }))).toEqual(
          table,
        );
      },
    );
  });

  Scenario('The feed releases changes gradually', ({ Given, When, Then }) => {
    const intervalSeconds = 60;
    let released: FeedItem[] = [];
    Given('the feed releases one change per release interval', () => {
      expect(releasedItems(csvItems, intervalSeconds, 0)).toEqual([]);
    });
    When('one release interval has passed', () => {
      released = releasedItems(csvItems, intervalSeconds, intervalSeconds * 1000);
    });
    Then('the feed offers only CHG-001', () => {
      expect(released.map((c) => c.changeId)).toEqual(['CHG-001']);
    });
  });

  ScenarioOutline(
    'Each feed change is stored and processed exactly once',
    ({ Given, When, Then, And }, { event }) => {
      const poll = () => pollFeed(deps, feedFetch(csvItemsById('CHG-001')));
      const loseCursor = () => testDb.db.delete(feedCursors);
      const events: Record<string, () => Promise<unknown>> = {
        'the poller runs again': poll,
        "the poller's cursor is lost and the feed is read from the start": async () => {
          await loseCursor();
          await poll();
        },
        'two pollers fetch CHG-001 at the same time': async () => {
          await loseCursor();
          await Promise.all([poll(), poll()]);
        },
      };

      Given('CHG-001 has been received from the feed', async () => {
        expect(await poll()).toEqual({ inserted: ['CHG-001'], skipped: [] });
      });
      When('<event>', async () => {
        await events[String(event)]!();
      });
      Then('there is exactly one stored change CHG-001', async () => {
        expect(await storedChanges('CHG-001')).toHaveLength(1);
      });
      And('exactly one processing job was queued for it', async () => {
        const [change] = await storedChanges('CHG-001');
        expect(deps.queue.jobsNamed(JOBS.processChange).map((j) => j.payload)).toEqual([
          { changeId: change?.id },
        ]);
      });
    },
  );

  Scenario(
    'With a key, a change is never stored without its processing job',
    ({ Given, And, When, Then }) => {
      const poll = () => pollFeed(deps, feedFetch(csvItemsById('CHG-002')));
      Given('an LLM API key is configured', () => {
        expect(deps.models.configured).toBe(true);
      });
      And('queuing a processing job fails', () => {
        deps.queue.failNextEnqueue();
      });
      When('the poller receives CHG-002', async () => {
        await expect(poll()).rejects.toThrow('enqueue failed');
      });
      Then('CHG-002 is not stored', async () => {
        expect(await storedChanges('CHG-002')).toEqual([]);
      });
      And('the next poll receives CHG-002 again', async () => {
        expect(await poll()).toEqual({ inserted: ['CHG-002'], skipped: [] });
        expect(deps.queue.jobsNamed(JOBS.processChange)).toHaveLength(1);
      });
    },
  );

  Scenario('A manual change enters the same pipeline as feed changes', ({ When, Then, And }) => {
    let changeId = '';
    When(
      'Dana submits the manual change "Status columns can now have up to 60 labels instead of 40, on every plan."',
      async () => {
        const change = await submitManualChange(deps, {
          text: 'Status columns can now have up to 60 labels instead of 40, on every plan.',
          author: 'Dana',
        });
        changeId = change.id;
      },
    );
    Then('a change with source "manual" and status "received" is stored', async () => {
      const rows = await testDb.db.select().from(productChanges);
      expect(rows).toMatchObject([
        { id: changeId, source: 'manual', status: 'received', author: 'Dana' },
      ]);
    });
    And('it is queued for processing like a feed change', () => {
      expect(deps.queue.jobsNamed(JOBS.processChange).map((j) => j.payload)).toEqual([
        { changeId },
      ]);
    });
    And('it appears on the Changes page', async () => {
      const { items } = await kb.listChanges(deps, {});
      expect(items).toMatchObject([{ id: changeId, source: 'manual' }]);
    });
  });

  Scenario(
    'A change that names an earlier change ID is recorded as its correction',
    ({ When, Then }) => {
      When('CHG-004 is received', async () => {
        await pollFeed(deps, feedFetch(csvItemsById('CHG-001', 'CHG-002', 'CHG-004')));
      });
      Then('CHG-004 is recorded as superseding CHG-001', async () => {
        const [original] = await storedChanges('CHG-001');
        const [correction] = await storedChanges('CHG-004');
        expect(correction?.supersedesChangeId).toBe(original?.id);
        expect(original?.supersedesChangeId).toBeNull();
      });
    },
  );

  ScenarioOutline(
    "A change's status shows how processing ended",
    ({ Given, When, Then }, { result, status }) => {
      // Retried as often as the production queue retries `process-change`.
      const retryLimit = JOB_POLICIES[JOBS.processChange].retryLimit ?? 0;
      const queue = new InMemoryJobQueue({ retryLimit });

      Given('CHG-002 is being processed', async () => {
        await seedKnowledgeBase();
        await pollFeed(
          createTestDeps({ db: testDb.db, queue }),
          feedFetch(csvItemsById('CHG-002')),
        );
        expect(queue.jobsNamed(JOBS.processChange)).toHaveLength(1);
      });
      When('processing <result>', async () => {
        const models = processingOutcomes[String(result)]!();
        await startJobs(createTestDeps({ db: testDb.db, models, queue }));
        await queue.drain();
      });
      Then('CHG-002 has status "<status>"', async () => {
        const [change] = await storedChanges('CHG-002');
        expect(change?.status).toBe(status);
        const [job] = queue.jobsNamed(JOBS.processChange);
        if (status === 'failed') {
          expect(retryLimit).toBeGreaterThan(0);
          expect(job).toMatchObject({ state: 'failed', attempts: retryLimit + 1 });
          expect(change?.error).toBe('model down');
        } else {
          expect(job).toMatchObject({ state: 'completed', attempts: 1 });
        }
      });
    },
  );

  Scenario(
    'Retrying a change replaces its pending proposals instead of duplicating them',
    ({ Given, When, Then }) => {
      let changeId = '';
      let earlier: string[] = [];
      let latest: string[] = [];
      const run = () =>
        processChange(
          createTestDeps({ db: testDb.db, models: scriptChangeModels(chg002Script()) }),
          changeId,
        );

      Given('CHG-002 has 3 pending proposals from an earlier run', async () => {
        await seedKnowledgeBase();
        changeId = await insertFeedChange(testDb.db, 'CHG-002');
        earlier = (await run()).proposalIds;
        expect(earlier).toHaveLength(3);
      });
      When('CHG-002 is processed again and produces 3 proposals', async () => {
        latest = (await run()).proposalIds;
        expect(latest).toHaveLength(3);
      });
      Then('CHG-002 has exactly 3 pending proposals, all from the latest run', async () => {
        const saved = await proposalsOf(testDb.db, changeId);
        expect(saved.map((p) => p.status)).toEqual(['pending', 'pending', 'pending']);
        expect(new Set(saved.map((p) => p.id))).toEqual(new Set(latest));
        expect(latest.filter((id) => earlier.includes(id))).toEqual([]);
      });
    },
  );

  Scenario('Nothing reaches the knowledge base without a reviewer', ({ When, Then, And }) => {
    const kb023Tip = 'your plan includes 250 automation actions per month';
    const kb024Standard = '**Standard:** 250 actions per month';
    let changeId = '';

    When('CHG-001 has been processed into proposals', async () => {
      await seedKnowledgeBase();
      changeId = await insertFeedChange(testDb.db, 'CHG-001');
      const models = scriptChangeModels({
        normalized: normalizedFor('CHG-001'),
        affected: { 'kb-023': { quote: kb023Tip }, 'kb-024': { quote: kb024Standard } },
        plan: [
          updateAction('kb-023', 'Standard plan: from 250 to 1,000 actions per month.'),
          updateAction('kb-024', 'Standard plan: from 250 to 1,000 actions per month.'),
        ],
        drafts: {
          'kb-023': [
            editsReply({
              find: kb023Tip,
              replace: 'your plan includes 1,000 automation actions per month',
              reason: 'CHG-001 raises Standard to 1,000',
            }),
          ],
          'kb-024': [
            editsReply({
              find: kb024Standard,
              replace: '**Standard:** 1,000 actions per month',
              reason: 'CHG-001 raises Standard to 1,000',
            }),
          ],
        },
      });
      const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);
      expect(result.proposalIds).toHaveLength(2);
    });
    Then('every CHG-001 proposal is "pending"', async () => {
      const saved = await proposalsOf(testDb.db, changeId);
      expect(saved).toHaveLength(2);
      for (const proposal of saved) {
        expect(proposal).toMatchObject({ status: 'pending', resultingVersionId: null });
      }
    });
    And('every article is still at version 1', async () => {
      const current = await testDb.db
        .select({ versionNo: articleVersions.versionNo })
        .from(articles)
        .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId));
      expect(current).toHaveLength(30);
      expect(current.every((v) => v.versionNo === 1)).toBe(true);
      const [versions] = await testDb.db.select({ n: count() }).from(articleVersions);
      expect(versions?.n).toBe(30);
    });
  });
});
