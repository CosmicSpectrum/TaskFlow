/**
 * Drafting one planned action, with its checks (D9, C3, C5):
 * draft → validate (`applyEdits` for updates; one retry with the error, then drop) → compliance check
 * against the applied lessons (one regeneration naming the broken lessons, then a warning).
 */
import {
  type AppliedLesson,
  type ArticleCategory,
  type Evidence,
  type ProposalEdit,
  type ProposalWarning,
  type ProposedContent,
  ProposedContentSchema,
  type Trace,
} from '@kb/shared';
import { z } from 'zod';

import type { CoreDeps } from '../deps.ts';
import { type DraftForCompliance, checkCompliance } from '../lessons/index.ts';
import { TraceRecorder } from '../trace/recorder.ts';
import { applyEdits } from './edits.ts';
import type { ArticleVersionContent } from './load.ts';
import { DraftCreateSchema, draftCreatePrompt } from './prompts/draft-create.ts';
import { DraftUpdateSchema, draftUpdatePrompt } from './prompts/draft-update.ts';
import type { NormalizedChange } from './prompts/normalize.ts';

/** What every draft of one change shares. */
export interface DraftContext {
  deps: CoreDeps;
  change: NormalizedChange;
  /** The change's own words (both notes for a correction): where change quotes must come from. */
  changeText: string;
  /** `YYYY-MM-DD`: drafting is date-aware (D9). */
  today: string;
  /** Lessons applied to this change, in rank order: lesson #1 is `lessons[0]`. */
  lessons: readonly AppliedLesson[];
}

/** A planned action, checked against the candidates and ready to draft. */
export type ResolvedAction =
  | {
      type: 'update';
      /** Names the action's trace steps, e.g. `draft:kb-024`. */
      key: string;
      article: ArticleVersionContent;
      rationale: string;
      changeQuote: string;
      articleQuote: string;
    }
  | {
      type: 'archive';
      key: string;
      article: ArticleVersionContent;
      replacementArticleId: string | null;
      rationale: string;
      changeQuote: string;
      articleQuote: string;
    }
  | {
      type: 'create';
      key: string;
      title: string;
      category: ArticleCategory;
      example: ArticleVersionContent | null;
      rationale: string;
      changeQuote: string;
    };

/** A draft that passed validation, ready to be saved as a proposal. */
export interface DraftedProposal {
  type: 'create' | 'update' | 'archive';
  articleId: string | null;
  baseVersionId: string | null;
  proposed: ProposedContent | null;
  edits: ProposalEdit[];
  rationale: string;
  evidence: Evidence[];
  warnings: ProposalWarning[];
  /** This action's own trace steps (drafts, validation, compliance). */
  trace: Trace;
}

export type DraftOutcome =
  | { ok: true; proposal: DraftedProposal }
  | { ok: false; articleId: string | null; error: string; trace: Trace };

/** A draft's content: edits + resulting content (update), or content only (create). */
interface Draft {
  edits: ProposalEdit[];
  proposed: ProposedContent;
}

type DraftAttempt = { ok: true; draft: Draft } | { ok: false; error: string };

export async function draftAction(
  ctx: DraftContext,
  action: ResolvedAction,
): Promise<DraftOutcome> {
  const trace = new TraceRecorder({ clock: ctx.deps.clock });
  const articleId = action.type === 'create' ? null : action.article.articleId;

  if (action.type === 'archive') {
    // The plan already decided the archive and its replacement; there is nothing to draft or redo,
    // so a broken lesson becomes a warning straight away.
    const rationale = action.replacementArticleId
      ? `${action.rationale} Readers should use ${action.replacementArticleId} instead.`
      : action.rationale;
    const draft: DraftForCompliance = {
      type: 'archive',
      articleId,
      article: { title: action.article.title, category: action.article.category },
      edits: [],
      proposed: null,
      rationale,
    };
    const violations = await complianceStep(ctx, trace, `compliance:${action.key}`, draft);
    return {
      ok: true,
      proposal: {
        type: 'archive',
        articleId,
        baseVersionId: action.article.versionId,
        proposed: null,
        edits: [],
        rationale,
        evidence: evidenceFor(ctx, action),
        warnings: toWarnings(ctx, violations),
        trace: trace.toJSON(),
      },
    };
  }

  const first = await draftValidated(ctx, trace, action, [], `draft:${action.key}`);
  if (!first.ok) return { ok: false, articleId, error: first.error, trace: trace.toJSON() };
  let draft = first.draft;
  let violations = await complianceStep(
    ctx,
    trace,
    `compliance:${action.key}`,
    forCompliance(action, draft),
  );

  if (violations.length > 0) {
    const feedback = violations.map(
      (v) => `It breaks reviewer rule #${lessonNumber(ctx, v.lessonId)}: ${v.explanation}`,
    );
    const second = await draftValidated(
      ctx,
      trace,
      action,
      feedback,
      `draft:${action.key}:regenerate`,
    );
    // If the regenerated draft is invalid, keep the first one: valid, with a warning.
    if (second.ok) {
      draft = second.draft;
      violations = await complianceStep(
        ctx,
        trace,
        `compliance:${action.key}:regenerate`,
        forCompliance(action, draft),
      );
    }
  }

  return {
    ok: true,
    proposal: {
      type: action.type,
      articleId,
      baseVersionId: action.type === 'update' ? action.article.versionId : null,
      proposed: draft.proposed,
      edits: draft.edits,
      rationale: action.rationale,
      evidence: evidenceFor(ctx, action),
      warnings: toWarnings(ctx, violations),
      trace: trace.toJSON(),
    },
  };
}

/** One draft plus validation; on a validation error, one more draft given that error (C3). */
async function draftValidated(
  ctx: DraftContext,
  trace: TraceRecorder,
  action: Extract<ResolvedAction, { type: 'update' | 'create' }>,
  feedback: readonly string[],
  stepName: string,
): Promise<DraftAttempt> {
  const first = await draftOnce(ctx, trace, action, feedback, stepName);
  if (first.ok) return first;
  return draftOnce(ctx, trace, action, [...feedback, first.error], `${stepName}:retry`);
}

async function draftOnce(
  ctx: DraftContext,
  trace: TraceRecorder,
  action: Extract<ResolvedAction, { type: 'update' | 'create' }>,
  feedback: readonly string[],
  stepName: string,
): Promise<DraftAttempt> {
  const { deps } = ctx;
  let attempt: DraftAttempt;

  if (action.type === 'update') {
    const output = await trace.step(stepName, (s) =>
      deps.models
        .chat('draft')
        .withStructuredOutput(DraftUpdateSchema, { name: 'draft_update' })
        .invoke(
          draftUpdatePrompt({
            change: ctx.change,
            changeText: ctx.changeText,
            today: ctx.today,
            lessons: ctx.lessons,
            rationale: action.rationale,
            article: action.article,
            feedback,
          }),
          s.config,
        ),
    );
    const applied = applyEdits(action.article.bodyMd, output.edits);
    if (!applied.ok) {
      attempt = { ok: false, error: applied.message };
    } else if (applied.body === action.article.bodyMd) {
      // The plan said this article must change; an empty or no-op draft is not an update.
      attempt = { ok: false, error: 'The edits change nothing; write the edits the update needs' };
    } else {
      attempt = checkContent(output.edits, {
        title: action.article.title,
        category: action.article.category,
        tags: action.article.tags,
        bodyMd: applied.body,
      });
    }
  } else {
    const output = await trace.step(stepName, (s) =>
      deps.models
        .chat('draft')
        .withStructuredOutput(DraftCreateSchema, { name: 'draft_create' })
        .invoke(
          draftCreatePrompt({
            change: ctx.change,
            changeText: ctx.changeText,
            today: ctx.today,
            lessons: ctx.lessons,
            action,
            example: action.example,
            feedback,
          }),
          s.config,
        ),
    );
    const mismatch = planMismatch(action, output);
    attempt = mismatch ? { ok: false, error: mismatch } : checkContent([], output);
  }

  await trace.step(stepName.replace(/^draft/, 'validate'), () =>
    attempt.ok ? { valid: true } : { valid: false, error: attempt.error },
  );
  return attempt;
}

/**
 * The resulting content must meet the same limits as any article (title length, tag count, body
 * size, …): the API serializes every proposal through `ProposedContentSchema`, so one invalid draft
 * would break the whole review queue. A failure is handled like an edit error (C3).
 */
function checkContent(edits: ProposalEdit[], content: ProposedContent): DraftAttempt {
  const parsed = ProposedContentSchema.safeParse(content);
  return parsed.success
    ? { ok: true, draft: { edits, proposed: parsed.data } }
    : { ok: false, error: `The resulting article is invalid:\n${z.prettifyError(parsed.error)}` };
}

/** The new article must be the one the plan asked for: same title (ignoring case) and category. */
function planMismatch(
  action: Extract<ResolvedAction, { type: 'create' }>,
  draft: { title: string; category: string },
): string | null {
  const problems: string[] = [];
  if (draft.title.trim().toLowerCase() !== action.title.trim().toLowerCase()) {
    problems.push(`use the planned title "${action.title}"`);
  }
  if (draft.category !== action.category) {
    problems.push(`use the planned category ${action.category}`);
  }
  return problems.length === 0
    ? null
    : `The article is not the planned one: ${problems.join('; ')}`;
}

async function complianceStep(
  ctx: DraftContext,
  trace: TraceRecorder,
  stepName: string,
  draft: DraftForCompliance,
): Promise<{ lessonId: string; explanation: string }[]> {
  if (ctx.lessons.length === 0) return [];
  const result = await trace.step(stepName, (s) =>
    checkCompliance(ctx.deps, { draft, lessons: ctx.lessons }, s.config),
  );
  return result.violations;
}

function forCompliance(
  action: Extract<ResolvedAction, { type: 'update' | 'create' }>,
  draft: Draft,
): DraftForCompliance {
  return {
    type: action.type,
    articleId: action.type === 'update' ? action.article.articleId : null,
    article:
      action.type === 'update'
        ? { title: action.article.title, category: action.article.category }
        : null,
    edits: draft.edits,
    proposed: draft.proposed,
    rationale: action.rationale,
  };
}

/** A lesson's number as shown to models and reviewers: its 1-based position among the applied lessons. */
function lessonNumber(ctx: DraftContext, lessonId: string): number {
  return ctx.lessons.findIndex((lesson) => lesson.id === lessonId) + 1;
}

function toWarnings(
  ctx: DraftContext,
  violations: readonly { lessonId: string; explanation: string }[],
): ProposalWarning[] {
  return violations.map((v) => ({
    kind: 'lesson_conflict',
    lessonId: v.lessonId,
    message: `may conflict with lesson #${lessonNumber(ctx, v.lessonId)}: ${v.explanation}`,
  }));
}

/**
 * Evidence shown to the reviewer: the change sentence behind the action and the affected article
 * sentence. A quote the model did not copy from the source is left out rather than shown as evidence.
 */
function evidenceFor(ctx: DraftContext, action: ResolvedAction): Evidence[] {
  const evidence: Evidence[] = [];
  if (containsQuote(ctx.changeText, action.changeQuote)) {
    evidence.push({ source: 'change', quote: action.changeQuote.trim() });
  }
  if (action.type !== 'create' && containsQuote(action.article.bodyMd, action.articleQuote)) {
    evidence.push({
      source: 'article',
      articleId: action.article.articleId,
      quote: action.articleQuote.trim(),
    });
  }
  return evidence;
}

/** Normalizes whitespace, Markdown emphasis and case, so a faithful quote still matches. */
function normalizeForQuote(text: string): string {
  return text.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function containsQuote(source: string, quote: string): boolean {
  const needle = normalizeForQuote(quote);
  return needle !== '' && normalizeForQuote(source).includes(needle);
}
