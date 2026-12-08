import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { AnswerOutcome, DeclineReason, StoredCitation } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { invokeWithTimeout } from '../llm/timeout.ts';
import { searchChunks } from '../retrieval/hybrid.ts';
import type { TraceRecorder } from '../trace/recorder.ts';
import { checkDraft, loadVersionTexts } from './check-draft.ts';
import { quoteContext } from './quotes.ts';
import type { HistoryTurn } from './history.ts';
import { DECLINE_MESSAGES, TRIMMED_NOTE, withMissingPart } from './messages.ts';
import { answerMessages } from './prompts/answer.ts';
import { gradeMessages } from './prompts/grade.ts';
import { rewriteQuestionMessages } from './prompts/rewrite-question.ts';
import { rewriteSearchMessages } from './prompts/rewrite-search.ts';
import { trimMessages } from './prompts/trim.ts';
import { verifyMessages } from './prompts/verify.ts';
import {
  type AnswerDraft,
  AnswerDraftSchema,
  GradeSchema,
  SearchQuerySchema,
  StandaloneQuestionSchema,
  VerdictSchema,
  toAnswerDraft,
  toGrade,
} from './schemas.ts';
import { type RelevantSource, type Source, newestFirst, toSource } from './sources.ts';
import { tidyDraft } from './tidy-draft.ts';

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

/** A state field that each node replaces as a whole, starting at `initial`. */
function replacedField<T>(initial: () => T) {
  return Annotation<T>({ reducer: (_previous, next) => next, default: initial });
}

const AnswerState = Annotation.Root({
  question: Annotation<string>,
  /** Only the `rewrite` node reads this (D7). */
  history: Annotation<HistoryTurn[]>,
  /**
   * What every step after `rewrite` works from; the question as asked when there is no history.
   * Set by `runAnswerGraph`: a default can't read `question`.
   */
  standaloneQuestion: Annotation<string>,
  searchQuery: Annotation<string>,
  searches: replacedField<number>(() => 0),
  retrieved: replacedField<Source[]>(() => []),
  /** Newest first: citation `source: n` is `relevant[n - 1]`. */
  relevant: replacedField<RelevantSource[]>(() => []),
  drafts: replacedField<number>(() => 0),
  draft: replacedField<AnswerDraft | null>(() => null),
  /** Why the last draft failed verification, given to the next one. */
  feedback: replacedField<string | null>(() => null),
  /** The claims the judge rejected in the last draft: what `trim` removes (C22). */
  unsupportedClaims: replacedField<string[]>(() => []),
  /** True once `trim` ran: the trimmed draft gets no further chance. */
  trimmed: replacedField<boolean>(() => false),
  /** Set by the node that ends the run. */
  result: replacedField<AnswerResult | null>(() => null),
});
type State = typeof AnswerState.State;

/**
 * Added to the judge's named claims in the feedback for the next draft (C22): a rejected draft tends
 * to add more markers on the same thin quotes; this says how to fix it. Only rejected drafts see it.
 */
const JUDGE_FEEDBACK_HOW_TO_FIX =
  "For each claim listed, cite a quote that states it, or leave the claim out. When the answer covers several items, write one bullet per item, each with its own citation whose quote states that item. Don't add new claims.";

/** Used when the judge rejects a draft without naming a claim, so the feedback is never empty. */
const GENERIC_JUDGE_FEEDBACK =
  'Some claims are not supported by the cited quotes. State only what the quotes say.';

function declined(reason: DeclineReason): AnswerResult {
  return {
    outcome: 'declined',
    answer: DECLINE_MESSAGES[reason],
    declineReason: reason,
    missingPart: null,
    citations: [],
  };
}

/** The source a citation names. `checkDraft` has already rejected numbers out of range. */
function citedSource(sources: readonly RelevantSource[], n: number): RelevantSource {
  const source = sources[n - 1];
  if (!source) throw new Error(`citation names source ${n}, which does not exist`);
  return source;
}

/** A verified draft as the final result: code fills in the article and version of each citation. */
function answered(draft: AnswerDraft, sources: readonly RelevantSource[]): AnswerResult {
  const citations = draft.citations.map((citation, i): StoredCitation => {
    const source = citedSource(sources, citation.source);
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
 * A trimmed draft that passed verification (C22): always partial, with a note that some details were
 * left out. A draft that was already partial keeps its missing part (and stays a knowledge gap).
 */
function trimmedAnswer(draft: AnswerDraft, sources: readonly RelevantSource[]): AnswerResult {
  const withNote = { ...draft, answer: `${draft.answer.trim()}\n\n${TRIMMED_NOTE}` };
  return { ...answered(withNote, sources), outcome: 'partial' };
}

// --- Routes (conditional edges) ---------------------------------------------------------------

/** Only a follow-up (a conversation with history) is rewritten into a standalone question. */
function routeStart(state: State) {
  return state.history.length > 0 ? 'rewrite' : 'retrieve';
}

/** Ended (off-topic, injection, or nothing relevant after the 2nd search), answer, or search again. */
function afterGrade(state: State) {
  if (state.result !== null) return END;
  return state.relevant.length > 0 ? 'generate' : 'rewrite-search';
}

/** A draft the model declined ends the run; any other draft is verified. */
function afterGenerate(state: State) {
  return state.result !== null ? END : 'verify';
}

/**
 * Verified, declined or trimmed already: the run ends. A last draft the judge rejected with named
 * claims is trimmed (C22); an earlier one is regenerated with the feedback.
 */
function afterVerify(state: State) {
  if (state.result !== null) return END;
  return state.drafts >= MAX_DRAFTS ? 'trim' : 'generate';
}

/** A trimmed draft is verified again, unless nothing was left of it. */
function afterTrim(state: State) {
  return state.result !== null ? END : 'verify';
}

/**
 * The answer graph (D3, D7) for one question; diagram (Mermaid, from `drawMermaid()`) and routes in
 * `./README.md`. Every node records a `TraceRecorder` step (latency, model, tokens, output). Only
 * `rewrite` sees the history; the other steps see the standalone question and the retrieved sources.
 */
export function buildAnswerGraph(deps: CoreDeps, trace: TraceRecorder) {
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

  // Runs even when retrieval found nothing: the question must still be classified, so an off-topic
  // request or an injection is never recorded as a knowledge gap (C9).
  async function grade(state: State): Promise<Partial<State>> {
    const graded = await trace.step('grade', (step) =>
      invokeWithTimeout(
        deps.models.chat('grade').withStructuredOutput(GradeSchema),
        gradeMessages({ question: state.standaloneQuestion, sources: state.retrieved }),
        step.config,
      ).then(toGrade),
    );
    // Off-topic requests and injections end here: declined, never retried, never a gap (C9).
    if (graded.questionType !== 'support') {
      return { relevant: [], result: declined(graded.questionType) };
    }
    const relevantTo = new Map(
      graded.grades.filter((g) => g.relevant).map((g) => [g.source, g.answers]),
    );
    const relevant = newestFirst(
      state.retrieved
        .map((source, i) => ({ ...source, relevantTo: relevantTo.get(i + 1) ?? null }))
        .filter((_, i) => relevantTo.has(i + 1)),
    );
    if (relevant.length === 0 && state.searches >= MAX_SEARCHES) {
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
    const retry =
      state.draft !== null && state.feedback !== null
        ? { draft: state.draft, feedback: state.feedback }
        : null;
    const draft = await trace.step(`generate:${state.drafts + 1}`, (step) =>
      deps.models
        .chat('answer')
        .withStructuredOutput(AnswerDraftSchema)
        .invoke(
          answerMessages({ question: state.standaloneQuestion, sources: state.relevant, retry }),
          step.config,
        )
        .then((output) => tidyDraft(toAnswerDraft(output))),
    );
    const drafts = state.drafts + 1;
    // The answer model can only decline as "not covered": off-topic and injection are decided at
    // grading, so it can never turn a gap into a non-gap.
    if (draft.status === 'declined') return { draft, drafts, result: declined('not_covered') };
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
    let unsupportedClaims: string[] = [];
    // The judge runs only on drafts whose quotes are real: a made-up quote is already a failure.
    if (problems.length === 0) {
      const citations = draft.citations.map((c) => {
        const source = citedSource(relevant, c.source);
        return {
          articleId: source.articleId,
          title: source.title,
          updatedAt: source.updatedAt,
          quote: c.quote,
          context: quoteContext(c.quote, source.content),
        };
      });
      // C22: the first draft gets the fast judge, whose rejections proved reliable (Flash agreed with
      // 23 of 24); the second and the trimmed draft get the stronger one, where the fast judge
      // rejected correct multi-quote and conflict claims.
      const judgeTask = state.drafts >= 2 || state.trimmed ? 'reverify' : 'verify';
      const verdict = await trace.step('verify:judge', (step) =>
        invokeWithTimeout(
          deps.models.chat(judgeTask).withStructuredOutput(VerdictSchema),
          verifyMessages({ question: state.standaloneQuestion, answer: draft.answer, citations }),
          step.config,
        ),
      );
      if (verdict.supported && verdict.unsupportedClaims.length === 0) {
        const result = state.trimmed ? trimmedAnswer(draft, relevant) : answered(draft, relevant);
        return { feedback: null, result };
      }
      unsupportedClaims = verdict.unsupportedClaims;
      feedback =
        verdict.unsupportedClaims.length === 0
          ? GENERIC_JUDGE_FEEDBACK
          : [
              'These claims are not supported by the cited quotes:',
              ...verdict.unsupportedClaims.map((claim) => `- ${claim}`),
              JUDGE_FEEDBACK_HOW_TO_FIX,
            ].join('\n');
    }

    // Declined: a trimmed draft that still fails, or a last draft with made-up quotes or a judge
    // verdict that names no claim to remove. A last draft with named claims goes to `trim` (C22).
    const lastDraft = state.drafts >= MAX_DRAFTS;
    if (state.trimmed || (lastDraft && unsupportedClaims.length === 0)) {
      return { feedback, unsupportedClaims, result: declined('verification_failed') };
    }
    return { feedback, unsupportedClaims };
  }

  // C22: instead of declining a whole answer over a few unsupported claims, remove exactly those
  // claims once and verify what is left. Never adds content; never runs on made-up quotes.
  async function trim(state: State): Promise<Partial<State>> {
    const { draft } = state;
    if (!draft) throw new Error('trim ran without a draft');
    const trimmed = await trace.step('trim', (step) =>
      deps.models
        .chat('answer')
        .withStructuredOutput(AnswerDraftSchema)
        .invoke(
          trimMessages({
            question: state.standaloneQuestion,
            draft,
            unsupportedClaims: state.unsupportedClaims,
          }),
          step.config,
        )
        .then((output) => tidyDraft(toAnswerDraft(output))),
    );
    if (trimmed.status === 'declined' || trimmed.answer.trim() === '') {
      return { draft: trimmed, trimmed: true, result: declined('verification_failed') };
    }
    return { draft: trimmed, trimmed: true };
  }

  return new StateGraph(AnswerState)
    .addNode('rewrite', rewrite)
    .addNode('retrieve', retrieve)
    .addNode('grade', grade)
    .addNode('rewrite-search', rewriteSearch)
    .addNode('generate', generate)
    .addNode('verify', verify)
    .addNode('trim', trim)
    .addConditionalEdges(START, routeStart, ['rewrite', 'retrieve'])
    .addEdge('rewrite', 'retrieve')
    .addEdge('retrieve', 'grade')
    .addConditionalEdges('grade', afterGrade, ['generate', 'rewrite-search', END])
    .addEdge('rewrite-search', 'retrieve')
    .addConditionalEdges('generate', afterGenerate, ['verify', END])
    .addConditionalEdges('verify', afterVerify, ['generate', 'trim', END])
    .addConditionalEdges('trim', afterTrim, ['verify', END])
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
  // Both start as the question; `rewrite` replaces them when there is history.
  const final = await buildAnswerGraph(deps, trace).invoke({
    question: input.question,
    history: input.history,
    standaloneQuestion: input.question,
    searchQuery: input.question,
  });
  if (!final.result) throw new Error('answer graph ended without a result');
  return { result: final.result, standaloneQuestion: final.standaloneQuestion };
}
