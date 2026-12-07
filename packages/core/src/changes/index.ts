/**
 * Change graph (owner: B4, `core/changes/`), D9:
 * normalize (incl. old names in search queries; correction detection) → retrieve lessons (C6) →
 * candidate retrieval (`searchArticles`) → screen each candidate (parallel) → plan actions → draft per
 * action (targeted edits, today's date from `deps.clock`) → deterministic validation (`applyEdits`,
 * retry once with the error, C3) → compliance check (≤ 1 regeneration, then a warning, C5) → persist.
 * Persisting replaces the change's pending proposals in one transaction; proposals of a change that is
 * already superseded are saved as `superseded`.
 */
import { productChanges, proposalLessons, proposals } from '@kb/db';
import { eq } from '@kb/db/orm';
import type { AppliedLesson } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError, NotFoundError } from '../errors.ts';
import { rankLessons } from '../lessons/index.ts';
import { TraceRecorder } from '../trace/recorder.ts';
import { type DraftableAction, draftProposal } from './draft.ts';
import { type ProcessChangeResult, lessonQueryText, runChangeGraph } from './graph.ts';
import {
  loadChange,
  loadCurrentArticleVersions,
  loadFirstActiveArticleInCategory,
} from './load.ts';
import { recordChangeError, saveRegeneratedProposal } from './persist.ts';
import { toIsoDate } from './prompts/format.ts';
import { NormalizedChangeSchema } from './prompts/normalize.ts';

export {
  applyEdits,
  findOccurrences,
  type ApplyEditsResult,
  type EditError,
  type EditErrorKind,
} from './edits.ts';
export { referencedChangeIds } from './corrections.ts';
export { CANDIDATE_K, type ProcessChangeResult } from './graph.ts';
export { NormalizedChangeSchema, type NormalizedChange } from './prompts/normalize.ts';

/**
 * The `process-change` job. Sets the change to `processing`, runs the graph, saves proposals with
 * their trace, applied lessons (`proposal_lessons`) and warnings, and sets the final status. If the
 * normalize step confirms that the change corrects an earlier one (naming its id is only a hint),
 * marks that change's pending proposals superseded (`kb.markSupersededForChange`) and drafts against
 * the combined facts of both notes. A model reply that is unusable twice is handled without throwing:
 * a draft is dropped (recorded in `error`), an unusable normalize or plan reply ends the change as
 * `failed`. Throws `LlmNotConfiguredError` without a key. When an attempt with
 * `JobContext.isLastAttempt` throws, the worker's handler sets the change to `failed` (earlier
 * attempts leave it `processing`).
 * Specs: proposals.feature, change-intake.feature, learning-loop.feature (all `@deterministic`
 * scenarios about processing: retries replace pending proposals, status outcomes, nothing reaches the
 * KB without a reviewer, validation retry/drop, lesson application and compliance).
 */
export async function processChange(
  deps: CoreDeps,
  changeId: string,
): Promise<ProcessChangeResult> {
  if (!deps.models.configured) throw new LlmNotConfiguredError('normalize');
  const change = await loadChange(deps.db, changeId);
  await deps.db
    .update(productChanges)
    .set({ status: 'processing', error: null })
    .where(eq(productChanges.id, changeId));
  return runChangeGraph(deps, { ...change, status: 'processing', error: null });
}

/**
 * The `regenerate-proposal` job (C4): re-runs ONLY the drafting (+ validation, compliance) for the
 * proposal's change and article against the article's current version, then in one transaction marks
 * the old one `superseded` and saves the new pending proposal (in that order: at most one pending
 * proposal per change + article). No other article is re-drafted. A no-op if
 * the old proposal is no longer pending. Returns the new proposal id (null when nothing was saved).
 * The new draft applies the same lessons as the old proposal, in the same order. If it fails validation twice, the old
 * proposal stays pending and the error is recorded on the change.
 * Specs: review-and-versioning.feature "Regenerating replaces an outdated proposal with a new one".
 */
export async function regenerateProposal(
  deps: CoreDeps,
  proposalId: string,
): Promise<{ proposalId: string | null }> {
  const [old] = await deps.db.select().from(proposals).where(eq(proposals.id, proposalId));
  if (!old) throw new NotFoundError('proposal', proposalId);
  if (old.status !== 'pending') return { proposalId: null };
  if (!deps.models.configured) throw new LlmNotConfiguredError('draft');

  const change = await loadChange(deps.db, old.changeId);
  const normalized = NormalizedChangeSchema.safeParse(change.normalized);
  if (!normalized.success) {
    throw new Error(`change ${change.id} has no normalized facts to regenerate from`);
  }
  const corrected = change.supersedesChangeId
    ? await loadChange(deps.db, change.supersedesChangeId)
    : null;
  const action = await regenerationAction(deps, old);
  const lessons = await appliedLessons(deps, old.id, lessonQueryText(normalized.data));

  const trace = new TraceRecorder({ clock: deps.clock });
  await trace.step('regenerate', () => ({
    replaces: old.id,
    baseVersionId: action.type === 'create' ? null : action.article.versionId,
  }));
  const outcome = await draftProposal(
    {
      deps,
      change: normalized.data,
      changeText: corrected
        ? `${corrected.description}\n\n${change.description}`
        : change.description,
      today: toIsoDate(deps.clock.now()),
      lessons,
    },
    action,
  );
  if (!outcome.ok) {
    const target = outcome.articleId ?? 'a new article';
    await recordChangeError(
      deps.db,
      change.id,
      `Regenerated draft for ${target} dropped: ${outcome.error}`,
    );
    return { proposalId: null };
  }

  const newId = await saveRegeneratedProposal(deps, {
    oldProposalId: old.id,
    changeId: change.id,
    draft: { ...outcome.proposal, trace: [...trace.toJSON(), ...outcome.proposal.trace] },
    lessonIds: lessons.map((l) => l.id),
  });
  return { proposalId: newId };
}

type ProposalRow = typeof proposals.$inferSelect;

/** The old proposal's action, re-targeted at the article's current version. */
async function regenerationAction(deps: CoreDeps, old: ProposalRow): Promise<DraftableAction> {
  const changeQuote = old.evidence.find((e) => e.source === 'change')?.quote ?? '';
  const articleQuote = old.evidence.find((e) => e.source === 'article')?.quote ?? '';

  if (old.type === 'create') {
    if (!old.proposed) throw new Error(`create proposal ${old.id} has no content`);
    return {
      type: 'create',
      key: 'new-1',
      title: old.proposed.title,
      category: old.proposed.category,
      example: await loadFirstActiveArticleInCategory(deps.db, old.proposed.category),
      rationale: old.rationale,
      changeQuote,
    };
  }

  if (!old.articleId) throw new Error(`${old.type} proposal ${old.id} has no article`);
  const article = (await loadCurrentArticleVersions(deps.db, [old.articleId])).get(old.articleId);
  if (!article) throw new NotFoundError('article', old.articleId);
  const common = {
    key: article.articleId,
    article,
    rationale: old.rationale,
    changeQuote,
    articleQuote,
  };
  // The old archive rationale already names the replacement article, if any.
  return old.type === 'update'
    ? { type: 'update', ...common }
    : { type: 'archive', ...common, replacementArticleId: null };
}

/** The old proposal's lessons, ranked as when the change was processed, so "#N" stays the same. */
async function appliedLessons(
  deps: CoreDeps,
  proposalId: string,
  text: string,
): Promise<AppliedLesson[]> {
  const rows = await deps.db
    .select({ lessonId: proposalLessons.lessonId })
    .from(proposalLessons)
    .where(eq(proposalLessons.proposalId, proposalId));
  return rankLessons(deps, { lessonIds: rows.map((r) => r.lessonId), text });
}
