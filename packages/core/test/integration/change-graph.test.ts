/**
 * Graph-path tests of the change graph (D9) with scripted models on a real Postgres: no impact,
 * update (+ idempotent retry), create, archive, corrections (by id, in words, a mere mention),
 * unusable model replies (one retry, then handled locally), regenerate.
 * Validation retry/drop and compliance warnings are covered by the Gherkin specs
 * (proposals.spec.ts, learning-loop.spec.ts).
 */
import { type DbExecutor, productChanges, proposalLessons, proposals, seedArticles } from '@kb/db';
import { eq } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyEdits, processChange, regenerateProposal } from '../../src/changes/index.ts';
import { LlmNotConfiguredError } from '../../src/errors.ts';
import { backfill } from '../../src/indexing/index.ts';
import { createTestDeps, publishVersionFixture } from '../../src/testing/index.ts';
import {
  FEED_CHANGES,
  type ChangeScript,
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

// `kb.markSupersededForChange` is B1's; until it lands, a minimal stand-in with the documented
// behaviour (pending proposals of the change become superseded) lets the correction paths run.
vi.mock('../../src/kb/index.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { proposals } = await import('@kb/db');
  const { and, eq } = await import('@kb/db/orm');
  return {
    ...actual,
    markSupersededForChange: async (executor: DbExecutor, changeId: string) => {
      const rows = await executor
        .update(proposals)
        .set({ status: 'superseded' })
        .where(and(eq(proposals.changeId, changeId), eq(proposals.status, 'pending')))
        .returning({ id: proposals.id });
      return rows.length;
    },
  };
});

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
});

afterAll(async () => {
  await testDb?.stop();
});

beforeEach(async () => {
  await resetDatabase(testDb.url);
  await seedArticles(testDb.db);
  await backfill(createTestDeps({ db: testDb.db }));
});

const KB024_STANDARD = '**Standard:** 250 actions per month';
const KB024_PRO = '**Pro:** 25,000 actions per month';

/** CHG-001 → update kb-024 (Standard and Pro limits). */
function chg001Script(overrides: Partial<ChangeScript> = {}): ChangeScript {
  return {
    normalized: normalizedFor('CHG-001'),
    affected: { 'kb-024': { quote: KB024_STANDARD } },
    plan: [updateAction('kb-024', 'Standard plan: from 250 to 1,000 actions per month.')],
    drafts: {
      'kb-024': [
        editsReply(
          {
            find: KB024_STANDARD,
            replace: '**Standard:** 1,000 actions per month',
            reason: 'CHG-001',
          },
          { find: KB024_PRO, replace: '**Pro:** 50,000 actions per month', reason: 'CHG-001' },
        ),
      ],
    },
    ...overrides,
  };
}

async function changeRow(changeId: string) {
  const [row] = await testDb.db
    .select()
    .from(productChanges)
    .where(eq(productChanges.id, changeId));
  if (!row) throw new Error('change missing');
  return row;
}

describe('processChange', () => {
  it('refuses to run without an LLM key', async () => {
    const deps = createTestDeps({ db: testDb.db, llmConfigured: false });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    await expect(processChange(deps, changeId)).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });

  it('no impact: nothing affected → no proposal, status no_impact, facts stored', async () => {
    const models = scriptChangeModels({
      normalized: normalizedFor('CHG-001'),
      affected: {},
      plan: [],
    });
    const deps = createTestDeps({ db: testDb.db, models });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const result = await processChange(deps, changeId);

    expect(result).toEqual({ status: 'no_impact', proposalIds: [], droppedDrafts: [] });
    expect(await proposalsOf(testDb.db, changeId)).toHaveLength(0);
    const change = await changeRow(changeId);
    expect(change.status).toBe('no_impact');
    expect(change.normalized).toMatchObject({ title: 'Higher monthly automation limits' });
    expect(models.model('draft').calls).toHaveLength(0);
  });

  it('update: edits applied by code to the base version, with rationale, evidence and trace', async () => {
    const models = scriptChangeModels(chg001Script());
    const deps = createTestDeps({ db: testDb.db, models });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    const base = await currentVersion(testDb.db, 'kb-024');

    const result = await processChange(deps, changeId);

    expect(result.status).toBe('proposed');
    const [proposal] = await proposalsOf(testDb.db, changeId);
    expect(proposal).toMatchObject({
      type: 'update',
      status: 'pending',
      articleId: 'kb-024',
      baseVersionId: base.id,
      rationale: 'kb-024 states the old limits.',
      warnings: [],
    });
    const expected = applyEdits(base.bodyMd, proposal?.edits ?? []);
    expect(expected.ok && proposal?.proposed?.bodyMd).toBe(expected.ok ? expected.body : false);
    expect(proposal?.proposed?.bodyMd).toContain('**Enterprise:** 250,000 actions per month');
    expect(proposal?.evidence).toEqual([
      { source: 'change', quote: 'Standard plan: from 250 to 1,000 actions per month.' },
      { source: 'article', articleId: 'kb-024', quote: KB024_STANDARD },
    ]);
    const steps = proposal?.trace?.map((s) => s.name) ?? [];
    expect(steps).toEqual(
      expect.arrayContaining([
        'normalize',
        'lessons',
        'candidates',
        'screen:kb-024',
        'plan',
        'draft:kb-024',
        'validate:kb-024',
      ]),
    );
    // Drafting is date-aware (D9).
    const draftPrompt = promptText(models.model('draft').calls[0] ?? []);
    expect(draftPrompt).toContain('Today is 2026-12-07');
    // Drafting sees the release note itself, as data, not only the normalized facts.
    expect(draftPrompt).toContain(
      `<release_note>\n${FEED_CHANGES['CHG-001'].description}\n</release_note>`,
    );
    expect(promptText(models.model('screen').calls[0] ?? [])).toContain('Today is 2026-12-07');
    expect((await changeRow(changeId)).status).toBe('proposed');
  });

  it('a retried change replaces its pending proposals instead of adding more', async () => {
    const deps = createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const first = await processChange(deps, changeId);
    const second = await processChange(deps, changeId);

    const saved = await proposalsOf(testDb.db, changeId);
    expect(saved.map((p) => p.id)).toEqual(second.proposalIds);
    expect(second.proposalIds).not.toEqual(first.proposalIds);
  });

  it('create: a new article drafted with a sibling of the same category as style example', async () => {
    const newArticle = {
      title: 'Automation Run History',
      category: 'Automations',
      tags: ['automations', 'history'],
      bodyMd: 'Open it from **Automate** > **Run history**.',
    };
    const models = scriptChangeModels({
      normalized: {
        ...normalizedFor('CHG-001'),
        title: 'Automation Run History',
        changeType: 'new_feature',
      },
      affected: {},
      plan: [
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
      drafts: { new: [newArticle] },
    });
    const deps = createTestDeps({ db: testDb.db, models });
    const changeId = await insertFeedChange(testDb.db, 'CHG-002');

    await processChange(deps, changeId);

    const [proposal] = await proposalsOf(testDb.db, changeId);
    expect(proposal).toMatchObject({
      type: 'create',
      articleId: null,
      baseVersionId: null,
      proposed: newArticle,
      edits: [],
      evidence: [{ source: 'change', quote: 'Open it from Automate > Run history.' }],
    });
    const prompt = promptText(models.model('draft').calls[0] ?? []);
    expect(prompt).toContain('Style example');
    expect(prompt).toMatch(/category: Automations/);
  });

  it('archive: a manual change archives an article and gets its title and type from normalize', async () => {
    const models = scriptChangeModels({
      normalized: {
        ...normalizedFor('CHG-001'),
        title: 'Retire the 2024 guest-sharing article',
        changeType: 'deprecation',
        plans: [],
        searchQueries: ['sharing a board with people outside your team', 'guests shareable board'],
      },
      affected: { 'kb-009': { how: 'obsolete', quote: 'Guests have view-only access.' } },
      plan: [
        {
          type: 'archive',
          articleId: 'kb-009',
          title: null,
          category: null,
          replacementArticleId: 'kb-008',
          changeQuote: 'guests can now edit items assigned to them',
          rationale: 'kb-009 contradicts the newer guest articles.',
        },
      ],
    });
    const deps = createTestDeps({ db: testDb.db, models });
    const [manual] = await testDb.db
      .insert(productChanges)
      .values({
        source: 'manual',
        externalId: 'manual-1',
        description:
          "Retire the 2024 article 'Sharing a board with people outside your team': guests can now edit items assigned to them, as 'Invite guests to a shareable board' explains.",
        publishedAt: deps.clock.now(),
        author: 'Dana',
      })
      .returning({ id: productChanges.id });
    if (!manual) throw new Error('insert failed');
    const base = await currentVersion(testDb.db, 'kb-009');

    const result = await processChange(deps, manual.id);

    expect(result.status).toBe('proposed');
    const [proposal] = await proposalsOf(testDb.db, manual.id);
    expect(proposal).toMatchObject({
      type: 'archive',
      articleId: 'kb-009',
      baseVersionId: base.id,
      proposed: null,
      rationale: 'kb-009 contradicts the newer guest articles. Readers should use kb-008 instead.',
    });
    expect(await changeRow(manual.id)).toMatchObject({
      title: 'Retire the 2024 guest-sharing article',
      changeType: 'deprecation',
    });
  });

  it('retries an update whose resulting article breaks the content limits (C3)', async () => {
    const base = await currentVersion(testDb.db, 'kb-024');
    const valid = editsReply({
      find: KB024_STANDARD,
      replace: '**Standard:** 1,000 actions per month',
      reason: 'CHG-001',
    });
    const models = scriptChangeModels(
      chg001Script({
        drafts: {
          'kb-024': [editsReply({ find: base.bodyMd, replace: ' ', reason: 'empties it' }), valid],
        },
      }),
    );
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    const prompts = models.model('draft').calls.map(promptText);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('The resulting article is invalid');
    const [proposal] = await proposalsOf(testDb.db, changeId);
    expect(proposal?.edits).toEqual(valid.edits);
  });

  it('drops a new article that breaks the content limits twice and records why', async () => {
    const tooManyTags = {
      title: 'Automation Run History',
      category: 'Automations',
      tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`),
      bodyMd: 'Body.',
    };
    const models = scriptChangeModels({
      normalized: { ...normalizedFor('CHG-001'), changeType: 'new_feature' },
      affected: {},
      plan: [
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
      drafts: { new: [tooManyTags] },
    });
    const changeId = await insertFeedChange(testDb.db, 'CHG-002');

    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    expect(result.status).toBe('no_impact');
    expect(result.droppedDrafts).toHaveLength(1);
    expect(models.model('draft').calls).toHaveLength(2);
    expect(await proposalsOf(testDb.db, changeId)).toHaveLength(0);
    expect((await changeRow(changeId)).error).toMatch(
      /Draft for a new article dropped: The resulting article is invalid:[\s\S]*tags/,
    );
  });

  it('never archives for a change that takes effect after today: updates with a notice instead', async () => {
    const notice =
      '**Classic Gantt will be retired on January 15, 2027.**\n\nClassic Gantt view shows';
    const models = scriptChangeModels({
      normalized: {
        ...normalizedFor('CHG-001'),
        title: 'Classic Gantt view retired',
        changeType: 'deprecation',
        effectiveDates: [{ date: '2027-01-15', what: 'Classic Gantt retired' }],
        searchQueries: ['Classic Gantt view', 'Gantt chart dependencies critical path'],
      },
      affected: { 'kb-019': { how: 'obsolete', quote: 'Classic Gantt view shows your items' } },
      plan: [
        {
          type: 'archive',
          articleId: 'kb-019',
          title: null,
          category: null,
          replacementArticleId: null,
          changeQuote: 'The Classic Gantt view will be retired on January 15, 2027.',
          rationale: 'Classic Gantt is being retired.',
        },
      ],
      drafts: {
        'kb-019': [
          editsReply({ find: 'Classic Gantt view shows', replace: notice, reason: 'notice' }),
        ],
      },
    });
    const changeId = await insertFeedChange(testDb.db, 'CHG-003');

    await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    const [proposal] = await proposalsOf(testDb.db, changeId);
    expect(proposal?.type).toBe('update');
    expect(proposal?.rationale).toContain('Not archived: the change takes effect on 2027-01-15');
    expect(proposal?.proposed?.bodyMd).toContain('will be retired on January 15, 2027');
    expect(proposal?.trace?.find((s) => s.name === 'plan:checked')?.output).toEqual({
      skipped: [],
      deferred: ['kb-019'],
    });
  });

  it('treats an update that changes nothing as a validation error (C3)', async () => {
    const valid = editsReply({
      find: KB024_STANDARD,
      replace: '**Standard:** 1,000 actions per month',
      reason: 'CHG-001',
    });
    const models = scriptChangeModels(
      chg001Script({ drafts: { 'kb-024': [editsReply(), valid] } }),
    );
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    const prompts = models.model('draft').calls.map(promptText);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('The edits change nothing');
    expect((await proposalsOf(testDb.db, changeId))[0]?.edits).toEqual(valid.edits);
  });

  it('retries a new article whose title or category is not the planned one', async () => {
    const planned = {
      title: 'Automation Run History',
      category: 'Automations',
      tags: ['automations'],
      bodyMd: 'Open it from **Automate** > **Run history**.',
    };
    const models = scriptChangeModels({
      normalized: { ...normalizedFor('CHG-001'), changeType: 'new_feature' },
      affected: {},
      plan: [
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
      drafts: { new: [{ ...planned, title: 'Run logs', category: 'Boards' }, planned] },
    });
    const changeId = await insertFeedChange(testDb.db, 'CHG-002');

    await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    const prompts = models.model('draft').calls.map(promptText);
    expect(prompts[1]).toContain(
      'not the planned one: use the planned title "Automation Run History"; use the planned category Automations',
    );
    expect((await proposalsOf(testDb.db, changeId))[0]?.proposed).toEqual(planned);
  });

  it('skips plan actions that name an article outside the candidates', async () => {
    const models = scriptChangeModels(
      chg001Script({ plan: [updateAction('kb-999', 'x'), updateAction('kb-024', 'x')] }),
    );
    const deps = createTestDeps({ db: testDb.db, models });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    await processChange(deps, changeId);

    const saved = await proposalsOf(testDb.db, changeId);
    expect(saved.map((p) => p.articleId)).toEqual(['kb-024']);
    expect(saved[0]?.trace?.find((s) => s.name === 'plan:checked')?.output).toMatchObject({
      skipped: [{ why: 'not one of the candidate articles' }],
    });
  });

  it('correction by id: supersedes the earlier pending proposals and drafts from both notes', async () => {
    const original = await insertFeedChange(testDb.db, 'CHG-001');
    await processChange(
      createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) }),
      original,
    );

    const models = scriptChangeModels(
      chg001Script({
        normalized: normalizedFor('CHG-004'),
        drafts: {
          'kb-024': [
            editsReply(
              {
                find: KB024_STANDARD,
                replace: '**Standard:** 1,500 actions per month',
                reason: 'CHG-004',
              },
              { find: KB024_PRO, replace: '**Pro:** 50,000 actions per month', reason: 'CHG-001' },
            ),
          ],
        },
      }),
    );
    const correction = await insertFeedChange(testDb.db, 'CHG-004', {
      supersedesChangeId: original,
    });

    await processChange(createTestDeps({ db: testDb.db, models }), correction);

    expect((await proposalsOf(testDb.db, original)).map((p) => p.status)).toEqual(['superseded']);
    const [proposal] = await proposalsOf(testDb.db, correction);
    expect(proposal?.status).toBe('pending');
    expect(proposal?.proposed?.bodyMd).toContain('**Standard:** 1,500 actions per month');
    const normalizePrompt = promptText(models.model('normalize').calls[0] ?? []);
    expect(normalizePrompt).toContain(
      'This note may correct CHG-001 (it mentions its id). Decide:',
    );
    expect(normalizePrompt).toContain('<earlier_note>');
    expect(normalizePrompt).toContain(FEED_CHANGES['CHG-001'].description);
  });

  it('correction in words: detected by normalize, normalized again with both notes, recorded', async () => {
    const original = await insertFeedChange(testDb.db, 'CHG-001');
    await processChange(
      createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) }),
      original,
    );

    const models = scriptChangeModels(chg001Script({ normalized: normalizedFor('CHG-004') }));
    const deps = createTestDeps({ db: testDb.db, models });
    const [manual] = await testDb.db
      .insert(productChanges)
      .values({
        source: 'manual',
        externalId: 'manual-correction',
        description:
          'Correction to the November 16 announcement: the Standard plan limit rises to 1,500 actions per month, not 1,000.',
        publishedAt: deps.clock.now(),
        author: 'Dana',
      })
      .returning({ id: productChanges.id });
    if (!manual) throw new Error('insert failed');

    await processChange(deps, manual.id);

    const calls = models.model('normalize').calls.map(promptText);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('CHG-001 (published 2026-11-16): Higher monthly automation limits');
    expect(calls[1]).toContain('<earlier_note>');
    expect((await changeRow(manual.id)).supersedesChangeId).toBe(original);
    expect((await proposalsOf(testDb.db, original)).map((p) => p.status)).toEqual(['superseded']);
  });

  it('a note that only mentions an earlier change id is not a correction: supersedes nothing', async () => {
    const original = await insertFeedChange(testDb.db, 'CHG-001');
    await processChange(
      createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) }),
      original,
    );

    // The model reads the note and answers that it corrects nothing (correctsChangeId: null).
    const models = scriptChangeModels(chg001Script());
    const deps = createTestDeps({ db: testDb.db, models });
    const [mention] = await testDb.db
      .insert(productChanges)
      .values({
        source: 'manual',
        externalId: 'manual-mention',
        description: 'Automation limits now show on the billing page. See also CHG-001.',
        publishedAt: deps.clock.now(),
        author: 'Dana',
        // As intake links any change id it finds in the text.
        supersedesChangeId: original,
      })
      .returning({ id: productChanges.id });
    if (!mention) throw new Error('insert failed');

    await processChange(deps, mention.id);

    const calls = models.model('normalize').calls.map(promptText);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('This note may correct CHG-001 (it mentions its id). Decide:');
    const row = await changeRow(mention.id);
    expect(row.supersedesChangeId).toBeNull();
    expect(row.normalized).toMatchObject({ correctsChangeId: null });
    expect((await proposalsOf(testDb.db, original)).map((p) => p.status)).toEqual(['pending']);
    expect((await proposalsOf(testDb.db, mention.id)).map((p) => p.status)).toEqual(['pending']);
  });
});

describe('unusable model replies (one retry of that call, then handled locally)', () => {
  it('retries only the call whose reply was unusable', async () => {
    const models = scriptChangeModels(chg001Script({ unusableReplies: { draft: 1 } }));
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    expect(result.status).toBe('proposed');
    expect(models.model('draft').calls).toHaveLength(2);
    expect(models.model('normalize').calls).toHaveLength(1);
    expect(models.model('plan').calls).toHaveLength(1);
  });

  it('drops a draft whose reply is unusable twice and records why on the change', async () => {
    const models = scriptChangeModels(chg001Script({ unusableReplies: { draft: 2 } }));
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    expect(result.status).toBe('no_impact');
    expect(result.droppedDrafts.map((d) => d.articleId)).toEqual(['kb-024']);
    expect(result.droppedDrafts[0]?.error).toMatch(/draft_update reply was unusable 2 times/);
    // No validation retry on top: the reply itself was the problem.
    expect(models.model('draft').calls).toHaveLength(2);
    const change = await changeRow(changeId);
    expect(change.status).toBe('no_impact');
    expect(change.error).toMatch(/^Draft for kb-024 dropped: The model's draft_update reply/);
  });

  it('fails the change cleanly, without throwing, when the normalize reply is unusable twice', async () => {
    const models = scriptChangeModels(chg001Script({ unusableReplies: { normalize: 2 } }));
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    expect(result).toEqual({ status: 'failed', proposalIds: [], droppedDrafts: [] });
    expect(models.model('normalize').calls).toHaveLength(2);
    expect(models.model('screen').calls).toHaveLength(0);
    const change = await changeRow(changeId);
    expect(change.status).toBe('failed');
    expect(change.error).toMatch(/normalize reply was unusable 2 times/);
  });

  it('fails the change cleanly when the plan reply is unusable twice', async () => {
    const models = scriptChangeModels(chg001Script({ unusableReplies: { plan: 2 } }));
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    const result = await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    expect(result.status).toBe('failed');
    expect(models.model('plan').calls).toHaveLength(2);
    expect(models.model('draft').calls).toHaveLength(0);
    expect(await proposalsOf(testDb.db, changeId)).toHaveLength(0);
    expect((await changeRow(changeId)).error).toMatch(/plan reply was unusable 2 times/);
  });

  it('keeps a draft unchecked when the compliance reply is unusable twice', async () => {
    await insertLesson(testDb.db, {
      rule: 'When a plan limit changes, state the date it takes effect.',
      scope: ['update'],
    });
    const models = scriptChangeModels(chg001Script({ unusableReplies: { compliance: 2 } }));
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');

    await processChange(createTestDeps({ db: testDb.db, models }), changeId);

    const [proposal] = await proposalsOf(testDb.db, changeId);
    expect(proposal?.status).toBe('pending');
    expect(proposal?.warnings).toEqual([]);
    expect(models.model('compliance').calls).toHaveLength(2);
    const complianceStep = proposal?.trace?.find((s) => s.name === 'compliance:kb-024');
    expect(JSON.stringify(complianceStep?.output)).toMatch(/compliance reply was unusable/);
  });
});

describe('regenerateProposal', () => {
  it('re-drafts against the current version, supersedes the old proposal and keeps its lessons', async () => {
    const lessonId = await insertLesson(testDb.db, {
      rule: 'When a plan limit changes, update every plan limit in the article.',
      scope: ['update'],
      embedText: 'automation actions limit standard pro',
    });
    const script = chg001Script({ compliance: { 'kb-024': [[]] } });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    const models = scriptChangeModels(script);
    const deps = createTestDeps({ db: testDb.db, models });
    const {
      proposalIds: [oldId],
    } = await processChange(deps, changeId);
    if (!oldId) throw new Error('no proposal');

    // Someone edits kb-024 meanwhile: the proposal is now outdated.
    const v2 = await publishVersionFixture(deps, {
      articleId: 'kb-024',
      replace: [['Runs that fail don’t count.', 'Failed runs never count.']],
    }).catch(() =>
      publishVersionFixture(deps, {
        articleId: 'kb-024',
        replace: [["Runs that fail don't count.", 'Failed runs never count.']],
      }),
    );

    const { proposalId } = await regenerateProposal(deps, oldId);

    const saved = await proposalsOf(testDb.db, changeId, 'kb-024');
    expect(saved.find((p) => p.id === oldId)?.status).toBe('superseded');
    const fresh = saved.find((p) => p.id === proposalId);
    expect(fresh).toMatchObject({ status: 'pending', baseVersionId: v2.versionId });
    expect(fresh?.proposed?.bodyMd).toContain('Failed runs never count.');
    expect(fresh?.proposed?.bodyMd).toContain('**Standard:** 1,000 actions per month');
    const lessons = await testDb.db
      .select()
      .from(proposalLessons)
      .where(eq(proposalLessons.proposalId, proposalId ?? ''));
    expect(lessons.map((l) => l.lessonId)).toEqual([lessonId]);
    // Only drafting ran again.
    expect(models.model('normalize').calls).toHaveLength(1);
    expect(models.model('plan').calls).toHaveLength(1);
  });

  it('numbers the applied lessons as the original proposal did', async () => {
    // The second lesson shares more words with CHG-001's facts, so it ranks #1 although it is newer.
    await insertLesson(testDb.db, {
      rule: 'Rule about boards.',
      scope: ['update'],
      embedText: 'boards',
    });
    await insertLesson(testDb.db, {
      rule: 'Rule about limits.',
      scope: ['update'],
      embedText: normalizedFor('CHG-001').facts.join(' '),
    });
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    const models = scriptChangeModels(chg001Script({ compliance: { 'kb-024': [[]] } }));
    const deps = createTestDeps({ db: testDb.db, models });
    const {
      proposalIds: [oldId],
    } = await processChange(deps, changeId);

    await regenerateProposal(deps, oldId ?? '');

    const [original, regenerated] = models.model('draft').calls.map(promptText);
    const rules = (prompt = '') =>
      /<reviewer_rules>\n([\s\S]*?)\n<\/reviewer_rules>/.exec(prompt)?.[1];
    expect(rules(original)).toBe('#1 Rule about limits.\n#2 Rule about boards.');
    expect(rules(regenerated)).toBe(rules(original));
  });

  it('saves the regenerated proposal as superseded when a correction has arrived meanwhile', async () => {
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    const deps = createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) });
    const {
      proposalIds: [oldId],
    } = await processChange(deps, changeId);
    await insertFeedChange(testDb.db, 'CHG-004', { supersedesChangeId: changeId });

    const { proposalId } = await regenerateProposal(deps, oldId ?? '');

    const saved = await proposalsOf(testDb.db, changeId);
    expect(saved.map((p) => p.status).sort()).toEqual(['superseded', 'superseded']);
    expect(saved.some((p) => p.id === proposalId)).toBe(true);
  });

  it('is a no-op for a proposal that is no longer pending', async () => {
    const changeId = await insertFeedChange(testDb.db, 'CHG-001');
    const deps = createTestDeps({ db: testDb.db, models: scriptChangeModels(chg001Script()) });
    const {
      proposalIds: [oldId],
    } = await processChange(deps, changeId);
    if (!oldId) throw new Error('no proposal');
    await testDb.db.update(proposals).set({ status: 'rejected' }).where(eq(proposals.id, oldId));

    expect(await regenerateProposal(deps, oldId)).toEqual({ proposalId: null });
    expect(deps.models.model('draft').calls).toHaveLength(1);
  });
});
