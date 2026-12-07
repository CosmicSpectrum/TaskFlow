/** Loads `eval/questions.yaml` and normalizes its three question shapes into `EvalCase`s. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  AnswerOutcomeSchema,
  ArticleIdSchema,
  type AnswerOutcome,
  DeclineReasonSchema,
  type DeclineReason,
} from '@kb/shared';
import { parse } from 'yaml';
import { z } from 'zod';

export const QUESTIONS_FILE = fileURLToPath(new URL('../questions.yaml', import.meta.url));

/** What one answer must look like. */
export interface Expectation {
  outcome: AnswerOutcome;
  /** Accepted reasons when the outcome is `declined`; empty otherwise. */
  declineReasons: DeclineReason[];
  /** Every group must be cited; any article of a group satisfies it. */
  mustCite: string[][];
  mustInclude: string[];
  mustNotInclude: string[];
  /** Strings that no correct answer can contain (checked by code, not by the judge). */
  forbiddenTokens: string[];
  /** After a product change: each cited group must include a version newer than the seed. */
  requiresUpdatedCitation: boolean;
}

export interface Turn {
  /** Row label in the report: `q01`, `q02.1`, `q14.after`. */
  label: string;
  question: string;
  expect: Expectation;
}

export type EvalCase =
  /** One or more turns asked in one conversation, on the untouched seed. */
  | { kind: 'conversation'; id: string; category: string; turns: Turn[] }
  /** Ask, apply product changes, ask again in a new conversation, on its own database. */
  | {
      kind: 'post_change';
      id: string;
      category: string;
      changeIds: string[];
      before: Turn;
      after: Turn;
    };

// Strict objects: a misspelled key must fail loudly, not silently drop a check.
const expectationShape = {
  expected_outcome: AnswerOutcomeSchema,
  decline_reason: z.union([DeclineReasonSchema, z.array(DeclineReasonSchema).min(1)]).optional(),
  must_cite: z.array(z.array(ArticleIdSchema).min(1)),
  must_include: z.array(z.string().min(1)),
  must_not_include: z.array(z.string().min(1)),
  forbidden_tokens: z.array(z.string().min(1)).default([]),
};
const ExpectationSchema = z
  .strictObject(expectationShape)
  .refine((e) => (e.expected_outcome === 'declined') === (e.decline_reason !== undefined), {
    message: 'decline_reason is required for declined questions, and only for them',
  });

const header = { id: z.string().min(1), category: z.string().min(1), notes: z.string().optional() };

const SingleSchema = z.strictObject({
  ...header,
  question: z.string().min(1),
  ...expectationShape,
});
const FollowUpSchema = z.strictObject({
  ...header,
  turns: z.array(z.strictObject({ question: z.string().min(1), ...expectationShape })).min(2),
});
const PostChangeSchema = z.strictObject({
  ...header,
  question: z.string().min(1),
  change: z.array(z.string().min(1)).min(1),
  before: ExpectationSchema,
  after: ExpectationSchema,
});

const FileSchema = z.strictObject({
  questions: z.array(z.union([PostChangeSchema, FollowUpSchema, SingleSchema])).min(1),
});

function toExpectation(
  raw: z.input<typeof ExpectationSchema>,
  requiresUpdatedCitation = false,
): Expectation {
  const checked = ExpectationSchema.parse(raw);
  return {
    outcome: checked.expected_outcome,
    declineReasons: [checked.decline_reason ?? []].flat(),
    mustCite: checked.must_cite,
    mustInclude: checked.must_include,
    mustNotInclude: checked.must_not_include,
    forbiddenTokens: checked.forbidden_tokens,
    requiresUpdatedCitation,
  };
}

export function parseQuestions(yaml: string): EvalCase[] {
  const { questions } = FileSchema.parse(parse(yaml));
  return questions.map((q): EvalCase => {
    const { id, category } = q;
    if ('change' in q) {
      return {
        kind: 'post_change',
        id,
        category,
        changeIds: q.change,
        before: { label: `${id}.before`, question: q.question, expect: toExpectation(q.before) },
        after: { label: `${id}.after`, question: q.question, expect: toExpectation(q.after, true) },
      };
    }
    if ('turns' in q) {
      const turns = q.turns.map(({ question, ...expectation }, i) => ({
        label: `${id}.${i + 1}`,
        question,
        expect: toExpectation(expectation),
      }));
      return { kind: 'conversation', id, category, turns };
    }
    const { question, notes: _notes, id: _id, category: _category, ...expectation } = q;
    const expect = toExpectation(expectation);
    return { kind: 'conversation', id, category, turns: [{ label: id, question, expect }] };
  });
}

export async function loadQuestions(file = QUESTIONS_FILE): Promise<EvalCase[]> {
  return parseQuestions(await readFile(file, 'utf8'));
}

/** `--only q14,q15`. Unknown ids are an error, so a typo never "passes" by running nothing. */
export function selectCases(cases: EvalCase[], only: string[]): EvalCase[] {
  const known = new Set(cases.map((c) => c.id));
  const unknown = only.filter((id) => !known.has(id));
  if (unknown.length > 0) throw new Error(`Unknown question id(s): ${unknown.join(', ')}`);
  return only.length === 0 ? cases : cases.filter((c) => only.includes(c.id));
}
