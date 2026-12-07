import { articleVersions, articles, seedArticles } from '@kb/db';
import { count, eq } from '@kb/db/orm';
import type { ProposalEdit } from '@kb/shared';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { type ApplyEditsResult, applyEdits, processChange } from '../../src/changes/index.ts';
import { toIsoDate } from '../../src/changes/prompts/format.ts';
import { kb } from '../../src/index.ts';
import { backfill } from '../../src/indexing/index.ts';
import { type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import {
  type ChangeScript,
  articleIdIn,
  currentVersion,
  editsReply,
  insertFeedChange,
  normalizedFor,
  promptText,
  proposalsOf,
  scriptChangeModels,
  updateAction,
} from '../support/change-fixtures.ts';
import { insertProposal } from '../support/kb-fixtures.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('proposals');

/**
 * Step definitions for specs/proposals.feature (see specs/README.md, "Running the specs"): the change
 * graph with scripted models, edit validation, and superseding by a correction.
 */

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
});

afterAll(async () => {
  await testDb?.stop();
});

const KB024_STANDARD = '**Standard:** 250 actions per month';

/** CHG-004 → update kb-024, with the given drafts. */
function chg004Script(drafts: ReturnType<typeof editsReply>[]): ChangeScript {
  return {
    normalized: normalizedFor('CHG-004'),
    affected: { 'kb-024': { quote: KB024_STANDARD } },
    plan: [updateAction('kb-024', 'the Standard plan limit rises to 1,500')],
    drafts: { 'kb-024': drafts },
  };
}

const edit250: ProposalEdit = {
  find: '250',
  replace: '1,500',
  reason: 'CHG-004 sets Standard to 1,500',
};
const editStandard: ProposalEdit = {
  find: KB024_STANDARD,
  replace: '**Standard:** 1,500 actions per month',
  reason: 'CHG-004 sets Standard to 1,500',
};

describeSpec(feature, ({ Background, Scenario, ScenarioOutline, BeforeEachScenario }) => {
  let deps: TestDeps;

  // A fresh, seeded and indexed knowledge base for every scenario (search needs the chunks).
  async function freshKnowledgeBase() {
    await resetDatabase(testDb.url);
    await seedArticles(testDb.db);
    deps = createTestDeps({ db: testDb.db });
    await backfill(deps);
  }

  BeforeEachScenario(freshKnowledgeBase);

  Background(({ Given, And }) => {
    Given('the knowledge base is seeded with the 30 TaskFlow articles at version 1', async () => {
      await freshKnowledgeBase();
      const [row] = await testDb.db
        .select({ n: count() })
        .from(articles)
        .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
        .where(eq(articleVersions.versionNo, 1));
      expect(row?.n).toBe(30);
    });
    And('today is 2026-12-07', () => {
      expect(toIsoDate(deps.clock.now())).toBe('2026-12-07');
    });
  });

  Scenario(
    'Only pending proposals are superseded by a correction',
    ({ Given, When, Then, And }) => {
      let original = '';
      const proposalIds: Record<string, string> = {};
      const statusOf = async (articleId: string) =>
        (await kb.getProposal(deps, proposalIds[articleId] ?? '')).status;

      Given(
        'CHG-001 has a pending proposal for kb-025, an accepted proposal for kb-024 and a rejected proposal for kb-023',
        async () => {
          original = await insertFeedChange(testDb.db, 'CHG-001', { status: 'proposed' });
          for (const articleId of ['kb-023', 'kb-024', 'kb-025']) {
            proposalIds[articleId] = await insertProposal(testDb.db, {
              change: 'CHG-001',
              articleId,
              replace: [['250', '1,000']],
            });
          }
          await kb.acceptProposal(deps, proposalIds['kb-024'] ?? '', {
            reviewer: 'Dana',
            reason: undefined,
          });
          await kb.rejectProposal(deps, proposalIds['kb-023'] ?? '', {
            reviewer: 'Dana',
            reason: "Tips shouldn't repeat plan limits.",
          });
        },
      );

      When('CHG-004 is recorded as superseding CHG-001', async () => {
        // Intake links CHG-004 to the change it names; processing confirms the correction and
        // supersedes in the same transaction that saves CHG-004's own results.
        const correction = await insertFeedChange(testDb.db, 'CHG-004', {
          supersedesChangeId: original,
        });
        const models = scriptChangeModels({
          normalized: normalizedFor('CHG-004'),
          affected: {},
          plan: [],
        });
        await processChange(createTestDeps({ db: testDb.db, models }), correction);
        const change = await kb.getChange(deps, correction);
        expect(change.supersedes?.externalId).toBe('CHG-001');
      });

      Then('the kb-025 proposal becomes "superseded"', async () => {
        expect(await statusOf('kb-025')).toBe('superseded');
      });

      And('the kb-024 proposal stays "accepted"', async () => {
        expect(await statusOf('kb-024')).toBe('accepted');
      });

      And('the kb-023 proposal stays "rejected"', async () => {
        expect(await statusOf('kb-023')).toBe('rejected');
      });
    },
  );

  Scenario(
    'Proposals saved after their correction arrived are superseded on save',
    ({ Given, When, Then }) => {
      let original = '';

      Given('CHG-004 is already recorded as superseding CHG-001', async () => {
        original = await insertFeedChange(testDb.db, 'CHG-001');
        await insertFeedChange(testDb.db, 'CHG-004', {
          supersedesChangeId: original,
          status: 'proposed',
        });
      });

      When('proposals for CHG-001 are saved afterwards', async () => {
        const models = scriptChangeModels({
          normalized: normalizedFor('CHG-001'),
          affected: { 'kb-024': { quote: KB024_STANDARD } },
          plan: [updateAction('kb-024', 'Standard plan: from 250 to 1,000 actions per month.')],
          drafts: {
            'kb-024': [
              editsReply({ ...editStandard, replace: '**Standard:** 1,000 actions per month' }),
            ],
          },
        });
        await processChange(createTestDeps({ db: testDb.db, models }), original);
      });

      Then('they are saved as "superseded", not "pending"', async () => {
        const saved = await proposalsOf(testDb.db, original);
        expect(saved).toHaveLength(1);
        expect(saved.map((p) => p.status)).toEqual(['superseded']);
      });
    },
  );

  Scenario(
    'Edits are applied by code and leave the rest of the article untouched',
    ({ Given, When, Then, And }) => {
      let base = '';
      let result: ApplyEditsResult;
      const body = () => (result.ok ? result.body : '');

      Given('kb-024 version 1', async () => {
        base = (await currentVersion(testDb.db, 'kb-024')).bodyMd;
      });

      When('these edits are applied:', (_ctx, rows: ProposalEdit[]) => {
        result = applyEdits(base, rows);
        expect(result.ok).toBe(true);
      });

      Then('the resulting text contains "**Standard:** 1,500 actions per month"', () => {
        expect(body()).toContain('**Standard:** 1,500 actions per month');
      });

      And('the resulting text contains "**Pro:** 50,000 actions per month"', () => {
        expect(body()).toContain('**Pro:** 50,000 actions per month');
      });

      And('the resulting text still contains "**Enterprise:** 250,000 actions per month"', () => {
        expect(body()).toContain('**Enterprise:** 250,000 actions per month');
      });

      And('every other line of kb-024 version 1 is unchanged', () => {
        const before = base.split('\n');
        const after = body().split('\n');
        expect(after).toHaveLength(before.length);
        const changed = before.flatMap((line, i) => (line === after[i] ? [] : [line]));
        expect(changed).toEqual([
          '- **Standard:** 250 actions per month',
          '- **Pro:** 25,000 actions per month',
        ]);
      });
    },
  );

  ScenarioOutline(
    "An edit's find text must match the base version exactly once",
    ({ Given, When, Then }, examples) => {
      let base = '';
      let result: ApplyEditsResult;

      Given('a draft for kb-024 version 1 with an edit that finds "<find>"', async () => {
        base = (await currentVersion(testDb.db, 'kb-024')).bodyMd;
      });

      When('the draft is validated', () => {
        result = applyEdits(base, [
          { find: examples.find as string, replace: 'x', reason: 'test' },
        ]);
      });

      Then('validation fails with "<error>"', () => {
        expect(result.ok).toBe(false);
        expect(result.ok ? '' : result.message).toContain(examples.error as string);
      });
    },
  );

  Scenario(
    'A draft that fails validation is retried once with the error',
    ({ Given, And, When, Then }) => {
      const drafts: ReturnType<typeof editsReply>[] = [];
      let changeId = '';
      let models: ReturnType<typeof scriptChangeModels>;

      Given(
        'the first CHG-004 draft for kb-024 has an edit that finds "250", which matches 2 times',
        () => {
          drafts.push(editsReply(edit250));
        },
      );

      And(
        'the second draft finds "**Standard:** 250 actions per month", which matches once',
        () => {
          drafts.push(editsReply(editStandard));
        },
      );

      When('CHG-004 is processed', async () => {
        models = scriptChangeModels(chg004Script(drafts));
        changeId = await insertFeedChange(testDb.db, 'CHG-004');
        await processChange(createTestDeps({ db: testDb.db, models }), changeId);
      });

      Then('the kb-024 draft is retried once, given the "2 matches" error', () => {
        const prompts = models
          .model('draft')
          .calls.map(promptText)
          .filter((p) => articleIdIn(p) === 'kb-024');
        expect(prompts).toHaveLength(2);
        expect(prompts[0]).not.toContain('2 matches');
        expect(prompts[1]).toContain('has 2 matches');
      });

      And("the kb-024 proposal is saved with the second draft's edits", async () => {
        const [proposal] = await proposalsOf(testDb.db, changeId, 'kb-024');
        expect(proposal?.status).toBe('pending');
        expect(proposal?.edits).toEqual([editStandard]);
      });
    },
  );

  Scenario('A draft that fails validation twice is not saved', ({ Given, When, Then, And }) => {
    let changeId = '';
    let script: ChangeScript;

    Given(
      "both CHG-004 drafts for kb-024 have an edit whose find text doesn't match exactly once",
      () => {
        script = chg004Script([
          editsReply(edit250),
          editsReply({ ...editStandard, find: 'Standard: 300 actions per month' }),
        ]);
      },
    );

    When('CHG-004 is processed', async () => {
      changeId = await insertFeedChange(testDb.db, 'CHG-004');
      const result = await processChange(
        createTestDeps({ db: testDb.db, models: scriptChangeModels(script) }),
        changeId,
      );
      expect(result.droppedDrafts.map((d) => d.articleId)).toEqual(['kb-024']);
    });

    Then('no CHG-004 proposal for kb-024 is saved', async () => {
      expect(await proposalsOf(testDb.db, changeId, 'kb-024')).toHaveLength(0);
    });

    And('the validation error for kb-024 is recorded on CHG-004', async () => {
      const change = await deps.db.query.productChanges.findFirst({
        where: (c, { eq: equals }) => equals(c.id, changeId),
      });
      expect(change?.error).toContain('Draft for kb-024 dropped');
      expect(change?.error).toContain('has no match');
    });
  });
});
