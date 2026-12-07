/**
 * Gemini response-schema checks for the zod schemas passed to `withStructuredOutput`. The fake models
 * never validate a schema, so only these checks catch one Gemini would reject with a 400.
 */
import type { BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import type { z } from 'zod';

import {
  AnswerDraftSchema,
  GradeSchema,
  SearchQuerySchema,
  StandaloneQuestionSchema,
  VerdictSchema,
} from '../answer/schemas.ts';
import { DraftCreateSchema } from '../changes/prompts/draft-create.ts';
import { DraftUpdateSchema } from '../changes/prompts/draft-update.ts';
import { NormalizedChangeSchema } from '../changes/prompts/normalize.ts';
import { PlanSchema } from '../changes/prompts/plan.ts';
import { ScreenSchema } from '../changes/prompts/screen.ts';
import { ComplianceSchema } from '../lessons/prompts/compliance.ts';
import { LessonSchema } from '../lessons/prompts/lesson.ts';

/**
 * Every schema `@kb/core` passes to `withStructuredOutput`, by its exported name. Add a new one here:
 * the regression test checks each against Gemini and fails on a `withStructuredOutput` call whose
 * schema is not listed. (The eval judge's schema is checked in `eval`.)
 */
export const MODEL_OUTPUT_SCHEMAS = {
  // Change graph
  NormalizedChangeSchema,
  ScreenSchema,
  PlanSchema,
  DraftUpdateSchema,
  DraftCreateSchema,
  // Learning loop
  LessonSchema,
  ComplianceSchema,
  // Answer graph
  StandaloneQuestionSchema,
  GradeSchema,
  SearchQuerySchema,
  AnswerDraftSchema,
  VerdictSchema,
} as const satisfies Record<string, z.ZodType>;

class RequestCaptured extends Error {
  readonly request: ReturnType<ChatGoogleGenerativeAI['invocationParams']>;
  constructor(request: ReturnType<ChatGoogleGenerativeAI['invocationParams']>) {
    super('request captured, not sent');
    this.request = request;
  }
}

/** Gemini chat model that builds the request and throws it instead of sending it. */
class RequestCapturingChat extends ChatGoogleGenerativeAI {
  override _generate(
    _messages: BaseMessage[],
    options: this['ParsedCallOptions'],
  ): Promise<ChatResult> {
    return Promise.reject(new RequestCaptured(this.invocationParams(options)));
  }
}

/**
 * The `responseSchema` LangChain sends to Gemini for a zod schema: runs `withStructuredOutput` on a
 * real `ChatGoogleGenerativeAI` (dummy key, default method) and captures the request instead of
 * sending it. No network.
 */
export async function geminiResponseSchema(schema: z.ZodType): Promise<unknown> {
  const model = new RequestCapturingChat({ model: 'gemini-schema-check', apiKey: 'not-a-key' });
  try {
    await model.withStructuredOutput(schema, { name: 'schema_check' }).invoke('schema check');
  } catch (error) {
    if (error instanceof RequestCaptured) return error.request.generationConfig?.responseSchema;
    throw error;
  }
  throw new Error('the request was not captured');
}

/**
 * Fields of Gemini's `Schema` object (generationConfig.responseSchema, an OpenAPI 3.0 subset), minus
 * `anyOf`: it is how LangChain emits nullable enums and unions, which we keep out of model-facing
 * schemas. Anything else (`const`, `oneOf`, `allOf`, `$ref`, `$defs`, `additionalProperties`,
 * `prefixItems`, `exclusiveMinimum`, …) is not a Schema field and Gemini rejects it.
 */
const GEMINI_SCHEMA_FIELDS = new Set([
  'type',
  'format',
  'title',
  'description',
  'nullable',
  'enum',
  'maxItems',
  'minItems',
  'properties',
  'required',
  'minProperties',
  'maxProperties',
  'minLength',
  'maxLength',
  'pattern',
  'example',
  'propertyOrdering',
  'default',
  'items',
  'minimum',
  'maximum',
]);
const GEMINI_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
/** Formats Gemini documents for responseSchema (others may be rejected). */
const GEMINI_FORMATS = new Set(['enum', 'date-time', 'float', 'double', 'int32', 'int64']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * What Gemini's `responseSchema` would reject in `schema` (a converted JSON schema), one message per
 * problem with its path; empty when compatible. Checks recursively: unknown fields (incl. `anyOf`,
 * `oneOf`, `allOf`, `$ref`, `const`, `additionalProperties`), a `type` that is a list or unknown,
 * enums with non-string or empty values, undocumented formats, and `required` names without a property.
 */
export function geminiSchemaProblems(schema: unknown, path = '$'): string[] {
  if (!isRecord(schema)) return [`${path}: not a schema object`];
  const problems: string[] = [];
  for (const key of Object.keys(schema)) {
    if (!GEMINI_SCHEMA_FIELDS.has(key)) problems.push(`${path}.${key}: not a Gemini Schema field`);
  }
  const { type, properties, items, required, format } = schema;
  if (Array.isArray(type)) {
    problems.push(`${path}.type: a list (${JSON.stringify(type)}); Gemini takes one type`);
  } else if (typeof type !== 'string' || !GEMINI_TYPES.has(type.toLowerCase())) {
    problems.push(`${path}.type: ${JSON.stringify(type)} is not a Gemini type`);
  }
  if ('enum' in schema) {
    const values = schema.enum;
    if (!Array.isArray(values) || values.some((v) => typeof v !== 'string' || v === '')) {
      problems.push(`${path}.enum: Gemini takes non-empty strings only`);
    }
  }
  if (format !== undefined && (typeof format !== 'string' || !GEMINI_FORMATS.has(format))) {
    problems.push(`${path}.format: ${JSON.stringify(format)} is not a documented Gemini format`);
  }
  if (properties !== undefined) {
    if (!isRecord(properties)) problems.push(`${path}.properties: not an object`);
    else {
      for (const [name, child] of Object.entries(properties)) {
        problems.push(...geminiSchemaProblems(child, `${path}.properties.${name}`));
      }
      if (Array.isArray(required)) {
        for (const name of required) {
          if (typeof name !== 'string' || !(name in properties)) {
            problems.push(`${path}.required: ${JSON.stringify(name)} is not a property`);
          }
        }
      }
    }
  }
  if (items !== undefined) problems.push(...geminiSchemaProblems(items, `${path}.items`));
  return problems;
}

/** Problems Gemini would have with a zod schema, after LangChain's conversion. */
export async function geminiProblemsOf(schema: z.ZodType): Promise<string[]> {
  return geminiSchemaProblems(await geminiResponseSchema(schema));
}

/**
 * Names of the schemas passed as `.withStructuredOutput(Name` in a TypeScript file's text, comment
 * lines excluded: for the check that every one is listed.
 */
export function structuredOutputSchemaNames(source: string): string[] {
  return source
    .split('\n')
    .filter((line) => !/^\s*(\*|\/\/)/.test(line))
    .flatMap((line) =>
      [...line.matchAll(/\.withStructuredOutput\(\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1] ?? ''),
    );
}
