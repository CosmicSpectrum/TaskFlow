/**
 * Regression test for the first live run: Gemini rejected the normalize call with a 400 because
 * `correctsChangeId: z.string().nullable()` became `type: ["string", "null"]` in its responseSchema.
 * The fake models never validate schemas, so every model-facing schema is converted here exactly as
 * LangChain sends it to Gemini (no request is made) and checked against Gemini's Schema object.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { toAnswerDraft, toGrade } from '../../src/answer/schemas.ts';
import { NormalizedChangeSchema, toNormalizedChange } from '../../src/changes/prompts/normalize.ts';
import { toPlan } from '../../src/changes/prompts/plan.ts';
import {
  MODEL_OUTPUT_SCHEMAS,
  geminiProblemsOf,
  geminiResponseSchema,
  structuredOutputSchemaNames,
} from '../../src/testing/index.ts';
import { normalizedFor } from '../support/change-fixtures.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** TypeScript files under `dir`, recursively. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => join(e.parentPath, e.name));
}

describe('Gemini response schemas', () => {
  it.each(Object.entries(MODEL_OUTPUT_SCHEMAS))('%s is accepted by Gemini', async (_, schema) => {
    expect(await geminiProblemsOf(schema)).toEqual([]);
  });

  it('rejects the schema that failed live (nullable correctsChangeId)', async () => {
    const live = NormalizedChangeSchema.extend({
      correctsChangeId: z.string().nullable().describe('… or null'),
    });
    expect(await geminiProblemsOf(live)).toEqual([
      '$.properties.correctsChangeId.type: a list (["string","null"]); Gemini takes one type',
    ]);
  });

  it('rejects the other constructs Gemini cannot take', async () => {
    const schema = z.object({
      nullableEnum: z.enum(['a', 'b']).nullable(),
      union: z.union([z.string(), z.number()]),
      literal: z.literal('x'),
      tuple: z.tuple([z.string(), z.number()]),
      emptyEnum: z.enum(['', 'a']),
      email: z.string().email(),
    });
    const problems = (await geminiProblemsOf(schema)).join('\n');
    expect(problems).toContain('$.properties.nullableEnum.anyOf: not a Gemini Schema field');
    expect(problems).toContain('$.properties.union.type: a list (["string","number"])');
    expect(problems).toContain('$.properties.literal.const: not a Gemini Schema field');
    expect(problems).toContain('$.properties.tuple.prefixItems: not a Gemini Schema field');
    expect(problems).toContain('$.properties.emptyEnum.enum: Gemini takes non-empty strings only');
    expect(problems).toContain('$.properties.email.format: "email"');
  });

  it('converts through LangChain, without sending a request', async () => {
    expect(
      await geminiResponseSchema(z.object({ id: z.string().describe('An id') })),
    ).toMatchObject({
      type: 'object',
      properties: { id: { type: 'string', description: 'An id' } },
      required: ['id'],
    });
  });

  // Test doubles (`src/testing`) are not model calls: skipped.
  it('lists every schema passed to withStructuredOutput in the apps and packages', () => {
    const roots = ['packages', 'apps'].flatMap((top) =>
      readdirSync(join(REPO_ROOT, top), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(REPO_ROOT, top, e.name, 'src')),
    );
    const used = roots
      .flatMap((root) => {
        try {
          return tsFiles(root);
        } catch {
          return []; // a package without src/
        }
      })
      .filter((file) => !file.includes('/src/testing/'))
      .flatMap((file) =>
        structuredOutputSchemaNames(readFileSync(file, 'utf8')).map((name) => ({
          file: relative(REPO_ROOT, file),
          name,
        })),
      );
    expect(used.length).toBeGreaterThanOrEqual(Object.keys(MODEL_OUTPUT_SCHEMAS).length);
    expect(used.filter(({ name }) => !(name in MODEL_OUTPUT_SCHEMAS))).toEqual([]);
  });
});

describe('model "none" values map back to null', () => {
  it('normalize: "" correctsChangeId is null', () => {
    const output = { ...normalizedFor('CHG-002'), correctsChangeId: '' };
    expect(toNormalizedChange(output).correctsChangeId).toBeNull();
    expect(toNormalizedChange({ ...output, correctsChangeId: 'CHG-001' }).correctsChangeId).toBe(
      'CHG-001',
    );
  });

  it('plan: "" ids and title, and the "none" category, are null', () => {
    const plan = toPlan({
      actions: [
        {
          type: 'update',
          articleId: 'kb-001',
          title: '',
          category: 'none',
          replacementArticleId: ' ',
          changeQuote: 'q',
          rationale: 'r',
        },
        {
          type: 'create',
          articleId: '',
          title: 'New',
          category: 'Automations',
          replacementArticleId: '',
          changeQuote: 'q',
          rationale: 'r',
        },
      ],
    });
    expect(plan.actions).toMatchObject([
      { articleId: 'kb-001', title: null, category: null, replacementArticleId: null },
      { articleId: null, title: 'New', category: 'Automations', replacementArticleId: null },
    ]);
  });

  it('grade and answer: "" is null', () => {
    const grade = toGrade({
      questionType: 'support',
      grades: [
        { source: 1, relevant: true, answers: 'limits' },
        { source: 2, relevant: false, answers: '' },
      ],
    });
    expect(grade.grades.map((g) => g.answers)).toEqual(['limits', null]);
    const draft = { status: 'answered' as const, answer: 'A [1].', citations: [] };
    expect(toAnswerDraft({ ...draft, missingPart: '' }).missingPart).toBeNull();
    expect(toAnswerDraft({ ...draft, missingPart: 'x' }).missingPart).toBe('x');
  });
});
