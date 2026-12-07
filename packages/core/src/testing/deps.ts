import type { Db } from '@kb/db';
import { type Config, parseConfig } from '@kb/shared';

import { type Clock, type CoreDeps, type Logger, noopLogger } from '../deps.ts';
import { type FakeModelProvider, createFakeModelProvider } from './fake-provider.ts';
import { InMemoryJobQueue } from './in-memory-queue.ts';

/** "Today" in every spec (specs/README.md): 2026-12-07, noon UTC. */
export const SPEC_TODAY = new Date('2026-12-07T12:00:00.000Z');

/** A clock that stands still until moved. */
export interface FixedClock extends Clock {
  set(date: Date): void;
  advance(ms: number): void;
}

export function fixedClock(start: Date = SPEC_TODAY): FixedClock {
  let current = new Date(start);
  return {
    now: () => new Date(current),
    set: (date) => {
      current = new Date(date);
    },
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

/** Placeholder key for tests that need "a key is configured". Never sent anywhere: models are fakes. */
export const TEST_API_KEY = 'test-key-not-real';

/**
 * Config for tests: defaults from `.env.example` (not `process.env`), with a fake key unless
 * `llmConfigured` is false, plus string overrides.
 */
export function testConfig(
  options: { llmConfigured?: boolean; env?: Record<string, string | undefined> } = {},
): Config {
  return parseConfig({
    GOOGLE_API_KEY: options.llmConfigured === false ? undefined : TEST_API_KEY,
    ...options.env,
  });
}

export interface TestDeps extends CoreDeps {
  models: FakeModelProvider;
  queue: InMemoryJobQueue;
  clock: FixedClock;
}

export interface CreateTestDepsOptions {
  db: Db;
  /** Default true. False: no key in config and the fake provider reports `configured: false`. */
  llmConfigured?: boolean;
  models?: FakeModelProvider;
  queue?: InMemoryJobQueue;
  clock?: FixedClock;
  config?: Config;
  logger?: Logger;
}

/**
 * `CoreDeps` for tests: fake models, in-memory queue, fixed clock at `SPEC_TODAY`, silent logger.
 * Pair with `startTestDatabase()` from `@kb/db/testing`.
 */
export function createTestDeps(options: CreateTestDepsOptions): TestDeps {
  const llmConfigured = options.llmConfigured ?? true;
  return {
    db: options.db,
    models: options.models ?? createFakeModelProvider({ configured: llmConfigured }),
    queue: options.queue ?? new InMemoryJobQueue(),
    config: options.config ?? testConfig({ llmConfigured }),
    logger: options.logger ?? noopLogger,
    clock: options.clock ?? fixedClock(),
  };
}
