/**
 * Test fixtures for the change graph and the learning loop: the four CSV changes, scripted
 * normalize/screen/plan/draft/compliance models routed by prompt content, and DB helpers.
 * No real LLM call is ever made.
 */
import type { BaseMessage } from '@langchain/core/messages';
import {
  type Db,
  articleVersions,
  articles,
  productChanges,
  proposals,
  reviewLessons,
} from '@kb/db';
import { and, eq } from '@kb/db/orm';
import type { ChangeStatus, ChangeType, ProposalEdit } from '@kb/shared';

import type { NormalizedChangeOutput } from '../../src/changes/index.ts';
import type { PlannedActionOutput } from '../../src/changes/prompts/plan.ts';
import type { LlmTask } from '../../src/llm/tasks.ts';
import {
  type FakeModelProvider,
  type StructuredReply,
  ScriptedChatModel,
  createFakeModelProvider,
  hashEmbedding,
} from '../../src/testing/index.ts';

/** The four rows of `data/taskflow-product-changes.csv`. */
export const FEED_CHANGES = {
  'CHG-001': {
    publishedAt: '2026-11-16',
    title: 'Higher monthly automation limits',
    changeType: 'update',
    plansAffected: ['Standard', 'Pro'],
    description:
      'Starting December 1, 2026, monthly automation and integration action limits are increasing. Standard plan: from 250 to 1,000 actions per month. Pro plan: from 25,000 to 50,000 actions per month. The Enterprise plan stays at 250,000 actions per month. No action is needed from customers.',
  },
  'CHG-002': {
    publishedAt: '2026-11-18',
    title: 'New: Automation Run History',
    changeType: 'new_feature',
    plansAffected: ['Standard', 'Pro', 'Enterprise'],
    description:
      'Every board now has an Automation Run History. It lists every automation run on the board, including runs that failed or made no changes, with the trigger, each action, the result, and the error reason for failed runs. Failed runs can be retried with one click. Open it from Automate > Run history. History is kept for 30 days on the Standard plan and for 90 days on the Pro and Enterprise plans.',
  },
  'CHG-003': {
    publishedAt: '2026-11-20',
    title: 'Classic Gantt view retired; dependencies move to Timeline view',
    changeType: 'deprecation',
    plansAffected: ['Pro', 'Enterprise'],
    description:
      'The Classic Gantt view will be retired on January 15, 2027. All existing Classic Gantt views will be converted to Timeline views automatically. Dependencies, critical path, and baselines are now available in Timeline view on the Pro and Enterprise plans. Exporting the chart as a PDF or image is not yet available in Timeline view.',
  },
  'CHG-004': {
    publishedAt: '2026-11-19',
    title: 'Correction: Standard plan automation limit',
    changeType: 'update',
    plansAffected: ['Standard'],
    description:
      'Correction to the November 16 announcement (CHG-001): starting December 1, 2026, the Standard plan limit rises to 1,500 automation and integration actions per month, not 1,000. The Pro plan increase to 50,000 actions is unchanged.',
  },
} as const satisfies Record<
  string,
  {
    publishedAt: string;
    title: string;
    changeType: ChangeType;
    plansAffected: string[];
    description: string;
  }
>;
export type FeedChangeId = keyof typeof FEED_CHANGES;

/**
 * Stores a feed change as intake would (status `received`, unless `status` says how far it got).
 * Returns its id.
 */
export async function insertFeedChange(
  db: Db,
  externalId: FeedChangeId,
  options: { supersedesChangeId?: string; status?: ChangeStatus } = {},
): Promise<string> {
  const change = FEED_CHANGES[externalId];
  const [row] = await db
    .insert(productChanges)
    .values({
      source: 'feed',
      externalId,
      title: change.title,
      changeType: change.changeType,
      plansAffected: [...change.plansAffected],
      description: change.description,
      publishedAt: new Date(`${change.publishedAt}T00:00:00.000Z`),
      supersedesChangeId: options.supersedesChangeId ?? null,
      ...(options.status ? { status: options.status } : {}),
    })
    .returning({ id: productChanges.id });
  if (!row) throw new Error('insert change failed');
  return row.id;
}

/**
 * Scripted normalize output, as the model returns it ("" = no correction). CHG-004's facts are the
 * combined facts of both notes (D9).
 */
export function normalizedFor(externalId: FeedChangeId): NormalizedChangeOutput {
  const base = {
    features: ['automations', 'integrations'],
    renames: [],
    correctsChangeId: '',
  };
  if (externalId === 'CHG-004') {
    return {
      ...base,
      title: 'Standard plan automation limit corrected to 1,500',
      changeType: 'update',
      summary: 'Standard rises to 1,500 actions per month, Pro to 50,000, from December 1, 2026.',
      facts: [
        'Starting December 1, 2026, the Standard plan includes 1,500 automation and integration actions per month (was 250).',
        'Starting December 1, 2026, the Pro plan includes 50,000 actions per month (was 25,000).',
        'The Enterprise plan stays at 250,000 actions per month.',
      ],
      plans: ['Standard', 'Pro'],
      limitsChanged: [
        { plan: 'Standard', limit: 'actions per month', from: '250', to: '1,500' },
        { plan: 'Pro', limit: 'actions per month', from: '25,000', to: '50,000' },
      ],
      effectiveDates: [{ date: '2026-12-01', what: 'new limits apply' }],
      searchQueries: [
        'automation actions per month limit',
        'Standard plan 250 actions',
        'Pro plan 25,000 actions',
      ],
      correctsChangeId: 'CHG-001',
    };
  }
  if (externalId === 'CHG-002') {
    return {
      ...base,
      title: 'Automation Run History',
      changeType: 'new_feature',
      summary: 'Every board now has an Automation Run History that lists every automation run.',
      facts: [
        'Every board has an Automation Run History, opened from Automate > Run history.',
        'It lists every automation run, including runs that failed or made no changes.',
        'Failed runs can be retried with one click.',
        'History is kept 30 days on Standard and 90 days on Pro and Enterprise.',
      ],
      plans: ['Standard', 'Pro', 'Enterprise'],
      limitsChanged: [],
      effectiveDates: [],
      searchQueries: [
        'history of automation runs',
        'see every time an automation ran',
        'automation activity log TaskFlow Automations',
      ],
    };
  }
  return {
    ...base,
    title: 'Higher monthly automation limits',
    changeType: 'update',
    summary: 'Standard rises to 1,000 and Pro to 50,000 actions per month from December 1, 2026.',
    facts: [
      'Starting December 1, 2026, the Standard plan includes 1,000 automation and integration actions per month (was 250).',
      'Starting December 1, 2026, the Pro plan includes 50,000 actions per month (was 25,000).',
      'The Enterprise plan stays at 250,000 actions per month.',
    ],
    plans: ['Standard', 'Pro'],
    limitsChanged: [
      { plan: 'Standard', limit: 'actions per month', from: '250', to: '1,000' },
      { plan: 'Pro', limit: 'actions per month', from: '25,000', to: '50,000' },
    ],
    effectiveDates: [{ date: '2026-12-01', what: 'new limits apply' }],
    searchQueries: [
      'automation actions per month limit',
      'Standard plan 250 actions',
      'Pro plan 25,000 actions',
    ],
  };
}

// --- Scripted models ------------------------------------------------------------------------------

/** Text of the last prompt message. */
export function promptText(messages: BaseMessage[]): string {
  const last = messages.at(-1);
  if (!last) return '';
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
}

/** The id of the (first) article block in a prompt: `id: kb-024`. */
export function articleIdIn(prompt: string): string | null {
  return /^id: (kb-\d+)$/m.exec(prompt)?.[1] ?? null;
}

/** A model that answers every call with `reply(prompt, callIndex)`. */
export function routedModel(
  task: LlmTask,
  reply: (prompt: string, callIndex: number) => StructuredReply,
): ScriptedChatModel {
  return new ScriptedChatModel({
    model: `fake-${task}`,
    responses: [(messages, callIndex) => reply(promptText(messages), callIndex)],
    repeatLast: true,
  });
}

/** What the scripted change graph "decides" for one run. */
export interface ChangeScript {
  normalized: NormalizedChangeOutput;
  /** Affected articles with the screening evidence; every other candidate is unrelated. */
  affected: Record<string, { how?: 'contradicts' | 'incomplete' | 'obsolete'; quote: string }>;
  plan: PlannedActionOutput[];
  /**
   * Draft replies per article id (or `new` for a create), consumed in order; the last one repeats.
   * Update drafts are `{ edits }`, create drafts the full article.
   */
  drafts?: Record<string, StructuredReply[]>;
  /** Violated lesson numbers per compliance call for an article: `[[3], []]` = first breaks #3. */
  compliance?: Record<string, number[][]>;
}

/** Fake models for one change graph run, routed by prompt content. */
export function scriptChangeModels(script: ChangeScript): FakeModelProvider {
  const draftCalls = new Map<string, number>();
  const complianceCalls = new Map<string, number>();

  const next = <T>(
    replies: T[] | undefined,
    calls: Map<string, number>,
    key: string,
  ): T | undefined => {
    const n = calls.get(key) ?? 0;
    calls.set(key, n + 1);
    return replies?.[Math.min(n, replies.length - 1)];
  };

  return createFakeModelProvider({
    chat: {
      normalize: routedModel('normalize', () => script.normalized),
      screen: routedModel('screen', (prompt) => {
        const articleId = articleIdIn(prompt) ?? '';
        const hit = script.affected[articleId];
        return hit
          ? {
              how: hit.how ?? 'contradicts',
              evidenceQuote: hit.quote,
              reason: 'scripted',
            }
          : { how: 'unrelated', evidenceQuote: '', reason: 'scripted' };
      }),
      plan: routedModel('plan', () => ({ actions: script.plan })),
      draft: routedModel('draft', (prompt) => {
        const key = prompt.includes('You write a new TaskFlow help-center article')
          ? 'new'
          : (articleIdIn(prompt) ?? '');
        const reply = next(script.drafts?.[key], draftCalls, key);
        if (!reply) throw new Error(`no scripted draft for ${key}`);
        return reply;
      }),
      compliance: routedModel('compliance', (prompt) => {
        const key = /^Update of (kb-\d+) /m.exec(prompt)?.[1] ?? 'new';
        const numbers = next(script.compliance?.[key], complianceCalls, key) ?? [];
        return {
          violations: numbers.map((lesson) => ({
            lesson,
            explanation: `breaks rule #${lesson}`,
          })),
        };
      }),
    },
  });
}

/** A planned update action, as the model returns it ("" / "none" = not applicable). */
export function updateAction(articleId: string, changeQuote: string): PlannedActionOutput {
  return {
    type: 'update',
    articleId,
    title: '',
    category: 'none',
    replacementArticleId: '',
    changeQuote,
    rationale: `${articleId} states the old limits.`,
  };
}

/** Edits as a draft reply. */
export function editsReply(...edits: ProposalEdit[]): StructuredReply {
  return { edits };
}

// --- DB helpers ------------------------------------------------------------------------------------

/** Inserts an active lesson with the embedding of `embedText` (default: the rule). */
export async function insertLesson(
  db: Db,
  input: { rule: string; scope: ChangeType[]; embedText?: string },
): Promise<string> {
  const [row] = await db
    .insert(reviewLessons)
    .values({
      rule: input.rule,
      scope: input.scope,
      embedding: hashEmbedding(input.embedText ?? input.rule),
    })
    .returning({ id: reviewLessons.id });
  if (!row) throw new Error('insert lesson failed');
  return row.id;
}

/** Current version id and body of an article. */
export async function currentVersion(
  db: Db,
  articleId: string,
): Promise<{ id: string; versionNo: number; bodyMd: string }> {
  const [row] = await db
    .select({
      id: articleVersions.id,
      versionNo: articleVersions.versionNo,
      bodyMd: articleVersions.bodyMd,
    })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(eq(articles.id, articleId));
  if (!row) throw new Error(`${articleId} missing`);
  return row;
}

/** Proposals of a change (optionally for one article). */
export async function proposalsOf(db: Db, changeId: string, articleId?: string) {
  return db
    .select()
    .from(proposals)
    .where(
      articleId
        ? and(eq(proposals.changeId, changeId), eq(proposals.articleId, articleId))
        : eq(proposals.changeId, changeId),
    );
}
