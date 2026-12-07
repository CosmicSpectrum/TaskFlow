import { z } from 'zod';

import { UuidSchema } from './common.ts';
import { ProposalStatusSchema } from './enums.ts';

/** Every error the API returns, with its HTTP status. */
export const ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  /** The write was based on an older version than the article's current one (D6). */
  OUTDATED: 409,
  /** The proposal was already accepted, rejected or superseded (C8). */
  NOT_PENDING: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  /** No LLM key configured: AI features are unavailable (D14). */
  LLM_NOT_CONFIGURED: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;
export const ERROR_CODES = Object.keys(ERROR_HTTP_STATUS) as [ErrorCode, ...ErrorCode[]];
export const ErrorCodeSchema = z.enum(ERROR_CODES);

/** `details` of a VALIDATION_ERROR. */
export const ValidationErrorDetailsSchema = z.object({
  issues: z.array(
    z.object({
      /** Dotted path, prefixed with the request part, e.g. `body.tags.0`, `query.page`. */
      path: z.string(),
      message: z.string(),
    }),
  ),
});
export type ValidationErrorDetails = z.infer<typeof ValidationErrorDetailsSchema>;

/** `details` of an OUTDATED error: what the write was based on vs what is current now. */
export const OutdatedErrorDetailsSchema = z.object({
  baseVersionId: UuidSchema,
  currentVersionId: UuidSchema,
  currentVersionNo: z.number().int().min(1),
});
export type OutdatedErrorDetails = z.infer<typeof OutdatedErrorDetailsSchema>;

/** `details` of a NOT_PENDING error. */
export const NotPendingErrorDetailsSchema = z.object({
  status: ProposalStatusSchema,
});
export type NotPendingErrorDetails = z.infer<typeof NotPendingErrorDetailsSchema>;

/** `details` of a RATE_LIMITED error (the `Retry-After` header carries the same value). */
export const RateLimitedErrorDetailsSchema = z.object({
  retryAfterSeconds: z.number().int().min(0),
});
export type RateLimitedErrorDetails = z.infer<typeof RateLimitedErrorDetailsSchema>;

/** Error response body for every non-2xx response. */
export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    /** Human-readable, safe to show in the UI. */
    message: z.string(),
    /** Code-specific details (see the `*ErrorDetailsSchema` exports). */
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

/** Builds an error envelope. */
export function errorEnvelope(code: ErrorCode, message: string, details?: unknown): ErrorEnvelope {
  return details === undefined
    ? { error: { code, message } }
    : { error: { code, message, details } };
}
