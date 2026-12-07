import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import * as schema from './schema.ts';

export type Schema = typeof schema;

/** Drizzle database over a node-postgres pool (the same driver pg-boss uses). */
export type Db = NodePgDatabase<Schema> & { $client: pg.Pool };

/** A transaction handle, as passed to `db.transaction(async (tx) => …)`. */
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that can run queries: the database or an open transaction. */
export type DbExecutor = Db | DbTransaction;

export interface CreateDbOptions {
  /** Max pool connections (pg default: 10). */
  max?: number;
  /** Shown in `pg_stat_activity`, e.g. `api`, `worker`. */
  applicationName?: string;
}

/**
 * Creates a pool and a Drizzle instance for `url`. Close it with `await db.$client.end()`.
 * timestamptz columns are returned as JS `Date`s.
 */
export function createDb(url: string, options: CreateDbOptions = {}): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max,
    application_name: options.applicationName,
  });
  return drizzle({ client: pool, schema });
}
