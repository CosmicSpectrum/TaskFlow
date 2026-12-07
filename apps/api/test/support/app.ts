import { InMemoryJobQueue, testConfig } from '@kb/core/testing';
import type { Db } from '@kb/db';

import { buildApp } from '../../src/app.ts';

/** Enough of a database for `/health` and `/api/status`; core is mocked everywhere else. */
export function stubDb(overrides: { ping?: () => Promise<unknown> } = {}): Db {
  return {
    $client: { query: overrides.ping ?? (() => Promise.resolve()) },
    $count: () => Promise.resolve(2),
  } as unknown as Db;
}

/** The app under test: real HTTP layer, doubles below it, silent logs. */
export function testApp(env: Record<string, string> = {}, db: Db = stubDb()) {
  return buildApp({
    config: testConfig({ env: { LOG_LEVEL: 'fatal', ...env } }),
    db,
    queue: new InMemoryJobQueue(),
  });
}
