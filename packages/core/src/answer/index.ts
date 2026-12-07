/**
 * Answer graph (owner: B2, `core/answer/`), D7:
 * history window → (rewrite, only with history) → retrieve (`HybridRetriever`) → grade (all chunks,
 * one call) → (≤ 1 query rewrite + re-retrieve when nothing relevant) → generate with citations (sources
 * newest first, with dates) → verify (deterministic quote check + LLM judge; ≤ 1 regeneration with
 * feedback) → answer / partial / decline + knowledge gap. Persists a `questions` row with the trace
 * (`TraceRecorder`). Only the rewrite step sees history.
 */
import type { AskRequest, AskResponse, Conversation, GapListResponse } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotImplementedError } from '../errors.ts';

const OWNER = 'B2 (core/answer)' as const;

/**
 * POST /api/ask. Throws `LlmNotConfiguredError` before any work when no key is set, and
 * `NotFoundError('conversation')` for an unknown `conversationId`. The server owns history: it loads
 * the last turns from `questions`, never from the client. Off-topic / injection → declined with
 * `off_topic` / `injection` (logged, not a gap, C9). Citations carry the cited version's `versionNo`
 * and `versionCreatedAt` (stored, C12) and `updatedSince` (false for a new answer).
 * Specs: answering.feature (all `@deterministic` scenarios), follow-ups.feature (all `@deterministic`
 * scenarios), runtime.feature "Asking a question says clearly that no model is configured".
 */
export function answerQuestion(_deps: CoreDeps, _request: AskRequest): Promise<AskResponse> {
  throw new NotImplementedError('answer.answerQuestion', OWNER);
}

/**
 * GET /api/conversations/:id — turns oldest first; each citation's `updatedSince` computed at read
 * time (cited `versionId` ≠ the article's current version). Throws `NotFoundError('conversation')`.
 * Specs: answering.feature "A citation is marked when its article has moved on".
 */
export function getConversation(_deps: CoreDeps, _conversationId: string): Promise<Conversation> {
  throw new NotImplementedError('answer.getConversation', OWNER);
}

/**
 * GET /api/gaps — declines with a gap reason (`not_covered`, `verification_failed`) plus partial
 * answers (`missingPart`, reason `not_covered`), grouped by question text, most recently asked first
 * (C9). Off-topic and injection declines are not listed.
 * Specs: answering.feature "Only missing knowledge is listed as a knowledge gap".
 */
export function listGaps(_deps: CoreDeps): Promise<GapListResponse> {
  throw new NotImplementedError('answer.listGaps', OWNER);
}

/** One earlier turn of a conversation, as loaded from `questions` (oldest first). */
export interface HistoryTurn {
  question: string;
  /** The answer text (or decline message). Citations are never part of history. */
  answer: string;
}

export interface HistoryWindowOptions {
  /** Last N turns kept (config CHAT_HISTORY_TURNS, default 3). */
  maxTurns: number;
  /** Earlier answers truncated to this many characters (CHAT_ANSWER_TRUNCATE_CHARS, default 600). */
  answerMaxChars: number;
  /** Total token budget of the window (CHAT_HISTORY_MAX_TOKENS, default 1500). */
  maxTokens: number;
  /** Token estimator (default `estimateTokens` from `core/llm`). */
  countTokens?: (text: string) => number;
}

/**
 * Context management for the rewrite step (D7), pure: sliding window of the last `maxTurns` turns →
 * truncate each answer to `answerMaxChars` (plain text, no citations) → drop the oldest turns until the
 * total fits `maxTokens`; the most recent turn is always kept (truncated further if it alone exceeds
 * the budget). Returns the kept turns oldest first.
 * Specs: follow-ups.feature "Only the most recent turns are used", "Earlier answers enter the history
 * as short plain text", "History over the token budget drops the oldest turns first".
 */
export function buildHistoryWindow(
  _turns: readonly HistoryTurn[],
  _options: HistoryWindowOptions,
): HistoryTurn[] {
  throw new NotImplementedError('answer.buildHistoryWindow', OWNER);
}
