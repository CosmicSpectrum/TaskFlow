import { questions } from '@kb/db';
import { desc, eq } from '@kb/db/orm';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError } from '../errors.ts';
import { estimateTokens } from '../llm/tokens.ts';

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

const ELLIPSIS = '…';

/** Citation markers such as `[1]` point at citations, which history never carries. */
function withoutCitationMarkers(answer: string): string {
  return answer.replace(/\s?\[\d+\]/g, '');
}

/** Cuts `text` to at most `maxChars` characters, ending with `…` when something was cut. */
function truncateChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= ELLIPSIS.length) return text.slice(0, Math.max(0, maxChars));
  return text.slice(0, maxChars - ELLIPSIS.length) + ELLIPSIS;
}

/** The longest prefix of `text` (with `…`) whose token count fits `maxTokens`. */
function truncateTokens(
  text: string,
  maxTokens: number,
  countTokens: (text: string) => number,
): string {
  if (countTokens(text) <= maxTokens) return text;
  // Binary search on the character length: token counts grow with the prefix length.
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (countTokens(truncateChars(text, mid)) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  return truncateChars(text, low);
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
  turns: readonly HistoryTurn[],
  options: HistoryWindowOptions,
): HistoryTurn[] {
  const countTokens = options.countTokens ?? estimateTokens;
  const turnTokens = (turn: HistoryTurn) => countTokens(turn.question) + countTokens(turn.answer);

  const recent = options.maxTurns > 0 ? turns.slice(-options.maxTurns) : [];
  const window = recent.map((turn) => ({
    question: turn.question,
    answer: truncateChars(withoutCitationMarkers(turn.answer), options.answerMaxChars),
  }));

  let total = window.reduce((sum, turn) => sum + turnTokens(turn), 0);
  while (window.length > 1 && total > options.maxTokens) {
    const oldest = window.shift();
    if (oldest) total -= turnTokens(oldest);
  }

  const last = window[0];
  if (window.length === 1 && last && total > options.maxTokens) {
    // The question keeps its tokens first: it is what a follow-up most often refers to.
    const question = truncateTokens(last.question, options.maxTokens, countTokens);
    const answerBudget = Math.max(0, options.maxTokens - countTokens(question));
    window[0] = { question, answer: truncateTokens(last.answer, answerBudget, countTokens) };
  }
  return window;
}

/**
 * Loads the last turns of a conversation from `questions`, oldest first. The server owns history
 * (D7): it is never taken from the client. An earlier follow-up is represented by its standalone
 * question, which reads correctly without the turns before it.
 * @throws NotFoundError('conversation') when the conversation has no stored turns.
 */
export async function loadHistory(
  deps: Pick<CoreDeps, 'db'>,
  conversationId: string,
  maxTurns: number,
): Promise<HistoryTurn[]> {
  const rows = await deps.db
    .select({
      question: questions.question,
      standaloneQuestion: questions.standaloneQuestion,
      answer: questions.answer,
    })
    .from(questions)
    .where(eq(questions.conversationId, conversationId))
    .orderBy(desc(questions.createdAt))
    // At least one row, so an existing conversation is recognized even when the window is 0 turns.
    .limit(Math.max(maxTurns, 1));
  if (rows.length === 0) throw new NotFoundError('conversation', conversationId);
  return rows
    .slice(0, maxTurns)
    .reverse()
    .map((row) => ({ question: row.standaloneQuestion ?? row.question, answer: row.answer }));
}
