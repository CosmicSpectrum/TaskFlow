import type { DbExecutor } from '@kb/db';
import { type SQL, sql } from '@kb/db/orm';

/**
 * Structural copy of pg-boss's `IDatabase` (pg-boss ≥ 10): what `send(name, data, { db })` uses to run
 * its INSERT. Declared here so core does not depend on pg-boss.
 */
export interface PgBossDatabase {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * Turns a `$1`-style parameterized statement into a Drizzle `SQL` object: the statement text (written
 * by pg-boss, never user input) becomes raw SQL chunks and every value stays a bound parameter.
 */
export function sqlFromParameterized(text: string, values: readonly unknown[] = []): SQL {
  const chunks: SQL[] = [];
  let last = 0;
  for (const match of text.matchAll(/\$(\d+)/g)) {
    const index = Number(match[1]) - 1;
    if (index < 0 || index >= values.length) {
      throw new Error(
        `Statement references $${match[1]} but only ${values.length} values were given`,
      );
    }
    chunks.push(sql.raw(text.slice(last, match.index)));
    // sql.param keeps arrays/objects as ONE parameter (a plain `${array}` would expand to a list).
    chunks.push(sql`${sql.param(values[index])}`);
    last = match.index + match[0].length;
  }
  chunks.push(sql.raw(text.slice(last)));
  return sql.join(chunks);
}

/**
 * Adapter so pg-boss inserts a job through a Drizzle executor (an open transaction): the job then
 * commits or rolls back with the change row (D5, D8).
 *
 * ```ts
 * await db.transaction(async (tx) => {
 *   const [change] = await tx.insert(productChanges).values(…).onConflictDoNothing().returning();
 *   if (change) await boss.send('process-change', { changeId: change.id }, { db: toPgBossDb(tx), singletonKey });
 * });
 * ```
 */
export function toPgBossDb(executor: DbExecutor): PgBossDatabase {
  return {
    async executeSql(text, values = []) {
      const result = await executor.execute(sqlFromParameterized(text, values));
      return { rows: result.rows };
    },
  };
}
