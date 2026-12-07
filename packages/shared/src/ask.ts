import { z } from 'zod';

import { ArticleIdSchema, TimestampSchema, UuidSchema, listOf } from './common.ts';
import { AnswerOutcomeSchema, DeclineReasonSchema, GapReasonSchema } from './enums.ts';
import { LIMITS } from './limits.ts';

/**
 * A citation as stored on the question row. `updatedSince` is not stored: it is computed at read
 * time from `versionId` vs the article's current version.
 */
export const StoredCitationSchema = z.object({
  /** 1-based marker used in the answer text, e.g. `[1]`. */
  n: z.number().int().min(1),
  articleId: ArticleIdSchema,
  versionId: UuidSchema,
  /** Number of the cited version (source cards show "v3 · date", C12). */
  versionNo: z.number().int().min(1),
  /** `createdAt` of the cited version (C12). */
  versionCreatedAt: TimestampSchema,
  title: z.string(),
  /** Public help-center URL of the cited article (null for articles created in Knowledge Brain). */
  url: z.string().nullable(),
  /** Verbatim quote from the cited version; the article page highlights it (D7). */
  quote: z.string(),
});
export type StoredCitation = z.infer<typeof StoredCitationSchema>;

export const CitationSchema = StoredCitationSchema.extend({
  /** True when the article has a newer version than the one cited ("article updated since this answer"). */
  updatedSince: z.boolean(),
});
export type Citation = z.infer<typeof CitationSchema>;

/**
 * POST /api/ask body. The max question length comes from config (QUESTION_MAX_CHARS); the API builds
 * its schema with `makeAskRequestSchema(config.QUESTION_MAX_CHARS)`.
 */
export function makeAskRequestSchema(maxChars: number = LIMITS.questionMaxChars) {
  return z.object({
    question: z.string().trim().min(1).max(maxChars),
    /** Continue an existing conversation; omit to start a new one. History is loaded server-side (D7). */
    conversationId: UuidSchema.optional(),
  });
}
export const AskRequestSchema = makeAskRequestSchema();
export type AskRequest = z.infer<typeof AskRequestSchema>;

/** Answer fields shared by the ask response and conversation turns. */
const AnswerFieldsSchema = z.object({
  outcome: AnswerOutcomeSchema,
  /** The answer text, or the decline message when declined. */
  answer: z.string(),
  /** Partial answers: the part of the question the knowledge base does not cover (a gap, C9). */
  missingPart: z.string().nullable(),
  /** Set when `outcome` is `declined`. */
  declineReason: DeclineReasonSchema.nullable(),
  citations: z.array(CitationSchema),
  /** The follow-up question rewritten as a standalone question; null for the first turn. */
  standaloneQuestion: z.string().nullable(),
});

export const AskResponseSchema = AnswerFieldsSchema.extend({
  questionId: UuidSchema,
  conversationId: UuidSchema,
});
export type AskResponse = z.infer<typeof AskResponseSchema>;

/** One question/answer turn of a conversation. */
export const ConversationTurnSchema = AnswerFieldsSchema.extend({
  questionId: UuidSchema,
  question: z.string(),
  createdAt: TimestampSchema,
});
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

/** GET /api/conversations/:id — oldest turn first. */
export const ConversationSchema = z.object({
  id: UuidSchema,
  turns: z.array(ConversationTurnSchema),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/**
 * Knowledge gap (C9): declines with a gap reason, plus the missing part of partial answers
 * (reason `not_covered`, `missingPart` set). Grouped by question text.
 */
export const GapListItemSchema = z.object({
  question: z.string(),
  /** Partial answers only: what was missing. */
  missingPart: z.string().nullable(),
  reason: GapReasonSchema,
  timesAsked: z.number().int().min(1),
  lastAskedAt: TimestampSchema,
});
export type GapListItem = z.infer<typeof GapListItemSchema>;

/** GET /api/gaps — most recently asked first. */
export const GapListResponseSchema = listOf(GapListItemSchema);
export type GapListResponse = z.infer<typeof GapListResponseSchema>;
