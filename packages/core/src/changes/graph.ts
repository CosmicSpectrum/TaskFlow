/**
 * The change graph (D9) as an explicit LangGraph:
 *
 *   normalize → lessons → candidates → screen → plan ─┬─ (no actions) ─────────→ persist
 *                                                      └─ draft (per action) ──→ persist
 *
 * Each node is a plain async function over the graph state; every model call is a `TraceRecorder`
 * step. Shared steps (normalize … plan) go into every proposal's trace, followed by that proposal's
 * own draft / validate / compliance steps.
 */
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { ChangeType } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { type RetrievedLesson, retrieveLessons } from '../lessons/index.ts';
import { searchArticles } from '../retrieval/hybrid.ts';
import { TraceRecorder } from '../trace/recorder.ts';
import { type DraftOutcome, type ResolvedAction, draftAction } from './draft.ts';
import {
  type ArticleVersionContent,
  type ChangeRow,
  firstActiveArticleInCategory,
  knownCorrectedChange,
  listEarlierChanges,
  loadCurrentVersions,
} from './load.ts';
import { saveChangeProposals } from './persist.ts';
import { isoDate } from './prompts/format.ts';
import {
  type NormalizedChange,
  NormalizedChangeSchema,
  normalizePrompt,
} from './prompts/normalize.ts';
import { type PlannedAction, PlanSchema, planPrompt } from './prompts/plan.ts';
import { type ScreenResult, ScreenSchema, screenPrompt } from './prompts/screen.ts';

/** Candidate articles per change (D9: k = 10). */
export const CANDIDATE_K = 10;
/** Search queries used from the normalize step (it is asked for 3 to 5). */
export const MAX_SEARCH_QUERIES = 5;

export interface ProcessChangeResult {
  /** Final change status: `proposed` (≥ 1 proposal saved) or `no_impact`. */
  status: 'proposed' | 'no_impact';
  /** Ids of the proposals saved by this run. */
  proposalIds: string[];
  /** Drafts dropped after failing validation twice (C3), also recorded in `product_changes.error`. */
  droppedDrafts: { articleId: string | null; error: string }[];
}

export interface Candidate {
  article: ArticleVersionContent;
  screen: ScreenResult | null;
}

/** A field that each node replaces as a whole. */
function value<T>(initial: () => T) {
  return Annotation<T>({ reducer: (_previous, next) => next, default: initial });
}

const ChangeState = Annotation.Root({
  change: Annotation<ChangeRow>,
  /** The earlier change this one corrects (its facts are combined into `normalized`). */
  corrected: value<ChangeRow | null>(() => null),
  normalized: value<NormalizedChange | null>(() => null),
  lessons: value<RetrievedLesson[]>(() => []),
  candidates: value<Candidate[]>(() => []),
  actions: value<ResolvedAction[]>(() => []),
  outcomes: value<DraftOutcome[]>(() => []),
  result: value<ProcessChangeResult | null>(() => null),
});
type State = typeof ChangeState.State;

function required<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`change graph: ${what} is missing`);
  return value;
}

/** The change's own words; for a correction, both notes (change quotes may come from either). */
function changeText(state: Pick<State, 'change' | 'corrected'>): string {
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
  const today = isoDate(deps.clock.now());
  const log = deps.logger.child({ changeId: change.id });

  async function normalize(state: State): Promise<Partial<State>> {
    let corrected = await knownCorrectedChange(deps.db, state.change);
    const recent = corrected ? [] : await listEarlierChanges(deps.db, state.change);
    let normalized = await normalizeOnce('normalize', state.change, corrected, recent);

    // A correction described in words ("the November 16 announcement"): normalize again with both
    // notes, so drafting works from the combined facts (D9).
    const named = corrected ? null : normalized.correctsChangeId;
    const match = recent.find((c) => c.externalId === named);
    if (match) {
      corrected = match;
      normalized = await normalizeOnce('normalize:combined', state.change, corrected, []);
    }
    // A feed change's type is authoritative; manual changes take the normalized one.
    if (state.change.changeType)
      normalized = { ...normalized, changeType: state.change.changeType };
    return { corrected, normalized };
  }

  function normalizeOnce(
    stepName: string,
    current: ChangeRow,
    corrected: ChangeRow | null,
    recent: ChangeRow[],
  ): Promise<NormalizedChange> {
    return trace.step(stepName, (s) =>
      deps.models
        .chat('normalize')
        .withStructuredOutput(NormalizedChangeSchema, { name: 'normalize' })
        .invoke(
          normalizePrompt({
            description: current.description,
            earlier: corrected
              ? {
                  externalId: corrected.externalId,
                  publishedOn: isoDate(corrected.publishedAt),
                  description: corrected.description,
                }
              : null,
            recentChanges: recent.map((c) => ({
              externalId: c.externalId,
              publishedOn: isoDate(c.publishedAt),
              title: c.title ?? c.description.slice(0, 100),
            })),
          }),
          s.config,
        ),
    );
  }

  async function lessons(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
    const found = await trace.step('lessons', () =>
      retrieveLessons(deps, {
        changeType: normalized.changeType,
        text: lessonQueryText(normalized),
      }),
    );
    return { lessons: found };
  }

  async function candidates(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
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
    const versions = await loadCurrentVersions(
      deps.db,
      search.hits.map((h) => h.articleId),
    );
    const found = search.hits.flatMap((h) => {
      const article = versions.get(h.articleId);
      return article ? [{ article, screen: null }] : [];
    });
    return { candidates: found };
  }

  async function screen(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
    const screened = await Promise.all(
      state.candidates.map(async (candidate) => ({
        article: candidate.article,
        screen: await trace.step(`screen:${candidate.article.articleId}`, (s) =>
          deps.models
            .chat('screen')
            .withStructuredOutput(ScreenSchema, { name: 'screen' })
            .invoke(
              screenPrompt({ change: normalized, today, article: candidate.article }),
              s.config,
            ),
        ),
      })),
    );
    return { candidates: screened };
  }

  async function plan(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
    const planned = await trace.step('plan', (s) =>
      deps.models
        .chat('plan')
        .withStructuredOutput(PlanSchema, { name: 'plan' })
        .invoke(
          planPrompt({
            change: normalized,
            changeText: changeText(state),
            today,
            candidates: state.candidates.flatMap((c) =>
              c.screen ? [{ ...c.article, screen: c.screen }] : [],
            ),
            lessons: state.lessons,
          }),
          s.config,
        ),
    );
    const { actions, skipped, deferred } = await resolveActions(deps, planned.actions, {
      candidates: state.candidates,
      futureDate: firstFutureDate(normalized, today),
    });
    if (skipped.length > 0 || deferred.length > 0) {
      log.warn({ skipped, deferred }, 'plan corrected by code');
      // `deferred`: archives turned into updates with a notice, because the change is in the future.
      await trace.step('plan:checked', () => ({ skipped, deferred }));
    }
    return { actions };
  }

  async function draft(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
    const context = {
      deps,
      change: normalized,
      changeText: changeText(state),
      today,
      lessons: state.lessons,
    };
    return { outcomes: await Promise.all(state.actions.map((a) => draftAction(context, a))) };
  }

  async function persist(state: State): Promise<Partial<State>> {
    const normalized = required(state.normalized, 'normalized change');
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
      missingFields: missingFields(state.change, normalized),
    });
    log.info({ ...saved, dropped: dropped.length }, 'change processed');
    return { result: { ...saved, droppedDrafts: dropped } };
  }

  const graph = new StateGraph(ChangeState)
    .addNode('normalizeChange', normalize)
    .addNode('retrieveLessons', lessons)
    .addNode('findCandidates', candidates)
    .addNode('screenCandidates', screen)
    .addNode('planActions', plan)
    .addNode('draftActions', draft)
    .addNode('persistProposals', persist)
    .addEdge(START, 'normalizeChange')
    .addEdge('normalizeChange', 'retrieveLessons')
    .addEdge('retrieveLessons', 'findCandidates')
    .addEdge('findCandidates', 'screenCandidates')
    .addEdge('screenCandidates', 'planActions')
    .addConditionalEdges('planActions', (state) =>
      state.actions.length > 0 ? 'draftActions' : 'persistProposals',
    )
    .addEdge('draftActions', 'persistProposals')
    .addEdge('persistProposals', END)
    .compile();

  const final = await graph.invoke({ change });
  return required(final.result, 'result');
}

/**
 * Turns the plan into actions that can be drafted: update/archive must name a candidate article,
 * create needs a title and a category, and each article gets one action (the first). Anything else is
 * skipped and reported, never guessed.
 */
async function resolveActions(
  deps: CoreDeps,
  planned: readonly PlannedAction[],
  context: { candidates: readonly Candidate[]; futureDate: string | null },
): Promise<{
  actions: ResolvedAction[];
  skipped: { action: PlannedAction; why: string }[];
  deferred: string[];
}> {
  const { candidates, futureDate } = context;
  const byId = new Map(candidates.map((c) => [c.article.articleId, c]));
  const actions: ResolvedAction[] = [];
  const skipped: { action: PlannedAction; why: string }[] = [];
  const deferred: string[] = [];
  let created = 0;

  for (const action of planned) {
    if (action.type === 'create') {
      if (!action.title || !action.category) {
        skipped.push({ action, why: 'create needs a title and a category' });
        continue;
      }
      created += 1;
      const sameCategory = candidates.find((c) => c.article.category === action.category);
      actions.push({
        type: 'create',
        key: `new-${created}`,
        title: action.title,
        category: action.category,
        example:
          sameCategory?.article ?? (await firstActiveArticleInCategory(deps.db, action.category)),
        rationale: action.rationale,
        changeQuote: action.changeQuote,
      });
      continue;
    }

    const candidate = action.articleId ? byId.get(action.articleId) : undefined;
    if (!candidate) {
      skipped.push({ action, why: 'not one of the candidate articles' });
      continue;
    }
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
      // Never archive what still exists today (D9): the article gets a notice instead.
      deferred.push(articleId);
      actions.push({
        type: 'update',
        ...common,
        rationale: `${action.rationale} Not archived: the change takes effect on ${futureDate}, so add a notice of what is coming instead.`,
      });
    } else {
      const replacement = action.replacementArticleId;
      actions.push({
        type: 'archive',
        ...common,
        // Only an article the plan saw can be named as the replacement.
        replacementArticleId:
          replacement && replacement !== articleId && byId.has(replacement) ? replacement : null,
      });
    }
  }
  return { actions, skipped, deferred };
}

/** The earliest effective date after today (`YYYY-MM-DD`), or null when every date has passed. */
function firstFutureDate(normalized: NormalizedChange, today: string): string | null {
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
function missingFields(
  change: ChangeRow,
  normalized: NormalizedChange,
): { title?: string; changeType?: ChangeType; plansAffected?: string[] } {
  return {
    ...(change.title ? {} : { title: normalized.title }),
    ...(change.changeType ? {} : { changeType: normalized.changeType }),
    ...(change.plansAffected.length > 0 ? {} : { plansAffected: normalized.plans }),
  };
}
