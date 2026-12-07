/**
 * The change graph (D9) as an explicit LangGraph:
 *
 *   normalize ─┬─ (unusable reply) ──────────────────────────────────────→ failChange
 *              └→ lessons → candidates → screen → plan ─┬─ (unusable reply) → failChange
 *                                                       ├─ (no actions) ────→ persist
 *                                                       └─ draft (per action) → persist
 *
 * Each node is a plain async function over the graph state; every model call is a `TraceRecorder`
 * step made through `invokeStructuredModel` (one retry of an unusable reply, then handled here).
 * Shared steps (normalize … plan) go into every proposal's trace, followed by that proposal's own
 * draft / validate / compliance steps.
 */
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { ChangeType } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { type RetrievedLesson, retrieveLessons } from '../lessons/index.ts';
import { searchArticles } from '../retrieval/hybrid.ts';
import { TraceRecorder } from '../trace/recorder.ts';
import { type DraftOutcome, type DraftableAction, draftProposal } from './draft.ts';
import {
  type ArticleVersionContent,
  type ChangeRow,
  findSuspectedCorrectedChange,
  listEarlierChanges,
  loadCurrentArticleVersions,
  loadFirstActiveArticleInCategory,
} from './load.ts';
import { recordChangeFailure, saveChangeProposals } from './persist.ts';
import { toIsoDate } from './prompts/format.ts';
import {
  type NormalizedChange,
  NormalizedChangeSchema,
  type NormalizePromptInput,
  normalizePrompt,
} from './prompts/normalize.ts';
import { type PlannedAction, PlanSchema, planPrompt } from './prompts/plan.ts';
import { type ScreenResult, ScreenSchema, screenPrompt } from './prompts/screen.ts';
import { UnusableModelOutputError, invokeStructuredModel } from './structured-model-call.ts';

/** Candidate articles per change (D9: k = 10). */
export const CANDIDATE_K = 10;
/** Search queries used from the normalize step (it is asked for 3 to 5). */
const MAX_SEARCH_QUERIES = 5;

export interface ProcessChangeResult {
  /**
   * Final change status: `proposed` (≥ 1 proposal saved), `no_impact`, or `failed` when the normalize
   * or plan reply was unusable twice (the reason is in `product_changes.error`).
   */
  status: 'proposed' | 'no_impact' | 'failed';
  /** Ids of the proposals saved by this run. */
  proposalIds: string[];
  /** Drafts dropped after failing validation twice (C3), also recorded in `product_changes.error`. */
  droppedDrafts: { articleId: string | null; error: string }[];
}

/** A candidate article with its screening result (null until screened, or if screening failed). */
interface ScreenedCandidate {
  article: ArticleVersionContent;
  screen: ScreenResult | null;
}

/** A state field that each node replaces as a whole. */
function replacedField<T>(initial: () => T) {
  return Annotation<T>({ reducer: (_previous, next) => next, default: initial });
}

const ChangeGraphState = Annotation.Root({
  change: Annotation<ChangeRow>,
  /** The earlier change this one corrects (its facts are combined into `normalized`). */
  corrected: replacedField<ChangeRow | null>(() => null),
  normalized: replacedField<NormalizedChange | null>(() => null),
  lessons: replacedField<RetrievedLesson[]>(() => []),
  candidates: replacedField<ScreenedCandidate[]>(() => []),
  actions: replacedField<DraftableAction[]>(() => []),
  outcomes: replacedField<DraftOutcome[]>(() => []),
  /** Why the change failed (an unusable normalize or plan reply); routes to `failChange`. */
  failure: replacedField<string | null>(() => null),
  result: replacedField<ProcessChangeResult | null>(() => null),
});
type ChangeGraphStateValue = typeof ChangeGraphState.State;

function requirePresent<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`change graph: ${what} is missing`);
  return value;
}

/** The change's own words; for a correction, both notes (change quotes may come from either). */
function changeTextOf(state: Pick<ChangeGraphStateValue, 'change' | 'corrected'>): string {
  return state.corrected
    ? `${state.corrected.description}\n\n${state.change.description}`
    : state.change.description;
}

/** Builds and runs the graph for one change. */
export async function runChangeGraph(
  deps: CoreDeps,
  change: ChangeRow,
): Promise<ProcessChangeResult> {
  const trace = new TraceRecorder({ clock: deps.clock });
  const today = toIsoDate(deps.clock.now());
  const log = deps.logger.child({ changeId: change.id });

  async function normalizeChange(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    // An earlier change the note names by id (or that intake linked) is only a hint: the model
    // decides whether the note really corrects it.
    const suspected = await findSuspectedCorrectedChange(deps.db, state.change);
    const earlierChanges = suspected ? [] : await listEarlierChanges(deps.db, state.change);
    try {
      let normalized = await callNormalizeModel(
        'normalize',
        state.change,
        suspected
          ? { kind: 'suspected', earlier: earlierNoteOf(suspected) }
          : { kind: 'unknown', earlierChanges: earlierChanges.map(earlierChangeSummaryOf) },
      );
      let corrected: ChangeRow | null = null;
      if (suspected) {
        // Confirmed only when the model names it; otherwise it normalized this note alone.
        corrected = normalized.correctsChangeId === suspected.externalId ? suspected : null;
      } else {
        // A correction described in words ("the November 16 announcement"): normalize again with
        // both notes, so drafting works from the combined facts (D9).
        const named = earlierChanges.find((c) => c.externalId === normalized.correctsChangeId);
        if (named) {
          corrected = named;
          normalized = await callNormalizeModel('normalize:combined', state.change, {
            kind: 'confirmed',
            earlier: earlierNoteOf(named),
          });
        }
      }
      // Never keep an id the code did not confirm: persist supersedes exactly `corrected`.
      normalized = { ...normalized, correctsChangeId: corrected?.externalId ?? null };
      // A feed change's type is authoritative; manual changes take the normalized one.
      if (state.change.changeType) {
        normalized = { ...normalized, changeType: state.change.changeType };
      }
      return { corrected, normalized };
    } catch (error) {
      if (error instanceof UnusableModelOutputError) return { failure: error.message };
      throw error;
    }
  }

  function callNormalizeModel(
    stepName: string,
    current: ChangeRow,
    correction: NormalizePromptInput['correction'],
  ): Promise<NormalizedChange> {
    return trace.step(stepName, (s) =>
      invokeStructuredModel(deps, {
        task: 'normalize',
        schema: NormalizedChangeSchema,
        outputName: 'normalize',
        prompt: normalizePrompt({ description: current.description, correction }),
        config: s.config,
      }),
    );
  }

  async function retrieveLessonsForChange(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    const found = await trace.step('lessons', () =>
      retrieveLessons(deps, {
        changeType: normalized.changeType,
        text: lessonQueryText(normalized),
      }),
    );
    return { lessons: found };
  }

  async function findCandidates(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    const queries = normalized.searchQueries.slice(0, MAX_SEARCH_QUERIES);
    const search = await trace.step(
      'candidates',
      () =>
        searchArticles(deps, queries.length > 0 ? queries : [normalized.title], { k: CANDIDATE_K }),
      {
        output: (r) => ({
          mode: r.mode,
          hits: r.hits.map((h) => ({ articleId: h.articleId, score: h.score })),
        }),
      },
    );
    const versions = await loadCurrentArticleVersions(
      deps.db,
      search.hits.map((h) => h.articleId),
    );
    const found = search.hits.flatMap((h) => {
      const article = versions.get(h.articleId);
      return article ? [{ article, screen: null }] : [];
    });
    return { candidates: found };
  }

  async function screenCandidates(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    const screened = await Promise.all(
      state.candidates.map(async (candidate) => ({
        article: candidate.article,
        screen: await screenOneArticle(normalized, candidate.article),
      })),
    );
    return { candidates: screened };
  }

  /** The screening verdict, or null when the reply was unusable twice: the plan never sees it. */
  async function screenOneArticle(
    normalized: NormalizedChange,
    article: ArticleVersionContent,
  ): Promise<ScreenResult | null> {
    try {
      return await trace.step(`screen:${article.articleId}`, (s) =>
        invokeStructuredModel(deps, {
          task: 'screen',
          schema: ScreenSchema,
          outputName: 'screen',
          prompt: screenPrompt({ change: normalized, today, article }),
          config: s.config,
        }),
      );
    } catch (error) {
      if (!(error instanceof UnusableModelOutputError)) throw error;
      log.warn({ articleId: article.articleId, err: error }, 'screening failed: article left out');
      return null;
    }
  }

  async function planActions(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    let planned: PlannedAction[];
    try {
      const plan = await trace.step('plan', (s) =>
        invokeStructuredModel(deps, {
          task: 'plan',
          schema: PlanSchema,
          outputName: 'plan',
          prompt: planPrompt({
            change: normalized,
            changeText: changeTextOf(state),
            today,
            candidates: state.candidates.flatMap((c) =>
              c.screen ? [{ ...c.article, screen: c.screen }] : [],
            ),
            lessons: state.lessons,
          }),
          config: s.config,
        }),
      );
      planned = plan.actions;
    } catch (error) {
      if (error instanceof UnusableModelOutputError) return { failure: error.message };
      throw error;
    }
    const { actions, skipped, deferred } = await checkPlannedActions(deps, planned, {
      candidates: state.candidates,
      futureDate: earliestFutureEffectiveDate(normalized, today),
    });
    if (skipped.length > 0 || deferred.length > 0) {
      log.warn({ skipped, deferred }, 'plan corrected by code');
      // `deferred`: archives turned into updates with a notice, because the change is in the future.
      await trace.step('plan:checked', () => ({ skipped, deferred }));
    }
    return { actions };
  }

  async function draftActions(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    const context = {
      deps,
      change: normalized,
      changeText: changeTextOf(state),
      today,
      lessons: state.lessons,
    };
    return {
      outcomes: await Promise.all(state.actions.map((a) => draftProposal(context, a))),
    };
  }

  async function persistProposals(
    state: ChangeGraphStateValue,
  ): Promise<Partial<ChangeGraphStateValue>> {
    const normalized = requirePresent(state.normalized, 'normalized change');
    const drafted = state.outcomes.flatMap((o) => (o.ok ? [o.proposal] : []));
    const dropped = state.outcomes.flatMap((o) =>
      o.ok ? [] : [{ articleId: o.articleId, error: o.error }],
    );
    const saved = await saveChangeProposals(deps, {
      changeId: state.change.id,
      correctsChangeId: state.corrected?.id ?? null,
      normalized,
      drafted,
      lessonIds: state.lessons.map((l) => l.id),
      sharedTrace: trace.toJSON(),
      error:
        dropped.length === 0
          ? null
          : dropped
              .map((d) => `Draft for ${d.articleId ?? 'a new article'} dropped: ${d.error}`)
              .join('\n'),
      missingFields: fieldsMissingFromChange(state.change, normalized),
    });
    log.info({ ...saved, dropped: dropped.length }, 'change processed');
    return { result: { ...saved, droppedDrafts: dropped } };
  }

  /** Ends the run without throwing, so the job is not retried for one unusable reply. */
  async function failChange(state: ChangeGraphStateValue): Promise<Partial<ChangeGraphStateValue>> {
    const failure = requirePresent(state.failure, 'failure');
    await recordChangeFailure(deps.db, state.change.id, failure);
    log.warn({ failure }, 'change failed');
    return { result: { status: 'failed', proposalIds: [], droppedDrafts: [] } };
  }

  const graph = new StateGraph(ChangeGraphState)
    .addNode('normalizeChange', normalizeChange)
    .addNode('retrieveLessons', retrieveLessonsForChange)
    .addNode('findCandidates', findCandidates)
    .addNode('screenCandidates', screenCandidates)
    .addNode('planActions', planActions)
    .addNode('draftActions', draftActions)
    .addNode('persistProposals', persistProposals)
    .addNode('failChange', failChange)
    .addEdge(START, 'normalizeChange')
    .addConditionalEdges(
      'normalizeChange',
      (state) => (state.failure ? 'failChange' : 'retrieveLessons'),
      ['failChange', 'retrieveLessons'],
    )
    .addEdge('retrieveLessons', 'findCandidates')
    .addEdge('findCandidates', 'screenCandidates')
    .addEdge('screenCandidates', 'planActions')
    .addConditionalEdges(
      'planActions',
      (state) => {
        if (state.failure) return 'failChange';
        return state.actions.length > 0 ? 'draftActions' : 'persistProposals';
      },
      ['failChange', 'draftActions', 'persistProposals'],
    )
    .addEdge('draftActions', 'persistProposals')
    .addEdge('persistProposals', END)
    .addEdge('failChange', END)
    .compile();

  const final = await graph.invoke({ change });
  return requirePresent(final.result, 'result');
}

/** The earlier change as the normalize prompt shows it, with its full note. */
function earlierNoteOf(change: ChangeRow) {
  return {
    externalId: change.externalId,
    publishedOn: toIsoDate(change.publishedAt),
    description: change.description,
  };
}

/** One line of the earlier-changes list a correction in words may refer to. */
function earlierChangeSummaryOf(change: ChangeRow) {
  return {
    externalId: change.externalId,
    publishedOn: toIsoDate(change.publishedAt),
    title: change.title ?? change.description.slice(0, 100),
  };
}

/**
 * Turns the model's plan into actions that can be drafted. The plan is model output, so every rule
 * the drafting and review steps rely on is enforced here by code: anything that breaks one is skipped
 * and reported (`skipped`), never guessed.
 */
async function checkPlannedActions(
  deps: CoreDeps,
  planned: readonly PlannedAction[],
  context: { candidates: readonly ScreenedCandidate[]; futureDate: string | null },
): Promise<{
  actions: DraftableAction[];
  skipped: { action: PlannedAction; why: string }[];
  deferred: string[];
}> {
  const { candidates, futureDate } = context;
  const candidatesById = new Map(candidates.map((c) => [c.article.articleId, c]));
  const actions: DraftableAction[] = [];
  const skipped: { action: PlannedAction; why: string }[] = [];
  const deferred: string[] = [];
  let createdCount = 0;

  for (const action of planned) {
    if (action.type === 'create') {
      // 1. A new article is drafted to the planned title and category and checked against them, so
      //    without both there is nothing to draft or check: skip rather than invent them.
      if (!action.title || !action.category) {
        skipped.push({ action, why: 'create needs a title and a category' });
        continue;
      }
      createdCount += 1;
      // 2. Style example for the new article: a candidate of the same category (the most relevant
      //    sibling, since candidates are in search order), else the category's first active article.
      const sameCategory = candidates.find((c) => c.article.category === action.category);
      actions.push({
        type: 'create',
        key: `new-${createdCount}`,
        title: action.title,
        category: action.category,
        example:
          sameCategory?.article ??
          (await loadFirstActiveArticleInCategory(deps.db, action.category)),
        rationale: action.rationale,
        changeQuote: action.changeQuote,
      });
      continue;
    }

    // 3. Update and archive only target candidates: their current version is loaded and was screened,
    //    so an id the model made up (or one from outside the search) is never drafted against.
    const candidate = action.articleId ? candidatesById.get(action.articleId) : undefined;
    if (!candidate) {
      skipped.push({ action, why: 'not one of the candidate articles' });
      continue;
    }
    // 4. One action per article (the first wins): two proposals for one article would conflict at
    //    review, since accepting one makes the other's base version stale.
    const articleId = candidate.article.articleId;
    if (actions.some((a) => a.type !== 'create' && a.article.articleId === articleId)) {
      skipped.push({ action, why: 'the article already has an action' });
      continue;
    }
    const common = {
      key: articleId,
      article: candidate.article,
      rationale: action.rationale,
      changeQuote: action.changeQuote,
      articleQuote: candidate.screen?.evidenceQuote ?? '',
    };
    if (action.type === 'update') {
      actions.push({ type: 'update', ...common });
    } else if (futureDate) {
      // 5. Never archive what still exists today (D9): when the change takes effect later, readers
      //    still need the article until then, so it gets a notice of what is coming instead.
      deferred.push(articleId);
      actions.push({
        type: 'update',
        ...common,
        rationale: `${action.rationale} Not archived: the change takes effect on ${futureDate}, so add a notice of what is coming instead.`,
      });
    } else {
      // 6. The replacement readers are sent to must be another candidate the plan saw: never the
      //    archived article itself, and never an id the model made up.
      const replacement = action.replacementArticleId;
      actions.push({
        type: 'archive',
        ...common,
        replacementArticleId:
          replacement && replacement !== articleId && candidatesById.has(replacement)
            ? replacement
            : null,
      });
    }
  }
  return { actions, skipped, deferred };
}

/** The earliest effective date after today (`YYYY-MM-DD`), or null when every date has passed. */
function earliestFutureEffectiveDate(normalized: NormalizedChange, today: string): string | null {
  const future = normalized.effectiveDates
    .map((d) => d.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date > today)
    .sort();
  return future[0] ?? null;
}

/** What lessons are ranked against: the normalized change's title and facts. */
export function lessonQueryText(normalized: NormalizedChange): string {
  return `${normalized.title}\n${normalized.facts.join('\n')}`;
}

/** Title, type and plans of a manual change come from the normalize step; a feed change has its own. */
function fieldsMissingFromChange(
  change: ChangeRow,
  normalized: NormalizedChange,
): { title?: string; changeType?: ChangeType; plansAffected?: string[] } {
  return {
    ...(change.title ? {} : { title: normalized.title }),
    ...(change.changeType ? {} : { changeType: normalized.changeType }),
    ...(change.plansAffected.length > 0 ? {} : { plansAffected: normalized.plans }),
  };
}
