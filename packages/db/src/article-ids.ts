import { sql } from 'drizzle-orm';

import type { DbExecutor } from './client.ts';

/** `kb-` + the number zero-padded to 3 digits: 31 → `kb-031`, 1000 → `kb-1000`. */
export function formatArticleId(n: number): string {
  return `kb-${String(n).padStart(3, '0')}`;
}

/**
 * Allocates the id for a new article (accepting a `create` proposal) from `article_id_seq`, so
 * concurrent accepts never get the same id. Sequences ignore rollbacks: a failed accept leaves a gap
 * in the numbers, never a duplicate.
 */
export async function nextArticleId(db: DbExecutor): Promise<string> {
  const { rows } = await db.execute<{ n: string }>(sql`SELECT nextval('article_id_seq') AS n`);
  return formatArticleId(Number(rows[0]?.n));
}
