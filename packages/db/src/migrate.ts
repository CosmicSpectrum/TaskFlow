import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { createDb } from './client.ts';
import { MIGRATIONS_DIR } from './paths.ts';

/** Arbitrary constant key for the advisory lock that serializes concurrent migration runs. */
const MIGRATION_LOCK_KEY = 726_351_001;

/**
 * Applies the committed migrations in `migrations/` (journal in the `drizzle` schema).
 * Safe to call repeatedly and concurrently: runs hold a Postgres advisory lock. The lock belongs to a
 * session, so lock, migrate and unlock all run on one dedicated connection.
 */
export async function runMigrations(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url, application_name: 'kb-migrate' });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_DIR });
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

/** Creates the database named in `url` if it does not exist (connects to the `postgres` database). */
export async function ensureDatabase(url: string): Promise<void> {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!name) throw new Error('Database URL has no database name');

  const maintenance = new URL(url);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) {
      await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
    }
  } finally {
    await client.end();
  }
}

/**
 * Gives `url` a fresh, migrated, empty database (used by the eval, D12): creates the database if
 * missing, drops the `public`, `drizzle` (migration journal) and `pgboss` (queue) schemas, recreates
 * `public` and runs the migrations. Does not seed.
 */
export async function resetDatabase(url: string): Promise<void> {
  await ensureDatabase(url);
  const db = createDb(url, { max: 1, applicationName: 'kb-reset' });
  try {
    await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`DROP SCHEMA IF EXISTS pgboss CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
  } finally {
    await db.$client.end();
  }
  await runMigrations(url);
}
