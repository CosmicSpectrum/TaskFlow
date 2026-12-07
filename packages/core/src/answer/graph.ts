import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { AnswerOutcome, DeclineReason, StoredCitation } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { searchChunks } from '../retrieval/hybrid.ts';
import type { TraceRecorder } from '../trace/recorder.ts';
import { checkDraft, loadVersionTexts } from './check-draft.ts';
import type { HistoryTurn } from './history.ts';
import { DECLINE_MESSAGES, withMissingPart } from './messages.ts';
import { answerMessages } from './prompts/answer.ts';
import { gradeMessages } from './prompts/grade.ts';
import { rewriteQuestionMessages } from './prompts/rewrite-question.ts';
import { rewriteSearchMessages } from './prompts/rewrite-search.ts';
import { verifyMessages } from './prompts/verify.ts';
import {
  type AnswerDraft,
  AnswerDraftSchema,
  GradeSchema,
  SearchQuerySchema,
  StandaloneQuestionSchema,
  VerdictSchema,
} from './schemas.ts';
import { type Source, newestFirst, toSource } from './sources.ts';

/** Chunks retrieved per search (D7). */
export const RETRIEVE_K = 8;
/** The first search plus at most one rewritten search (D7). */
export const MAX_SEARCHES = 2;
/** The first draft plus at most one regeneration with feedback (D7). */
export const MAX_DRAFTS = 2;

/** How a question ends: what is stored on the `questions` row and returned to the agent. */
export interface AnswerResult {
  outcome: AnswerOutcome;
  /** The answer text, or the decline message. */
  answer: string;
  declineReason: DeclineReason | null;
  missingPart: string | null;
  citations: StoredCitation[];
}

const AnswerState = Annotation.Root({
  question: Annotation<string>,
  /** Only the `rewrite` node reads this (D7). */
  history: Annotation<HistoryTurn[]>,
  /** What every step after `rewrite` works from; the question as asked when there is no history. */
  standaloneQuestion: Annotation<string>,
  searchQuery: Annotation<string>,
  searches: Annotation<number>,
  retrieved: Annotation<Source[]>,
  relevant: Annotation<Source[]>,
  drafts: Annotation<number>,
  draft: Annotation<AnswerDraft | null>,
  /** Verification problems of the last draft, given to the next one. */
  feedback: Annotation<string | null>,
  /** Set by the node that ends the run. */
  result: Annotation<AnswerResult | null>,
});
type State = typeof AnswerState.State;

function declined(reason: DeclineReason): AnswerResult {
  return {
    outcome: 'declined',
    answer: DECLINE_MESSAGES[reason],
    declineReason: reason,
    missingPart: null,
    citations: [],
  };
}

/** A verified draft as the final result. Every citation matches a source (checked by `checkDraft`). */
function answered(draft: AnswerDraft, sources: readonly Source[]): AnswerResult {
  const citations = draft.citations.map((citation, i): StoredCitation => {
    const source = sources.find((s) => s.versionId === citation.versionId);
    if (!source) throw new Error(`verified citation ${citation.versionId} has no source`);
    return {
      n: i + 1,
      articleId: source.articleId,
      versionId: source.versionId,
      versionNo: source.versionNo,
      versionCreatedAt: source.updatedAt.toISOString(),
      title: source.title,
      url: source.url,
      quote: citation.quote,
    };
  });
  const partial = draft.status === 'partial' && draft.missingPart !== null;
  return {
    outcome: partial ? 'partial' : 'answered',
    answer: partial ? withMissingPart(draft.answer, draft.missingPart ?? '') : draft.answer.trim(),
    declineReason: null,
    missingPart: partial ? draft.missingPart : null,
    citations,
  };
}

/**
 * The answer graph (D3, D7) for one question:
 *
 * ```
 * START → [rewrite, only with history] → retrieve → grade ─┬─ relevant sources ──→ generate → verify
 *                                          ↑               ├─ nothing, 1st search → rewrite-search ─┐
 *                                          └───────────────┼────────────────────────────────────────┘
 *                                                          └─ nothing, 2nd search / off-topic / injection → END
 * verify ─┬─ passed → END                generate ─┬─ declined by the model → END
 *         ├─ failed, 1st draft → generate          └─ otherwise → verify
 *         └─ failed, 2nd draft → END (verification_failed)
 * ```
 *
 * Every node records a `TraceRecorder` step (latency, model, tokens, output). Only `rewrite` sees the
 * history; the other steps see the standalone question and the retrieved sources.
 */
function buildGraph(deps: CoreDeps, trace: TraceRecorder) {
  async function rewrite(state: State): Promise<Partial<State>> {
    const { standaloneQuestion } = await trace.step(
      'rewrite',
      (step) =>
        deps.models
          .chat('rewrite')
          .withStructuredOutput(StandaloneQuestionSchema)
          .invoke(
            rewriteQuestionMessages({ history: state.history, followUp: state.question }),
            step.config,
          ),
      { output: (out) => ({ historyTurns: state.history.length, ...out }) },
    );
    const question = standaloneQuestion.trim();
    return { standaloneQuestion: question, searchQuery: question };
  }

  async function retrieve(state: State): Promise<Partial<State>> {
    const { hits } = await trace.step(
      'retrieve',
      () => searchChunks(deps, state.searchQuery, { k: RETRIEVE_K }),
      {
        model: deps.models.embeddingModelName,
        output: ({ mode, hits }) => ({
          query: state.searchQuery,
          mode,
          hits: hits.map((h) => ({
            articleId: h.articleId,
            versionNo: h.versionNo,
            score: h.score,
          })),
        }),
      },
    );
    return { retrieved: hits.map(toSource), searches: state.searches + 1 };
  }

  async function grade(state: State): Promise<Partial<State>> {
    const searchesLeft = state.searches < MAX_SEARCHES;
    if (state.retrieved.length === 0) {
      return { relevant: [], result: searchesLeft ? null : declined('not_covered') };
    }
    const graded = await trace.step('grade', (step) =>
      deps.models
        .chat('grade')
        .withStructuredOutput(GradeSchema)
        .invoke(
          gradeMessages({ question: state.standaloneQuestion, sources: state.retrieved }),
          step.config,
        ),
    );
    // Off-topic requests and injections end here: declined, never retried, never a gap (C9).
    if (graded.questionType !== 'support') {
      return { relevant: [], result: declined(graded.questionType) };
    }
    const relevantNumbers = new Set(graded.grades.filter((g) => g.relevant).map((g) => g.source));
    const relevant = state.retrieved.filter((_, i) => relevantNumbers.has(i + 1));
    if (relevant.length === 0 && !searchesLeft) {
      return { relevant, result: declined('not_covered') };
    }
    return { relevant };
  }

  async function rewriteSearch(state: State): Promise<Partial<State>> {
    const { query } = await trace.step('rewrite-search', (step) =>
      deps.models
        .chat('rewrite')
        .withStructuredOutput(SearchQuerySchema)
        .invoke(
          rewriteSearchMessages({
            question: state.standaloneQuestion,
            previousQuery: state.searchQuery,
          }),
          step.config,
        ),
    );
    return { searchQuery: query.trim() };
  }

  async function generate(state: State): Promise<Partial<State>> {
    const draft = await trace.step(`generate:${state.drafts + 1}`, (step) =>
      deps.models
        .chat('answer')
        .withStructuredOutput(AnswerDraftSchema)
        .invoke(
          answerMessages({
            question: state.standaloneQuestion,
            sources: newestFirst(state.relevant),
            feedback: state.feedback,
          }),
          step.config,
        ),
    );
    const drafts = state.drafts + 1;
    if (draft.status === 'declined') {
      return { draft, drafts, result: declined(draft.declineReason ?? 'not_covered') };
    }
    return { draft, drafts };
  }

  async function verify(state: State): Promise<Partial<State>> {
    const { draft, relevant } = state;
    if (!draft) throw new Error('verify ran without a draft');

    const problems = await trace.step(
      'verify:quotes',
      async () =>
        checkDraft(
          draft,
          relevant,
          await loadVersionTexts(
            deps,
            relevant.map((s) => s.versionId),
          ),
        ),
      { output: (found) => ({ passed: found.length === 0, problems: found }) },
    );

    let feedback = problems.join('\n');
    // The judge runs only on drafts whose quotes are real: a made-up quote is already a failure.
    if (problems.length === 0) {
      const verdict = await trace.step('verify:judge', (step) =>
        deps.models
          .chat('verify')
          .withStructuredOutput(VerdictSchema)
          .invoke(verifyMessages({ question: state.standaloneQuestion, draft }), step.config),
      );
      if (verdict.supported && verdict.unsupportedClaims.length === 0) {
        return { feedback: null, result: answered(draft, relevant) };
      }
      feedback = [
        'These claims are not supported by the cited quotes:',
        ...verdict.unsupportedClaims.map((claim) => `- ${claim}`),
      ].join('\n');
    }

    if (state.drafts >= MAX_DRAFTS) return { feedback, result: declined('verification_failed') };
    return { feedback };
  }

  const ended = (state: State) => state.result !== null;

  return new StateGraph(AnswerState)
    .addNode('rewrite', rewrite)
    .addNode('retrieve', retrieve)
    .addNode('grade', grade)
    .addNode('rewrite-search', rewriteSearch)
    .addNode('generate', generate)
    .addNode('verify', verify)
    .addConditionalEdges(START, (state) => (state.history.length > 0 ? 'rewrite' : 'retrieve'), [
      'rewrite',
      'retrieve',
    ])
    .addEdge('rewrite', 'retrieve')
    .addEdge('retrieve', 'grade')
    .addConditionalEdges(
      'grade',
      (state) => {
        if (ended(state)) return END;
        return state.relevant.length > 0 ? 'generate' : 'rewrite-search';
      },
      ['generate', 'rewrite-search', END],
    )
    .addEdge('rewrite-search', 'retrieve')
    .addConditionalEdges('generate', (state) => (ended(state) ? END : 'verify'), ['verify', END])
    .addConditionalEdges('verify', (state) => (ended(state) ? END : 'generate'), ['generate', END])
    .compile({ name: 'answer-graph' });
}

/**
 * Runs the answer graph for one question. `history` is the already-windowed conversation; empty for
 * the first question, which is then used as asked.
 */
export async function runAnswerGraph(
  deps: CoreDeps,
  trace: TraceRecorder,
  input: { question: string; history: HistoryTurn[] },
): Promise<{ result: AnswerResult; standaloneQuestion: string }> {
  const final = await buildGraph(deps, trace).invoke({
    question: input.question,
    history: input.history,
    standaloneQuestion: input.question,
    searchQuery: input.question,
    searches: 0,
    retrieved: [],
    relevant: [],
    drafts: 0,
    draft: null,
    feedback: null,
    result: null,
  });
  if (!final.result) throw new Error('answer graph ended without a result');
  return { result: final.result, standaloneQuestion: final.standaloneQuestion };
}
