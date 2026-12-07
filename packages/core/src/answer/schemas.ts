import { z } from 'zod';

/**
 * Structured outputs of the answer graph's model steps, validated with zod. Fields are `nullable`
 * rather than optional: Gemini's structured output handles explicit nulls more reliably.
 */

/** Step `rewrite` (prompts/rewrite-question.ts). */
export const StandaloneQuestionSchema = z.object({
  standaloneQuestion: z
    .string()
    .min(1)
    .describe('The follow-up rewritten so it can be understood without the conversation.'),
});

/** Step `rewrite-search` (prompts/rewrite-search.ts). */
export const SearchQuerySchema = z.object({
  query: z.string().min(1).describe('One new search query for the help center.'),
});

/** What kind of request the question is. Only `support` questions can be answered or become gaps. */
export const QUESTION_TYPES = ['support', 'off_topic', 'injection'] as const;

/** Step `grade` (prompts/grade.ts). */
export const GradeSchema = z.object({
  questionType: z.enum(QUESTION_TYPES),
  grades: z.array(
    z.object({
      source: z.number().int().min(1).describe('The source number, as given.'),
      relevant: z.boolean(),
      answers: z
        .string()
        .nullable()
        .describe('Which part of the question this source answers; null when not relevant.'),
    }),
  ),
});
export type Grade = z.infer<typeof GradeSchema>;

/** Step `generate` (prompts/answer.ts). `verification_failed` is decided by code, never the model. */
export const AnswerDraftSchema = z.object({
  status: z.enum(['answered', 'partial', 'declined']),
  answer: z.string().describe('The answer with [n] citation markers; empty when declined.'),
  citations: z.array(
    z.object({
      articleId: z.string(),
      versionId: z.string(),
      quote: z.string().describe('Copied word for word from the source.'),
    }),
  ),
  missingPart: z
    .string()
    .nullable()
    .describe('Partial answers: short phrase naming what the sources do not cover.'),
  declineReason: z.enum(['not_covered', 'off_topic', 'injection']).nullable(),
});
export type AnswerDraft = z.infer<typeof AnswerDraftSchema>;

/** Step `verify` (prompts/verify.ts). */
export const VerdictSchema = z.object({
  supported: z.boolean().describe('True only if every claim is supported by the cited quotes.'),
  unsupportedClaims: z.array(z.string()).describe('Each unsupported claim, in a few words.'),
});
export type Verdict = z.infer<typeof VerdictSchema>;
