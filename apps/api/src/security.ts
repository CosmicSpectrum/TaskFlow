/** HTTP hardening (D14): security headers, CORS and per-IP rate limits. */
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Config } from '@kb/shared';
import type { FastifyInstance } from 'fastify';

import { RateLimitedError } from './errors.ts';

/** Must be registered before the routes, so its hooks apply to them. */
export function registerSecurity(app: FastifyInstance, config: Config): void {
  void app.register(helmet, {
    // The compose stack is plain HTTP on localhost; upgrading would break /api/docs in some browsers.
    contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': null } },
  });

  void app.register(cors, {
    // An array makes the plugin compare the request's Origin instead of echoing this value always.
    origin: [new URL(config.WEB_ORIGIN).origin],
    // The plugin's default leaves out PUT (manual article edits).
    methods: ['GET', 'HEAD', 'POST', 'PUT'],
    exposedHeaders: ['Retry-After'],
  });

  // In memory, so per api instance (a shared store is a scale item, D14).
  void app.register(rateLimit, {
    max: config.RATE_LIMIT_DEFAULT_PER_MIN,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, context) =>
      new RateLimitedError(Math.ceil(context.ttl / 1000)),
  });
}
