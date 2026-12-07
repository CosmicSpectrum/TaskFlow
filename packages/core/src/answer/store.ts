import { articles, questions } from '@kb/db';
import { asc, eq, inArray, sql } from '@kb/db/orm';
import {
  type Citation,
  type Conversation,
  GAP_REASONS,
  type GapListResponse,
  type GapReason,
  type Trace,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError } from '../errors.ts';
import type { AnswerResult } from './graph.ts';

/** Inserts the `questions` row of an answered, partial or declined question; returns id and time. */
export async function saveQuestion(
  deps: Pick<CoreDeps, 'db'>,
  input: {
    conversationId: string;
    question: string;
    standaloneQuestion: string | null;
    result: AnswerResult;
    trace: Trace;
  },
): Promise<{ id: string; createdAt: Date }> {
  const [row] = await deps.db
    .insert(questions)
    .values({
      conversationId: input.conversationId,
      question: input.question,
      standaloneQuestion: input.standaloneQuestion,
      answer: input.result.answer,
      outcome: input.result.outcome,
      declineReason: input.result.declineReason,
      missingPart: input.result.missingPart,
      citations: input.result.citations,
      trace: input.trace,
    })
    .returning({ id: questions.id, createdAt: questions.createdAt });
  if (!row) throw new Error('inserting the question returned no row');
  return row;
}

/** The current version id of each article, to compute a citation's `updatedSince` at read time. */
async function currentVersionIds(
  deps: Pick<CoreDeps, 'db'>,
  articleIds: readonly string[],
): Promise<Map<string, string | null>> {
  if (articleIds.length === 0) return new Map();
  const rows = await deps.db
    .select({ id: articles.id, currentVersionId: articles.currentVersionId })
    .from(articles)
    .where(inArray(articles.id, [...new Set(articleIds)]));
  return new Map(rows.map((row) => [row.id, row.currentVersionId]));
}

/**
 * GET /api/conversations/:id — turns oldest first; each citation's `updatedSince` computed at read
 * time: true when the article's current version is no longer the cited one (a newer version, an
 * archive or a rollback). Throws `NotFoundError('conversation')`.
 */
export async function getConversation(
  deps: Pick<CoreDeps, 'db'>,
  conversationId: string,
): Promise<Conversation> {
  const rows = await deps.db
    .select()
    .from(questions)
    .where(eq(questions.conversationId, conversationId))
    .orderBy(asc(questions.createdAt));
  if (rows.length === 0) throw new NotFoundError('conversation', conversationId);

  const current = await currentVersionIds(
    deps,
    rows.flatMap((row) => row.citations.map((c) => c.articleId)),
  );
  return {
    id: conversationId,
    turns: rows.map((row) => ({
      questionId: row.id,
      question: row.question,
      standaloneQuestion: row.standaloneQuestion,
      outcome: row.outcome,
      answer: row.answer,
      missingPart: row.missingPart,
      declineReason: row.declineReason,
      citations: row.citations.map((c): Citation => ({
        ...c,
        updatedSince: current.get(c.articleId) !== c.versionId,
      })),
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

interface GapRow extends Record<string, unknown> {
  question: string;
  reason: GapReason;
  missing_part: string | null;
  times_asked: number;
  last_asked_at: Date | string;
}

/**
 * GET /api/gaps (C9): declines for `not_covered` / `verification_failed`, plus partial answers (reason
 * `not_covered`, with their missing part). Off-topic and injection declines are not gaps. Grouped by
 * question, ignoring case and surrounding spaces (a follow-up by its standalone question, which reads
 * without the conversation), and reason; each group shows the wording and missing part of its latest
 * asking. Most recently asked first.
 */
export async function listGaps(deps: Pick<CoreDeps, 'db'>): Promise<GapListResponse> {
  const asked = sql`coalesce(${questions.standaloneQuestion}, ${questions.question})`;
  const latestFirst = sql`ORDER BY ${questions.createdAt} DESC`;
  const result = await deps.db.execute<GapRow>(sql`
    SELECT (array_agg(${asked} ${latestFirst}))[1] AS question,
           coalesce(${questions.declineReason}::text, 'not_covered') AS reason,
           (array_agg(${questions.missingPart} ${latestFirst}))[1] AS missing_part,
           count(*)::int AS times_asked,
           max(${questions.createdAt}) AS last_asked_at
    FROM ${questions}
    WHERE (${questions.outcome} = 'declined'
           AND ${inArray(questions.declineReason, [...GAP_REASONS])})
       OR (${questions.outcome} = 'partial' AND ${questions.missingPart} IS NOT NULL)
    GROUP BY lower(btrim(${asked})), reason
    ORDER BY last_asked_at DESC, question`);
  return {
    items: result.rows.map((row) => ({
      question: row.question,
      reason: row.reason,
      missingPart: row.missing_part,
      timesAsked: Number(row.times_asked),
      lastAskedAt: new Date(row.last_asked_at).toISOString(),
    })),
  };
}
