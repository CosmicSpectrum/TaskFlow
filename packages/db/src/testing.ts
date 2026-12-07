/**
 * Test helpers (`@kb/db/testing`). Test-only: depends on Testcontainers (a devDependency) and Docker.
 */
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';

import { createDb, type Db } from './client.ts';
import { runMigrations } from './migrate.ts';

export { resetDatabase } from './migrate.ts';

/** Postgres 17 + pgvector: the exact image (tag + digest) of docker-compose.yml. Keep them in sync. */
export const TEST_POSTGRES_IMAGE =
  'pgvector/pgvector:0.8.7-pg17@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd';

export interface TestDatabase {
  /** Connection URL of the throwaway database. */
  url: string;
  /** Drizzle instance over a pool to `url`. */
  db: Db;
  /** Closes the pool and removes the container. */
  stop: () => Promise<void>;
}

/**
 * Starts a throwaway Postgres container and applies the migrations. Not seeded: call
 * `seedArticles(db)` when a test needs the 30 articles. Startup takes a few seconds, so start one per
 * test file (`beforeAll`) and use a hook timeout of ~60 s.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(TEST_POSTGRES_IMAGE)
    .withDatabase('knowledge_brain_test')
    .withUsername('kb')
    .withPassword('kb')
    .start();
  const url = container.getConnectionUri();
  try {
    await runMigrations(url);
  } catch (error) {
    await container.stop();
    throw error;
  }
  const db = createDb(url, { applicationName: 'kb-test' });
  return {
    url,
    db,
    stop: async () => {
      await closePool(db.$client);
      await container.stop();
    },
  };
}

/**
 * `pool.end()` resolves before its clients have finished closing their connections; stopping the
 * container in that window makes Postgres kill them, surfacing as an uncaught `57P01` error in Vitest.
 * Waits until every client has been removed.
 */
async function closePool(pool: pg.Pool): Promise<void> {
  let left = pool.totalCount;
  const removed = new Promise<void>((resolve) => {
    if (left === 0) resolve();
    pool.on('remove', () => {
      left -= 1;
      if (left <= 0) resolve();
    });
  });
  await pool.end();
  await removed;
}
