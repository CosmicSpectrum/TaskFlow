import { z } from 'zod';

import { TimestampSchema } from './common.ts';

/**
 * One step of a graph run (answer graph or change graph), persisted as JSON on questions and
 * proposals (D16). Optional fields are omitted for steps that make no model call.
 */
export const TraceStepSchema = z.object({
  /** Graph node name, e.g. `retrieve`, `grade`, `screen:kb-024`, `draft:kb-024`. */
  name: z.string().min(1),
  startedAt: TimestampSchema,
  latencyMs: z.number().int().min(0),
  model: z.string().optional(),
  inputTokens: z.number().int().min(0).optional(),
  /** The visible reply. */
  outputTokens: z.number().int().min(0).optional(),
  /**
   * The model's thinking tokens (Gemini's `thoughtsTokenCount`): billed as output, not included in
   * `outputTokens`. Billed output = `outputTokens + thinkingTokens`. Absent on traces recorded
   * before it existed.
   */
  thinkingTokens: z.number().int().min(0).optional(),
  /** Step output (structured model output or retrieved ids). Shape depends on the step. */
  output: z.unknown(),
});
export type TraceStep = z.infer<typeof TraceStepSchema>;

export const TraceSchema = z.array(TraceStepSchema);
export type Trace = z.infer<typeof TraceSchema>;
