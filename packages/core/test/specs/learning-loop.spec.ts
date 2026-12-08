import {
  articleVersions,
  articles,
  lessonSources,
  proposalLessons,
  proposals,
  reviewLessons,
  seedArticles,
} from '@kb/db';
import { count, eq, inArray } from '@kb/db/orm';
import type { ChangeType, ProposalEdit } from '@kb/shared';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { processChange } from '../../src/changes/index.ts';
import { JOBS, kb } from '../../src/index.ts';
import { backfill } from '../../src/indexing/index.ts';
import { MAX_APPLIED_LESSONS, extractLesson } from '../../src/lessons/index.ts';
import {
  type FakeModelProvider,
  type TestDeps,
  createFakeModelProvider,
  createTestDeps,
  hashEmbedding,
} from '../../src/testing/index.ts';
import {
  type ChangeScript,
  articleIdIn,
  currentVersion,
  editsReply,
  insertFeedChange,
  insertLesson,
  normalizedFor,
  promptText,
  proposalsOf,
  scriptChangeModels,
  updateAction,
} from '../support/change-fixtures.ts';
import { insertProposal } from '../support/kb-fixtures.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('learning-loop');

/**
 * Step definitions for specs/learning-loop.feature (see specs/README.md, "Running the specs"):
 * review actions that queue lesson extraction, lesson extraction, retrieval and compliance.
 */

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
});

afterAll(async () => {
  await testDb?.stop();
});

const KB023_TIP = 'your plan includes 250 automation actions per month';
const KB024_STANDARD = '**Standard:** 250 actions per month';

/** A kb-023 tip edit; `n` makes drafts distinguishable. */
function kb023Edit(replace: string): ProposalEdit {
  return { find: KB023_TIP, replace, reason: 'CHG-004 sets Standard to 1,500' };
}

/** CHG-004 → update kb-023 and kb-024. */
function chg004Script(overrides: Partial<ChangeScript> = {}): ChangeScript {
  return {
    normalized: normalizedFor('CHG-004'),
    affected: {
      'kb-023': { quote: KB023_TIP },
      'kb-024': { quote: KB024_STANDARD },
    },
    plan: [
      updateAction('kb-023', 'the Standard plan limit rises to 1,500'),
      updateAction('kb-024', 'the Standard plan limit rises to 1,500'),
    ],
    drafts: {
      'kb-023': [editsReply(kb023Edit('your plan includes 1,500 automation actions per month'))],
      'kb-024': [
        editsReply({
          find: KB024_STANDARD,
          replace: '**Standard:** 1,500 actions per month',
          reason: 'CHG-004',
        }),
      ],
    },
    ...overrides,
  };
}

/** The text the change graph embeds to retrieve lessons for CHG-004 (see graph.ts, `lessons`). */
function chg004LessonQuery(): string {
  const normalized = normalizedFor('CHG-004');
  return `${normalized.title}\n${normalized.facts.join('\n')}`;
}

function cosine(a: number[], b: number[]): number {
  return a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);
}

async function appliedLessonIds(proposalIds: string[]): Promise<string[]> {
  if (proposalIds.length === 0) return [];
  const rows = await testDb.db
    .select({ lessonId: proposalLessons.lessonId })
    .from(proposalLessons)
    .where(inArray(proposalLessons.proposalId, proposalIds));
  return [...new Set(rows.map((r) => r.lessonId))];
}

/** The lesson numbered `#n` in a prompt's "Reviewer rules" list. */
function ruleNumbered(prompt: string, n: number): string {
  const rule = new RegExp(`^#${n} (.+)$`, 'm').exec(prompt)?.[1];
  if (!rule) throw new Error(`no rule #${n} in the prompt`);
  return rule;
}

describeSpec(feature, ({ Background, Scenario, ScenarioOutline, BeforeEachScenario }) => {
  let deps: TestDeps;
  let reviewer = '';

  async function freshKnowledgeBase() {
    await resetDatabase(testDb.url);
    await seedArticles(testDb.db);
    deps = createTestDeps({ db: testDb.db });
    await backfill(deps);
  }

  /** Processes CHG-004 with the given script; returns the models and the change id. */
  async function processChg004(
    script: ChangeScript,
  ): Promise<{ models: FakeModelProvider; changeId: string; proposalIds: string[] }> {
    const models = scriptChangeModels(script);
    const changeId = await insertFeedChange(testDb.db, 'CHG-004');
    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);
    return { models, changeId, proposalIds: result.proposalIds };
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
    And('the reviewer is "Dana"', () => {
      reviewer = 'Dana';
    });
  });

  ScenarioOutline(
    'Rejections with a reason and edits queue lesson extraction, nothing else does',
    ({ Given, When, Then }, { action, queued }) => {
      let proposalId = '';
      const reviewActions: Record<string, () => Promise<unknown>> = {
        'rejects it with the reason "Tips shouldn\'t repeat plan limits."': () =>
          kb.rejectProposal(deps, proposalId, {
            reviewer,
            reason: "Tips shouldn't repeat plan limits.",
          }),
        'rejects it without a reason': () =>
          kb.rejectProposal(deps, proposalId, { reviewer, reason: undefined }),
        'edits it and accepts': async () => {
          const { proposed } = await kb.getProposal(deps, proposalId);
          if (!proposed) throw new Error('the update proposal has no content');
          const bodyMd = proposed.bodyMd.replace(
            'your plan includes 1,000 automation actions per month',
            "see 'Automation actions and monthly limits' for your plan's monthly actions",
          );
          expect(bodyMd).not.toBe(proposed.bodyMd);
          return kb.acceptProposal(deps, proposalId, {
            reviewer,
            reason: undefined,
            edited: { ...proposed, bodyMd },
          });
        },
        'accepts it unchanged': () =>
          kb.acceptProposal(deps, proposalId, { reviewer, reason: undefined }),
      };
      const expectedJobs: Record<string, { kind: 'rejected' | 'edited' } | null> = {
        'is queued with feedback kind "rejected"': { kind: 'rejected' },
        'is queued with feedback kind "edited"': { kind: 'edited' },
        'is not queued': null,
      };

      Given('a pending CHG-001 proposal for kb-023', async () => {
        await insertFeedChange(testDb.db, 'CHG-001', { status: 'proposed' });
        proposalId = await insertProposal(testDb.db, {
          change: 'CHG-001',
          articleId: 'kb-023',
          replace: [
            [
              'your plan includes 250 automation actions per month',
              'your plan includes 1,000 automation actions per month',
            ],
          ],
        });
      });

      When('Dana <action>', async () => {
        await reviewActions[String(action)]!();
      });

      Then('lesson extraction <queued>', () => {
        const expected = expectedJobs[String(queued)];
        expect(expected).toBeDefined();
        expect(deps.queue.jobsNamed(JOBS.extractLesson).map((j) => j.payload)).toEqual(
          expected ? [{ proposalId, kind: expected.kind }] : [],
        );
      });
    },
  );

  Scenario('A lesson records where it came from', ({ Given, When, Then, And }) => {
    const rule = 'Point readers to the limits article instead of repeating plan limit numbers.';
    let proposalId = '';
    let lessonId: string | null = null;
    let models: FakeModelProvider;

    Given(
      'the lesson extractor returns the rule "Point readers to the limits article instead of repeating plan limit numbers."',
      () => {
        models = createFakeModelProvider({
          chat: { lesson: [{ noLesson: false, rule, scope: ['update'], explanation: 'scripted' }] },
        });
      },
    );

    When("lesson extraction runs for Dana's rejected CHG-001 proposal for kb-023", async () => {
      const changeId = await insertFeedChange(testDb.db, 'CHG-001');
      const base = await currentVersion(testDb.db, 'kb-023');
      const [row] = await testDb.db
        .insert(proposals)
        .values({
          changeId,
          type: 'update',
          articleId: 'kb-023',
          baseVersionId: base.id,
          proposed: null,
          edits: [kb023Edit('your plan includes 1,000 automation actions per month')],
          rationale: 'kb-023 states the old Standard limit.',
          status: 'rejected',
          reviewer,
          reviewReason: "Tips shouldn't repeat plan limit numbers, they go stale.",
          reviewedAt: deps.clock.now(),
        })
        .returning({ id: proposals.id });
      proposalId = row?.id ?? '';
      ({ lessonId } = await extractLesson(createTestDeps({ db: testDb.db, models }), {
        proposalId,
        kind: 'rejected',
      }));
      // The extractor saw the reviewer's reason as delimited data.
      expect(promptText(models.model('lesson').calls[0] ?? [])).toContain(
        "<reason>\nTips shouldn't repeat plan limit numbers, they go stale.\n</reason>",
      );
    });

    Then('an active lesson with that rule is stored with an embedding', async () => {
      const [lesson] = await testDb.db
        .select()
        .from(reviewLessons)
        .where(eq(reviewLessons.id, lessonId ?? ''));
      expect(lesson).toMatchObject({ rule, status: 'active', scope: ['update'] });
      expect(lesson?.embedding).toHaveLength(768);
      expect(models.embeddingRequests).toEqual(['document']);
    });

    And('it is linked to the rejected kb-023 proposal with feedback kind "rejected"', async () => {
      const sources = await testDb.db
        .select()
        .from(lessonSources)
        .where(eq(lessonSources.lessonId, lessonId ?? ''));
      expect(sources).toEqual([expect.objectContaining({ proposalId, kind: 'rejected' })]);
    });
  });

  Scenario(
    'Relevant lessons are given to drafting and recorded on the proposals',
    ({ Given, When, Then, And }) => {
      const rule = 'When a plan limit changes, point readers to the limits article in tips.';
      let lessonId = '';
      let run: Awaited<ReturnType<typeof processChg004>>;

      Given('an active lesson scoped to change type "update"', async () => {
        lessonId = await insertLesson(testDb.db, { rule, scope: ['update'] });
      });

      When('CHG-004 is processed', async () => {
        run = await processChg004(chg004Script({ compliance: { 'kb-023': [[]], 'kb-024': [[]] } }));
      });

      Then(
        'the plan and draft steps receive the lesson as a reviewer rule that must be followed',
        () => {
          const rules = `<reviewer_rules>\n#1 ${rule}\n</reviewer_rules>`;
          const plans = run.models.model('plan').calls.map(promptText);
          const drafts = run.models.model('draft').calls.map(promptText);
          expect(plans).toHaveLength(1);
          expect(drafts).toHaveLength(2);
          for (const prompt of plans)
            expect(prompt).toContain(`Reviewer rules (must follow):\n${rules}`);
          // Drafting applies a rule only where its "When …" condition fits the article (C20).
          for (const prompt of drafts) {
            expect(prompt).toContain('Apply a rule only if its condition clearly fits');
            expect(prompt).toContain(`must keep stating it.\n${rules}`);
          }
        },
      );

      And('each CHG-004 proposal records the lesson as applied', async () => {
        expect(run.proposalIds).toHaveLength(2);
        for (const proposalId of run.proposalIds) {
          expect(await appliedLessonIds([proposalId])).toEqual([lessonId]);
        }
      });
    },
  );

  ScenarioOutline('Lessons are filtered by change type only', ({ Given, When, Then }, examples) => {
    let lessonId = '';
    let run: Awaited<ReturnType<typeof processChg004>>;

    Given(
      'an active lesson scoped to change type "<scope>", about the Plans & Billing category',
      async () => {
        lessonId = await insertLesson(testDb.db, {
          rule: 'When a Plans & Billing article lists plan limits, keep them in one table.',
          scope: [examples.scope as ChangeType],
          // As similar to CHG-004 as a lesson can be: only the scope can keep it out.
          embedText: chg004LessonQuery(),
        });
      },
    );

    When('CHG-004, a change of type "update", is processed', async () => {
      run = await processChg004(chg004Script({ compliance: { 'kb-023': [[]], 'kb-024': [[]] } }));
    });

    Then('the lesson <applied>', async () => {
      const applied = await appliedLessonIds(run.proposalIds);
      if (examples.applied === 'is applied') expect(applied).toEqual([lessonId]);
      else expect(applied).toEqual([]);
    });
  });

  Scenario('Only the most relevant lessons are applied', ({ Given, When, Then }) => {
    let lessons: { id: string; similarity: number }[] = [];
    let run: Awaited<ReturnType<typeof processChg004>>;

    Given('8 active lessons scoped to change type "update"', async () => {
      const topics = [
        'Standard plan automation actions per month limit',
        'Pro plan 50,000 actions per month',
        'Enterprise plan 250,000 actions',
        'automation and integration actions limits December 1, 2026',
        'Standard plan 1,500 actions',
        'guests on shareable boards',
        'Classic Gantt view retired',
        'Timeline view dependencies',
      ];
      const query = hashEmbedding(chg004LessonQuery());
      lessons = [];
      for (const [i, topic] of topics.entries()) {
        const id = await insertLesson(testDb.db, {
          rule: `When writing about ${topic}, follow rule ${i + 1}.`,
          scope: ['update'],
          embedText: topic,
        });
        lessons.push({ id, similarity: cosine(query, hashEmbedding(topic)) });
      }
    });

    When('CHG-004 is processed', async () => {
      run = await processChg004(chg004Script({ compliance: { 'kb-023': [[]], 'kb-024': [[]] } }));
    });

    Then('at most 5 lessons are applied, the ones most similar to CHG-004', async () => {
      const mostSimilar = [...lessons]
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, MAX_APPLIED_LESSONS)
        .map((l) => l.id);
      const applied = await appliedLessonIds(run.proposalIds);
      expect(applied).toHaveLength(5);
      expect(new Set(applied)).toEqual(new Set(mostSimilar));
    });
  });

  Scenario(
    'A draft that breaks an applied lesson is regenerated once',
    ({ Given, And, When, Then }) => {
      let script: ChangeScript;
      let run: Awaited<ReturnType<typeof processChg004>>;
      const second = kb023Edit('your plan includes a monthly number of automation actions');

      Given('lesson #3 is applied to CHG-004', async () => {
        for (const n of [1, 2, 3]) {
          await insertLesson(testDb.db, {
            rule: `When a limit changes, follow reviewer rule ${n}.`,
            scope: ['update'],
          });
        }
      });

      And(
        "the compliance check finds that the first draft for kb-023 breaks lesson #3 and the second doesn't",
        () => {
          script = chg004Script({
            drafts: {
              ...chg004Script().drafts,
              'kb-023': [
                editsReply(kb023Edit('your plan includes 1,500 automation actions per month')),
                editsReply(second),
              ],
            },
            compliance: { 'kb-023': [[3], []], 'kb-024': [[]] },
          });
        },
      );

      When('CHG-004 is processed', async () => {
        run = await processChg004(script);
      });

      Then('the kb-023 draft is regenerated once, naming lesson #3', () => {
        const prompts = run.models
          .model('draft')
          .calls.map(promptText)
          .filter((p) => articleIdIn(p) === 'kb-023');
        expect(prompts).toHaveLength(2);
        expect(prompts[1]).toContain('It breaks reviewer rule #3: breaks rule #3');
      });

      And('the kb-023 proposal is saved without a warning', async () => {
        const [proposal] = await proposalsOf(testDb.db, run.changeId, 'kb-023');
        expect(proposal).toMatchObject({ status: 'pending', warnings: [], edits: [second] });
      });
    },
  );

  Scenario(
    'A draft that still breaks a lesson is saved with a visible warning',
    ({ Given, And, When, Then }) => {
      let script: ChangeScript;
      let run: Awaited<ReturnType<typeof processChg004>>;
      const lessonIds = new Map<string, string>();

      Given('lesson #3 is applied to CHG-004', async () => {
        for (const n of [1, 2, 3]) {
          const rule = `When a limit changes, follow reviewer rule ${n}.`;
          lessonIds.set(rule, await insertLesson(testDb.db, { rule, scope: ['update'] }));
        }
      });

      And('the compliance check finds that both drafts for kb-023 break lesson #3', () => {
        script = chg004Script({ compliance: { 'kb-023': [[3], [3]], 'kb-024': [[]] } });
      });

      When('CHG-004 is processed', async () => {
        run = await processChg004(script);
      });

      Then('the kb-023 proposal is saved as "pending"', async () => {
        const [proposal] = await proposalsOf(testDb.db, run.changeId, 'kb-023');
        expect(proposal?.status).toBe('pending');
      });

      And(
        'it shows the warning "may conflict with lesson #3" for the reviewer to decide',
        async () => {
          const [proposal] = await proposalsOf(testDb.db, run.changeId, 'kb-023');
          const third = ruleNumbered(promptText(run.models.model('plan').calls[0] ?? []), 3);
          expect(proposal?.warnings).toEqual([
            {
              kind: 'lesson_conflict',
              lessonId: lessonIds.get(third),
              message: expect.stringContaining('may conflict with lesson #3') as string,
            },
          ]);
        },
      );
    },
  );
});
