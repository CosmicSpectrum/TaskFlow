/**
 * Answer graph (`core/answer/`), D7:
 * history window → (rewrite, only with history) → retrieve (`searchChunks`) → grade (all chunks,
 * one call) → (≤ 1 query rewrite + re-retrieve when nothing relevant) → generate with citations (sources
 * newest first, with dates) → verify (deterministic quote check + LLM judge; ≤ 1 regeneration with
 * feedback) → answer / partial / decline + knowledge gap. Persists a `questions` row with the trace
 * (`TraceRecorder`). Only the rewrite step sees history. The graph itself: `graph.ts` (diagram and
 * routes: `README.md`); prompts, one per file: `prompts/`.
 */
import { randomUUID } from 'node:crypto';

import { type AskRequest, type AskResponse, makeAskRequestSchema } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError } from '../errors.ts';
import { TraceRecorder } from '../trace/recorder.ts';
import { runAnswerGraph } from './graph.ts';
import { type HistoryTurn, buildHistoryWindow, loadHistory } from './history.ts';
import { saveQuestion } from './store.ts';

export { MAX_DRAFTS, MAX_SEARCHES, RETRIEVE_K, type AnswerResult } from './graph.ts';
export { buildHistoryWindow, type HistoryTurn, type HistoryWindowOptions } from './history.ts';
export { normalizeForQuoteCheck, quoteAppearsIn, quoteContext } from './quotes.ts';
export { getConversation, listGaps } from './store.ts';

/**
 * POST /api/ask. Validates the question length (`QUESTION_MAX_CHARS`; a `ZodError` before any model
 * call), then throws `LlmNotConfiguredError` before any work when no key is set, and
 * `NotFoundError('conversation')` for an unknown `conversationId`. The server owns history: it loads
 * the last turns from `questions`, never from the client. Off-topic / injection → declined with
 * `off_topic` / `injection` (logged, not a gap, C9). Citations carry the cited version's `versionNo`
 * and `versionCreatedAt` (stored, C12) and `updatedSince` (false for a new answer).
 * Specs: answering.feature (all `@deterministic` scenarios), follow-ups.feature (all `@deterministic`
 * scenarios), runtime.feature "Asking a question says clearly that no model is configured".
 */
export async function answerQuestion(deps: CoreDeps, request: AskRequest): Promise<AskResponse> {
  // Parsing also drops anything else the client sent, such as a made-up history.
  const { question, conversationId } = makeAskRequestSchema(deps.config.QUESTION_MAX_CHARS).parse(
    request,
  );
  if (!deps.models.configured) throw new LlmNotConfiguredError('answer');

  let history: HistoryTurn[] = [];
  if (conversationId !== undefined) {
    const turns = await loadHistory(deps, conversationId, deps.config.CHAT_HISTORY_TURNS);
    history = buildHistoryWindow(turns, {
      maxTurns: deps.config.CHAT_HISTORY_TURNS,
      answerMaxChars: deps.config.CHAT_ANSWER_TRUNCATE_CHARS,
      maxTokens: deps.config.CHAT_HISTORY_MAX_TOKENS,
    });
  }

  const trace = new TraceRecorder({ clock: deps.clock });
  const { result, standaloneQuestion } = await runAnswerGraph(deps, trace, { question, history });
  const resolvedConversationId = conversationId ?? randomUUID();
  // Null for the first question: it was used as asked (AskResponse contract).
  const storedStandalone = history.length > 0 ? standaloneQuestion : null;
  const saved = await saveQuestion(deps, {
    conversationId: resolvedConversationId,
    question,
    standaloneQuestion: storedStandalone,
    result,
    trace: trace.toJSON(),
  });
  deps.logger.info(
    {
      questionId: saved.id,
      conversationId: resolvedConversationId,
      outcome: result.outcome,
      declineReason: result.declineReason,
      ...trace.totalUsage,
    },
    'question answered',
  );

  return {
    questionId: saved.id,
    conversationId: resolvedConversationId,
    outcome: result.outcome,
    answer: result.answer,
    missingPart: result.missingPart,
    declineReason: result.declineReason,
    // A new answer cites the current versions: nothing has moved on yet.
    citations: result.citations.map((citation) => ({ ...citation, updatedSince: false })),
    standaloneQuestion: storedStandalone,
  };
}
