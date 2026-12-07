import { readFileSync } from 'node:fs';

import { indexing } from '@kb/core';
import { type Db, productChanges } from '@kb/db';
import { eq } from '@kb/db/orm';
import {
  type Config,
  type HealthResponse,
  type SystemStatus,
  errorEnvelope,
  isLlmConfigured,
} from '@kb/shared';
import Fastify, { type FastifyInstance } from 'fastify';

/** Application version: the api package version (`package.json` sits one level above src/ and dist/). */
export const APP_VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

export interface AppDeps {
  config: Config;
  db: Db;
}

/**
 * Builds the Fastify app (no `listen`), so tests can drive it with `inject()`.
 *
 * Runtime skeleton (step 0f): only `/health` and `/api/status`. Routes, OpenAPI, helmet, CORS, rate
 * limits and error mapping are added in Wave 1 (B5).
 *
 * Client IP (per-IP rate limits key on `request.ip`): trust exactly TRUST_PROXY_HOPS proxies, counted
 * from the socket (default 1: nginx), never `true`. `request.ip` is then the address the outermost
 * trusted proxy saw, and a client cannot pick its own IP with an X-Forwarded-For header. Written as a
 * function because Fastify ignores a numeric `trustProxy`. Only sound while the api is reachable
 * through those proxies alone (compose publishes only nginx).
 */
export function buildApp({ config, db }: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
    trustProxy: (_address, hop) => hop < config.TRUST_PROXY_HOPS,
  });

  // Liveness + DB ping for Docker healthchecks. Logged at warn only, so the 10s probe stays quiet.
  app.get('/health', { logLevel: 'warn' }, async (request, reply) => {
    try {
      await db.$client.query('SELECT 1');
      return { status: 'ok' } satisfies HealthResponse;
    } catch (error) {
      request.log.error({ err: error }, 'health check: database unreachable');
      return reply.code(503).send(errorEnvelope('INTERNAL', 'Database unreachable'));
    }
  });

  // What the UI needs to show degraded modes (D14: boots without an LLM key).
  app.get('/api/status', async () => {
    return {
      llmConfigured: isLlmConfigured(config),
      embeddingsPending: await indexing.countPendingEmbeddings(db),
      changesProcessing: await db.$count(productChanges, eq(productChanges.status, 'processing')),
      version: APP_VERSION,
    } satisfies SystemStatus;
  });

  return app;
}
