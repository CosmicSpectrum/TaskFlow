/** Routes the API implements itself (no core service behind them), on real Postgres without a key. */
import { InMemoryJobQueue, testConfig } from '@kb/core/testing';
import { productChanges, seedArticles } from '@kb/db';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { buildApp } from '../src/app.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await startTestDatabase();
  await seedArticles(database.db);
  await database.db.insert(productChanges).values({
    source: 'manual',
    externalId: 'integration-1',
    description: 'Guests are now free.',
    plansAffected: [],
    publishedAt: new Date('2026-12-07T12:00:00Z'),
    status: 'processing',
  });
});

afterAll(async () => {
  await database.stop();
});

it('boots without an LLM key and reports health and status', async () => {
  const config = testConfig({ llmConfigured: false, env: { LOG_LEVEL: 'fatal' } });
  const app = buildApp({ config, db: database.db, queue: new InMemoryJobQueue() });

  const health = await app.inject('/health');
  const status = await app.inject('/api/status');
  await app.close();

  expect(health.json()).toEqual({ status: 'ok' });
  expect(status.json()).toMatchObject({ llmConfigured: false, changesProcessing: 1 });
});
