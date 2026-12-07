/**
 * Rules for the zod schemas passed to `withStructuredOutput` (every one is listed in
 * `MODEL_OUTPUT_SCHEMAS`, `@kb/core/testing`, and checked against Gemini by a unit test).
 *
 * LangChain sends the schema as Gemini's `responseSchema`, an OpenAPI subset. Its `type` is a single
 * value, so `z.string().nullable()` (JSON Schema `type: ["string", "null"]`) is rejected with a 400
 * before the model runs; nullable enums become `anyOf: [..., { type: "null" }]`, which we avoid too.
 * Model-facing schemas therefore never use `.nullable()`: "none" is an explicit value ("" for
 * strings, a named sentinel for enums, as Gemini rejects "" in an enum) and is mapped back to `null`
 * right after the call, so the domain types keep their nulls.
 */

/** A model-facing "none" string ("" or blank) as `null`; any other value unchanged. */
export function blankToNull(value: string): string | null {
  return value.trim() === '' ? null : value;
}
