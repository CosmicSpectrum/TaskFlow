import { feedCursors, productChanges } from '@kb/db';
import { eq } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { releasedItems } from '../../../../apps/changelog-mock/src/feed.ts';
import { type FeedItem, pollFeed, submitManualChange } from '../../src/intake/index.ts';
import { JOBS } from '../../src/queue/index.ts';
import { type TestDeps, createTestDeps } from '../../src/testing/index.ts';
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

/**
 * Step definitions for specs/change-intake.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owners: B3 (feed order and release, stored/processed once, manual changes, correction id
 * detection); B4 (status outcomes, retries replace pending proposals, nothing reaches the KB).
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
    // The Changes page lists `product_changes`; the list read model itself is B1's `kb.listChanges`.
    And('it appears on the Changes page', async () => {
      const rows = await testDb.db.select({ id: productChanges.id }).from(productChanges);
      expect(rows).toEqual([{ id: changeId }]);
    });
  });

  Scenario('A change that names an earlier change ID is recorded as its correction', ({ When, Then }) => {
    When('CHG-004 is received', async () => {
      await pollFeed(deps, feedFetch(csvItemsById('CHG-001', 'CHG-002', 'CHG-004')));
    });
    Then('CHG-004 is recorded as superseding CHG-001', async () => {
      const [original] = await storedChanges('CHG-001');
      const [correction] = await storedChanges('CHG-004');
      expect(correction?.supersedesChangeId).toBe(original?.id);
      expect(original?.supersedesChangeId).toBeNull();
    });
  });
});
