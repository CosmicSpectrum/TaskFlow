import {
  type Clock,
  type JobQueue,
  type ModelProvider,
  createModelProvider,
  systemClock,
} from '@kb/core';
import type { Db } from '@kb/db';
import { type Config, errorEnvelope } from '@kb/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import { registerDocs } from './docs.ts';
import { handleError } from './errors.ts';
import { unavailableQueue } from './queue.ts';
import { registerRoutes } from './routes.ts';
import { registerSecurity } from './security.ts';

export interface AppDeps {
  config: Config;
  db: Db;
  /** The entrypoint owns its lifecycle (`start` / `stop`). */
  queue?: JobQueue;
  models?: ModelProvider;
  clock?: Clock;
}

/**
 * Largest accepted request body. The biggest legitimate one is an article edit: 50,000 characters
 * of Markdown, up to ~300 kB when every character is JSON-escaped.
 */
export const MAX_BODY_BYTES = 512 * 1024;

/**
 * Builds the Fastify app (no `listen`), so tests can drive it with `inject()`. Needs no LLM key:
 * AI routes then answer 503 `LLM_NOT_CONFIGURED` (D14).
 *
 * Client IP (per-IP rate limits key on `request.ip`): trust exactly TRUST_PROXY_HOPS proxies, counted
 * from the socket (default 1: nginx), never `true`. `request.ip` is then the address the outermost
 * trusted proxy saw, and a client cannot pick its own IP with an X-Forwarded-For header. Written as a
 * function because Fastify ignores a numeric `trustProxy`. Only sound while the api is reachable
 * through those proxies alone (compose publishes only nginx).
 */
export function buildApp({
  config,
  db,
  queue = unavailableQueue,
  models = createModelProvider(config),
  clock = systemClock,
}: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Request logs carry no headers or bodies; this covers anyone logging them by hand (D14).
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    trustProxy: (_address, hop) => hop < config.TRUST_PROXY_HOPS,
    bodyLimit: MAX_BODY_BYTES,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(handleError);

  registerSecurity(app, config);
  registerDocs(app);

  // Registered as a plugin so it loads after the plugins above and their per-route hooks apply.
  void app.register((api, _options, done) => {
    registerRoutes(api, { config, db, models, queue, clock });
    // Rate limited too, so unknown URLs can't be probed without bound.
    api.setNotFoundHandler({ preHandler: api.rateLimit() }, (_request, reply) =>
      reply.code(404).send(errorEnvelope('NOT_FOUND', 'Route not found')),
    );
    done();
  });

  return app;
}
