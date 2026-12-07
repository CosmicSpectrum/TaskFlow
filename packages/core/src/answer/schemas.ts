import { z } from 'zod';

import { blankToNull } from '../llm/structured-output.ts';

/**
 * Structured outputs of the answer graph's model steps, validated with zod. Every field is required
 * and none is nullable (Gemini's response schema rejects nullable types, `llm/structured-output.ts`):
 * "none" is "", mapped to null by `toGrade` / `toAnswerDraft` right after the call.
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
        .describe('Which part of the question this source answers; "" when not relevant.'),
    }),
  ),
});
type GradeOutput = z.infer<typeof GradeSchema>;
/** A grading: `answers` is null when the source answers nothing. */
export type Grade = Omit<GradeOutput, 'grades'> & {
  grades: (Omit<GradeOutput['grades'][number], 'answers'> & { answers: string | null })[];
};

/** The model's grading with "" as null. */
export function toGrade(output: GradeOutput): Grade {
  return {
    ...output,
    grades: output.grades.map((g) => ({ ...g, answers: blankToNull(g.answers) })),
  };
}

/**
 * Step `generate` (prompts/answer.ts). Citations name a source by its number; code fills in the
 * article and version, so the model never copies ids. `declined` always means "not covered": off-topic
 * and injection are decided at grading, and `verification_failed` by code.
 */
export const AnswerDraftSchema = z.object({
  status: z.enum(['answered', 'partial', 'declined']),
  answer: z.string().describe('The answer with [n] citation markers; empty when declined.'),
  citations: z.array(
    z.object({
      source: z.number().int().min(1).describe('The source number, as given.'),
      quote: z.string().describe('One passage copied exactly from that source.'),
    }),
  ),
  missingPart: z
    .string()
    .describe('Partial answers: short phrase naming what the sources do not cover; "" otherwise.'),
});
type AnswerDraftOutput = z.infer<typeof AnswerDraftSchema>;
/** An answer draft: `missingPart` is null unless the model named one. */
export type AnswerDraft = Omit<AnswerDraftOutput, 'missingPart'> & { missingPart: string | null };

/** The model's draft with "" as null. */
export function toAnswerDraft(output: AnswerDraftOutput): AnswerDraft {
  return { ...output, missingPart: blankToNull(output.missingPart) };
}

/** Step `verify` (prompts/verify.ts). */
export const VerdictSchema = z.object({
  supported: z.boolean().describe('True only if every claim is supported by the cited quotes.'),
  unsupportedClaims: z.array(z.string()).describe('Each unsupported claim, in a few words.'),
});
export type Verdict = z.infer<typeof VerdictSchema>;
