/** The one place that turns anything thrown while serving a request into an `ErrorEnvelope`. */
import { isCoreError } from '@kb/core';
import {
  ERROR_HTTP_STATUS,
  type ErrorCode,
  type RateLimitedErrorDetails,
  type ValidationErrorDetails,
  errorEnvelope,
} from '@kb/shared';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

/** Thrown by the rate limiter (it also sets the `Retry-After` header). */
export class RateLimitedError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`Too many requests, retry in ${retryAfterSeconds} seconds`);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** `/health` only: 503 so Docker marks the container unhealthy. */
export class DatabaseUnreachableError extends Error {
  constructor(cause: unknown) {
    super('Database unreachable', { cause });
  }
}

export function handleError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const send = (status: number, code: ErrorCode, message: string, details?: unknown) =>
    reply.code(status).send(errorEnvelope(code, message, details));

  if (hasZodFastifySchemaValidationErrors(error)) {
    const part = error.validationContext === 'querystring' ? 'query' : error.validationContext;
    const details: ValidationErrorDetails = {
      issues: error.validation.map((issue) => ({
        path: [part, ...issue.instancePath.split('/').filter(Boolean)].join('.'),
        message: issue.message ?? 'Invalid value',
      })),
    };
    return send(400, 'VALIDATION_ERROR', 'Request validation failed', details);
  }

  if (isCoreError(error)) {
    return send(ERROR_HTTP_STATUS[error.code], error.code, error.message, error.details);
  }

  if (error instanceof RateLimitedError) {
    const details: RateLimitedErrorDetails = { retryAfterSeconds: error.retryAfterSeconds };
    return send(429, 'RATE_LIMITED', error.message, details);
  }

  if (error instanceof DatabaseUnreachableError) {
    request.log.error({ err: error }, 'health check: database unreachable');
    return send(503, 'INTERNAL', error.message);
  }

  // Fastify's own request errors (malformed JSON, body too large, unsupported content type): keep
  // their status. So `VALIDATION_ERROR` can carry 413 or 415 here, a deliberate exception to
  // `ERROR_HTTP_STATUS` (see the README). Only Fastify's, so another library's message can never
  // reach the client.
  const { statusCode = 500 } = error;
  if (error.code?.startsWith('FST_') && statusCode < 500) {
    return send(statusCode, 'VALIDATION_ERROR', error.message);
  }

  request.log.error({ err: error }, 'request failed');
  return send(500, 'INTERNAL', 'Internal server error');
}
