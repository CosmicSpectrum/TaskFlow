import { z } from 'zod';

/** GET /api/status — what the UI needs to show degraded modes (D14: boot without a key). */
export const SystemStatusSchema = z.object({
  /** False when no LLM key is set: AI features report "LLM not configured". */
  llmConfigured: z.boolean(),
  /** Current chunks still waiting for an embedding (keyword-searchable meanwhile, C1). */
  embeddingsPending: z.number().int().min(0),
  /** Product changes with status `processing` (header "agent working" indicator, C12). */
  changesProcessing: z.number().int().min(0),
  /** Application version. */
  version: z.string(),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;

/** GET /health — liveness for Docker healthchecks. */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
