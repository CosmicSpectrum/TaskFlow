import { articleVersions, seedArticles } from '@kb/db';
import { eq } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import type { Proposal } from '@kb/shared';
import { afterAll, beforeAll, expect } from 'vitest';

import { JOBS, kb } from '../../src/index.ts';
import { backfill } from '../../src/indexing/index.ts';
import { searchChunks } from '../../src/retrieval/index.ts';
import { type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import {
  type ProposalFixture,
  chunksOf,
  currentVersion,
  insertProposal,
} from '../support/kb-fixtures.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('review-and-versioning');

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});

let deps: TestDeps;
let reviewer = '';

const propose = (fixture: ProposalFixture) => insertProposal(testDb.db, fixture);
const current = (articleId: string) => currentVersion(testDb.db, articleId);
const accept = (proposalId: string) =>
  kb.acceptProposal(deps, proposalId, { reviewer, reason: undefined });

const STANDARD_LIMIT = ['**Standard:** 250 actions', '**Standard:** 1,500 actions'] as const;
const PRO_LIMIT = ['**Pro:** 25,000 actions', '**Pro:** 50,000 actions'] as const;

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the call to be refused');
    },
    (error: unknown) => error,
  );
}

/**
 * Runs the queued `backfill-embeddings` job, as the worker does seconds after a write (C14). Ranked
 * searches here run after it, so a new chunk takes part in both legs of the hybrid search.
 */
async function runWorker() {
  await deps.queue.work(JOBS.backfillEmbeddings, async () => {
    await backfill(deps);
  });
  expect(await deps.queue.drain()).toBeGreaterThan(0);
}

async function expectFound(query: string, articleId: string, versionNo: number) {
  const { hits } = await searchChunks(deps, query);
  expect(hits.find((h) => h.articleId === articleId)).toMatchObject({ versionNo });
}

async function expectNeverFound(articleId: string) {
  const version = await current(articleId);
  const { hits } = await searchChunks(deps, version.title, { k: 100 });
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.map((h) => h.articleId)).not.toContain(articleId);
}

async function versionNumbers(articleId: string): Promise<number[]> {
  const { items } = await kb.listArticleVersions(deps, articleId);
  return items.map((v) => v.versionNo);
}

/** A manual edit through the service, based on the article's current version. */
async function edit(articleId: string, author: string, find: string, replace: string) {
  const version = await current(articleId);
  return kb.editArticle(deps, articleId, {
    baseVersionId: version.id,
    author,
    note: undefined,
    title: version.title,
    category: version.category,
    tags: version.tags,
    bodyMd: version.bodyMd.replace(find, replace),
  });
}

describeSpec(feature, ({ Background, Scenario, ScenarioOutline }) => {
  Background(({ Given, And }) => {
    // The reset lives in this step because vitest-cucumber runs the Background before its
    // BeforeEachScenario hook.
    Given('the knowledge base is seeded with the 30 TaskFlow articles at version 1', async () => {
      await resetDatabase(testDb.url);
      await seedArticles(testDb.db);
      deps = createTestDeps({ db: testDb.db });
      // Like a running system: every seeded article is indexed and embedded.
      await backfill(deps);

      const page = await kb.listArticles(deps, { page: 1, pageSize: 100 });
      expect(page.total).toBe(30);
      expect(page.items.every((a) => a.currentVersion.versionNo === 1)).toBe(true);
    });
    And('the reviewer is "Dana"', () => {
      reviewer = 'Dana';
    });
  });

  Scenario(
    'Accepting a proposal publishes a new version immediately',
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      Given(
        'a pending CHG-004 proposal for kb-024, drafted against version 1, that sets Standard to 1,500 and Pro to 50,000 actions per month',
        async () => {
          proposalId = await propose({
            change: 'CHG-004',
            articleId: 'kb-024',
            replace: [STANDARD_LIMIT, PRO_LIMIT],
          });
        },
      );
      When('Dana accepts it', async () => {
        await accept(proposalId);
      });
      Then('kb-024 is at version 2, created from that proposal by Dana', async () => {
        expect(await current('kb-024')).toMatchObject({
          versionNo: 2,
          source: 'proposal',
          proposalId,
          author: 'Dana',
        });
      });
      And('the proposal is "accepted" and linked to version 2', async () => {
        expect(await kb.getProposal(deps, proposalId)).toMatchObject({
          status: 'accepted',
          reviewer: 'Dana',
          resultingVersionId: (await current('kb-024')).id,
        });
      });
      And(
        'searching the knowledge base for "1,500 actions per month" finds kb-024 version 2',
        async () => {
          await runWorker();
          await expectFound('1,500 actions per month', 'kb-024', 2);
        },
      );
      And("kb-024's history lists version 1 and version 2", async () => {
        expect(await versionNumbers('kb-024')).toEqual([2, 1]);
      });
    },
  );

  ScenarioOutline(
    'Each proposal type is applied as a new version',
    ({ Given, When, Then }, row) => {
      let proposalId = '';
      const proposalFor: Record<string, ProposalFixture> = {
        create: {
          change: 'CHG-002',
          type: 'create',
          content: {
            title: 'Automation Run History',
            category: 'Automations',
            tags: ['automations', 'history'],
            bodyMd: 'Open Automate > Run history to see every automation run on a board.',
          },
        },
        update: {
          change: 'CHG-002',
          articleId: 'kb-026',
          replace: [
            [
              "TaskFlow doesn't keep a history of automation runs.",
              'Open Automate > Run history to see every run.',
            ],
          ],
        },
        archive: { change: 'manual-1', type: 'archive', articleId: 'kb-009' },
      };
      const checks: Record<string, () => Promise<void>> = {
        create: async () => {
          expect(await current('kb-031')).toMatchObject({
            versionNo: 1,
            status: 'active',
            title: 'Automation Run History',
            url: null,
          });
          expect((await kb.getProposal(deps, proposalId)).article).toEqual({
            id: 'kb-031',
            title: 'Automation Run History',
          });
          await runWorker();
          await expectFound('Automation Run History', 'kb-031', 1);
        },
        update: async () => {
          const version = await current('kb-026');
          expect(version.versionNo).toBe(2);
          expect(version.bodyMd).toBe((await kb.getProposal(deps, proposalId)).proposed?.bodyMd);
          expect(version.bodyMd).toContain('Open Automate > Run history to see every run.');
        },
        archive: async () => {
          expect(await current('kb-009')).toMatchObject({ versionNo: 2, status: 'archived' });
          await expectNeverFound('kb-009');
        },
      };

      Given('a pending <type> proposal <target>', async () => {
        proposalId = await propose(proposalFor[String(row.type)]!);
      });
      When('Dana accepts it', async () => {
        await accept(proposalId);
      });
      Then('<result>', async () => {
        await checks[String(row.type)]!();
      });
    },
  );

  Scenario("Edit-and-accept publishes the reviewer's wording", ({ Given, When, Then, And }) => {
    const wording = 'Yes. Open Automate > Run history on the board.';
    const original =
      "Not at the moment. You can see changes made by automations in the board's Activity log, under the user TaskFlow Automations.";
    let proposalId = '';
    Given('a pending CHG-002 proposal for kb-027, drafted against version 1', async () => {
      proposalId = await propose({
        change: 'CHG-002',
        articleId: 'kb-027',
        replace: [[original, 'Yes, in Run history.']],
      });
    });
    When(
      'Dana changes the proposed answer to "Yes. Open Automate > Run history on the board." and accepts',
      async () => {
        const { proposed } = await kb.getProposal(deps, proposalId);
        await kb.acceptProposal(deps, proposalId, {
          reviewer,
          reason: undefined,
          edited: {
            ...proposed!,
            bodyMd: proposed!.bodyMd.replace('Yes, in Run history.', wording),
          },
        });
      },
    );
    Then('kb-027 version 2 contains "Yes. Open Automate > Run history on the board."', async () => {
      const version = await current('kb-027');
      expect(version.versionNo).toBe(2);
      expect(version.bodyMd).toContain(wording);
    });
    And('the proposal is "accepted" and marked as edited by the reviewer', async () => {
      expect(await kb.getProposal(deps, proposalId)).toMatchObject({
        status: 'accepted',
        reviewerEdited: true,
      });
    });
  });

  Scenario(
    "Rejecting records the reviewer's reason and leaves the article unchanged",
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      Given('a pending CHG-001 proposal for kb-023', async () => {
        proposalId = await propose({ articleId: 'kb-023', replace: [['250', '1,000']] });
      });
      When(
        'Dana rejects it with the reason "Tips shouldn\'t repeat plan limit numbers."',
        async () => {
          await kb.rejectProposal(deps, proposalId, {
            reviewer,
            reason: "Tips shouldn't repeat plan limit numbers.",
          });
        },
      );
      Then('the proposal is "rejected" with Dana\'s name and reason', async () => {
        expect(await kb.getProposal(deps, proposalId)).toMatchObject({
          status: 'rejected',
          reviewer: 'Dana',
          reviewReason: "Tips shouldn't repeat plan limit numbers.",
        });
      });
      And('kb-023 is still at version 1', async () => {
        expect((await current('kb-023')).versionNo).toBe(1);
      });
    },
  );

  Scenario('A reason is optional when rejecting', ({ Given, When, Then, And }) => {
    let proposalId = '';
    Given('a pending CHG-001 proposal for kb-023', async () => {
      proposalId = await propose({ articleId: 'kb-023', replace: [['250', '1,000']] });
    });
    When('Dana rejects it without a reason', async () => {
      await kb.rejectProposal(deps, proposalId, { reviewer, reason: undefined });
    });
    Then('the proposal is "rejected" with Dana\'s name and no reason', async () => {
      expect(await kb.getProposal(deps, proposalId)).toMatchObject({
        status: 'rejected',
        reviewer: 'Dana',
        reviewReason: null,
      });
    });
    And('kb-023 is still at version 1', async () => {
      expect((await current('kb-023')).versionNo).toBe(1);
    });
  });

  ScenarioOutline('Only pending proposals can be reviewed', ({ Given, When, Then, And }, row) => {
    let proposalId = '';
    let before: Proposal;
    let refusal: unknown;
    Given('a CHG-001 proposal for kb-024 with status "<status>"', async () => {
      proposalId = await propose({
        articleId: 'kb-024',
        replace: [STANDARD_LIMIT],
        status: row.status as Proposal['status'],
      });
      before = await kb.getProposal(deps, proposalId);
    });
    When('Dana tries to <action> it', async () => {
      refusal = await failureOf(
        row.action === 'accept'
          ? accept(proposalId)
          : kb.rejectProposal(deps, proposalId, { reviewer, reason: 'no' }),
      );
    });
    Then('the review is refused as a conflict', () => {
      expect(refusal).toBeInstanceOf(kb.NotPendingError);
      expect(refusal).toMatchObject({
        code: 'NOT_PENDING',
        details: { status: String(row.status) },
      });
    });
    And("the proposal and kb-024 don't change", async () => {
      expect(await kb.getProposal(deps, proposalId)).toEqual(before);
      expect((await current('kb-024')).versionNo).toBe(1);
      expect(deps.queue.jobs.filter((j) => j.job === JOBS.extractLesson)).toEqual([]);
    });
  });

  Scenario(
    'A proposal drafted against an older version is shown as outdated',
    ({ Given, When, Then, And }) => {
      let fromChg004 = '';
      let fromChg003 = '';
      Given(
        'pending proposals for kb-030 from CHG-004 and from CHG-003, both drafted against version 1',
        async () => {
          fromChg004 = await propose({
            change: 'CHG-004',
            articleId: 'kb-030',
            replace: [['250 actions per month', '1,500 actions per month']],
          });
          fromChg003 = await propose({
            change: 'CHG-003',
            articleId: 'kb-030',
            replace: [['Classic Gantt view with dependencies', 'dependencies in Timeline view']],
          });
        },
      );
      When('Dana accepts the CHG-004 proposal', async () => {
        await accept(fromChg004);
      });
      Then('kb-030 is at version 2', async () => {
        expect((await current('kb-030')).versionNo).toBe(2);
      });
      And(
        'the CHG-003 proposal is shown as outdated, with what changed between version 1 and version 2',
        async () => {
          const proposal = await kb.getProposal(deps, fromChg003);
          expect(proposal).toMatchObject({
            isOutdated: true,
            baseVersion: { versionNo: 1 },
            currentVersion: { versionNo: 2 },
          });
          const latest = await kb.getArticleVersion(deps, 'kb-030', proposal.currentVersion!.id);
          expect(proposal.base?.bodyMd).toContain('250 actions per month');
          expect(latest.bodyMd).toContain('1,500 actions per month');
        },
      );
      And(
        'the CHG-003 proposal\'s stored status is still "pending", because "outdated" is worked out when it is read',
        async () => {
          const { items } = await kb.listProposals(deps, { status: 'pending' });
          expect(items.map((p) => p.id)).toEqual([fromChg003]);
        },
      );
    },
  );

  Scenario(
    'Accepting an outdated proposal is refused instead of overwriting',
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      let refusal: unknown;
      let versionOne = '';
      Given('kb-030 is at version 2', async () => {
        versionOne = (await current('kb-030')).id;
        await edit('kb-030', 'Noa', '250 actions', '1,500 actions');
      });
      And('a pending CHG-003 proposal for kb-030 drafted against version 1', async () => {
        proposalId = await propose({
          change: 'CHG-003',
          articleId: 'kb-030',
          baseVersionId: versionOne,
          replace: [['Classic Gantt view with dependencies', 'dependencies in Timeline view']],
        });
      });
      When('Dana tries to accept the CHG-003 proposal', async () => {
        refusal = await failureOf(accept(proposalId));
      });
      Then('it is refused as outdated', () => {
        expect(refusal).toBeInstanceOf(kb.OutdatedError);
      });
      And('kb-030 stays at version 2', async () => {
        expect((await current('kb-030')).versionNo).toBe(2);
      });
      And('the proposal stays "pending"', async () => {
        expect((await kb.getProposal(deps, proposalId)).status).toBe('pending');
      });
    },
  );

  Scenario(
    'A manual edit made after drafting also makes a proposal outdated',
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      let refusal: unknown;
      Given('a pending CHG-002 proposal for kb-026 drafted against version 1', async () => {
        proposalId = await propose({
          change: 'CHG-002',
          articleId: 'kb-026',
          replace: [['Still stuck?', 'Need help?']],
        });
      });
      And('Noa saves a manual edit to kb-026, creating version 2', async () => {
        const edited = await edit('kb-026', 'Noa', 'common causes', 'usual causes');
        expect(edited.currentVersion.versionNo).toBe(2);
      });
      When('Dana tries to accept the proposal', async () => {
        refusal = await failureOf(accept(proposalId));
      });
      Then('it is refused as outdated', () => {
        expect(refusal).toBeInstanceOf(kb.OutdatedError);
      });
      And('kb-026 stays at version 2', async () => {
        expect((await current('kb-026')).versionNo).toBe(2);
      });
    },
  );

  Scenario("Two editors can't overwrite each other", ({ Given, When, Then, And }) => {
    let opened: Awaited<ReturnType<typeof kb.getArticle>>;
    let refusal: unknown;
    const save = (author: string, labels: string) =>
      kb.editArticle(deps, 'kb-006', {
        baseVersionId: opened.currentVersion.id,
        author,
        note: undefined,
        title: opened.title,
        category: opened.category,
        tags: opened.tags,
        bodyMd: opened.bodyMd.replace('up to 40 labels', labels),
      });

    Given('Noa and Dana both opened kb-006 at version 1', async () => {
      opened = await kb.getArticle(deps, 'kb-006');
      expect(opened.currentVersion.versionNo).toBe(1);
    });
    And('Noa saved an edit, creating version 2', async () => {
      expect((await save('Noa', 'up to 50 labels')).currentVersion.versionNo).toBe(2);
    });
    When('Dana saves her edit', async () => {
      refusal = await failureOf(save('Dana', 'up to 60 labels'));
    });
    Then("Dana's save is refused as outdated", () => {
      expect(refusal).toBeInstanceOf(kb.OutdatedError);
      expect(refusal).toMatchObject({ details: { currentVersionNo: 2 } });
    });
    And("kb-006 version 2 still holds Noa's edit", async () => {
      const version = await current('kb-006');
      expect(version).toMatchObject({ versionNo: 2, author: 'Noa' });
      expect(version.bodyMd).toContain('up to 50 labels');
    });
  });

  Scenario(
    'An accepted proposal goes live even when embedding fails',
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      Given('a pending CHG-004 proposal for kb-024 drafted against version 1', async () => {
        proposalId = await propose({
          change: 'CHG-004',
          articleId: 'kb-024',
          replace: [STANDARD_LIMIT],
        });
      });
      And('the embedding service is failing', () => {
        deps.models.embeddingModel.failing = true;
      });
      When('Dana accepts it', async () => {
        await accept(proposalId);
      });
      Then('kb-024 is at version 2 and the proposal is "accepted"', async () => {
        expect((await current('kb-024')).versionNo).toBe(2);
        expect((await kb.getProposal(deps, proposalId)).status).toBe('accepted');
      });
      And(
        'a keyword search for "1,500 actions per month" finds kb-024 version 2 immediately',
        async () => {
          const { mode } = await searchChunks(deps, '1,500 actions per month');
          expect(mode).toBe('keyword');
          await expectFound('1,500 actions per month', 'kb-024', 2);
        },
      );
      And('kb-024 version 2 is waiting for its embedding', async () => {
        const chunks = await chunksOf(testDb.db, 'kb-024');
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks.every((c) => c.embedding === null)).toBe(true);
      });
    },
  );

  Scenario('The worker fills in missing embeddings later', ({ Given, When, Then }) => {
    Given('kb-024 version 2 is live without an embedding', async () => {
      await edit('kb-024', 'Noa', '250 actions', '1,500 actions');
      expect((await chunksOf(testDb.db, 'kb-024')).every((c) => c.embedding === null)).toBe(true);
    });
    When('the embedding service is available again and the worker backfills', async () => {
      await runWorker();
    });
    Then('kb-024 version 2 has an embedding', async () => {
      const version = await current('kb-024');
      const chunks = await chunksOf(testDb.db, 'kb-024');
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.every((c) => c.versionId === version.id && c.embedding !== null)).toBe(true);
    });
  });

  Scenario(
    'Archived articles stay in history but can never be cited',
    ({ Given, When, Then, And }) => {
      let proposalId = '';
      Given(
        'a pending archive proposal for kb-009 from a manual change, drafted against version 1',
        async () => {
          proposalId = await propose({ change: 'manual-1', type: 'archive', articleId: 'kb-009' });
        },
      );
      When('Dana accepts it', async () => {
        await accept(proposalId);
      });
      Then('kb-009 is at version 2 with status "archived"', async () => {
        expect(await current('kb-009')).toMatchObject({ versionNo: 2, status: 'archived' });
      });
      And("version 1 is still in kb-009's history", async () => {
        expect(await versionNumbers('kb-009')).toEqual([2, 1]);
      });
      And('no knowledge-base search returns kb-009', async () => {
        await expectNeverFound('kb-009');
      });
    },
  );

  Scenario(
    'Rollback creates a new version copied from an older one',
    ({ Given, When, Then, And }) => {
      let original: typeof articleVersions.$inferSelect;
      let history: (typeof articleVersions.$inferSelect)[];
      const rows = () =>
        testDb.db
          .select()
          .from(articleVersions)
          .where(eq(articleVersions.articleId, 'kb-024'))
          .orderBy(articleVersions.versionNo);

      Given('kb-024 is at version 2 saying "**Standard:** 1,500 actions per month"', async () => {
        original = await current('kb-024');
        await edit('kb-024', 'Noa', '**Standard:** 250', '**Standard:** 1,500');
        expect((await current('kb-024')).bodyMd).toContain('**Standard:** 1,500 actions per month');
        history = await rows();
      });
      When('Dana rolls kb-024 back to version 1', async () => {
        await kb.rollbackArticle(deps, 'kb-024', {
          baseVersionId: (await current('kb-024')).id,
          toVersionId: original.id,
          author: reviewer,
          note: undefined,
        });
      });
      Then('kb-024 is at version 3 with the text of version 1 and source "rollback"', async () => {
        expect(await current('kb-024')).toMatchObject({
          versionNo: 3,
          bodyMd: original.bodyMd,
          source: 'rollback',
          rolledBackFromVersionId: original.id,
        });
      });
      And("versions 1 and 2 are unchanged in kb-024's history", async () => {
        expect((await rows()).slice(0, 2)).toEqual(history);
      });
      And(
        'searching the knowledge base for "250 actions per month" finds kb-024 version 3',
        async () => {
          await runWorker();
          await expectFound('250 actions per month', 'kb-024', 3);
        },
      );
    },
  );

  Scenario('Rolling back an archive restores the article', ({ Given, When, Then }) => {
    let originalId = '';
    Given('kb-009 is archived at version 2', async () => {
      originalId = (await current('kb-009')).id;
      const archived = await kb.archiveArticle(deps, 'kb-009', {
        baseVersionId: originalId,
        author: 'Noa',
        note: undefined,
      });
      expect(archived).toMatchObject({ status: 'archived', currentVersion: { versionNo: 2 } });
    });
    When('Dana rolls kb-009 back to version 1', async () => {
      await kb.rollbackArticle(deps, 'kb-009', {
        baseVersionId: (await current('kb-009')).id,
        toVersionId: originalId,
        author: reviewer,
        note: undefined,
      });
    });
    Then('kb-009 is at version 3, active and searchable again', async () => {
      const version = await current('kb-009');
      expect(version).toMatchObject({ versionNo: 3, status: 'active' });
      await runWorker();
      await expectFound(version.title, 'kb-009', 3);
    });
  });
});
