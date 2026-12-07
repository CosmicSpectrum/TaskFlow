import type { Db } from '@kb/db';
import type { Config } from '@kb/shared';

import type { ModelProvider } from './llm/provider.ts';
import type { JobQueue } from './queue/types.ts';

/** One pino-style log method: `log('msg')` or `log({ changeId }, 'msg')`. */
export interface LogFn {
  (msg: string): void;
  (obj: Record<string, unknown>, msg?: string): void;
}

/**
 * The minimal logger core needs. A pino logger satisfies it (D16: structured pino logs, correlated by
 * request id / `changeId` through `child`).
 */
export interface Logger {
  debug: LogFn;
  info: LogFn;
  warn: LogFn;
  error: LogFn;
  child(bindings: Record<string, unknown>): Logger;
}

/** Source of "now". Injected because drafting is date-aware and specs fix today to 2026-12-07. */
export interface Clock {
  now(): Date;
}

/** Wall-clock time. */
export const systemClock: Clock = { now: () => new Date() };

/** A logger that drops everything (tests, scripts). */
export const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => noopLogger,
};

/**
 * Everything a core service or graph needs, passed explicitly as the first argument (no globals).
 * Built once per process by `api`, `worker` and `eval`:
 *
 * ```ts
 * const config = parseConfig(process.env);
 * const deps: CoreDeps = {
 *   db: createDb(config.DATABASE_URL, { applicationName: 'api' }),
 *   models: createModelProvider(config),
 *   queue,                       // pg-boss implementation from core/queue (B3)
 *   config,
 *   logger: pino(),              // or app.log in Fastify
 *   clock: systemClock,
 * };
 * ```
 *
 * Tests build it with `createTestDeps` from `@kb/core/testing` (fake models, in-memory queue, fixed
 * clock).
 */
export interface CoreDeps {
  db: Db;
  /** Chat models per task and embeddings; reports `configured: false` without an API key. */
  models: ModelProvider;
  queue: JobQueue;
  config: Config;
  logger: Logger;
  clock: Clock;
}
