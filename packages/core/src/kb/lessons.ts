/** Reviewer lessons: read model. Extraction and retrieval are `core/lessons`. */
import { lessonSources, reviewLessons } from '@kb/db';
import { asc, inArray } from '@kb/db/orm';
import type { Lesson } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';

/** Lessons by id (with their sources), in the order of `ids`; unknown ids are skipped. */
export async function getLessons(deps: CoreDeps, ids: readonly string[]): Promise<Lesson[]> {
  if (ids.length === 0) return [];
  const rows = await deps.db.query.reviewLessons.findMany({
    where: inArray(reviewLessons.id, [...ids]),
    with: {
      sources: {
        columns: { proposalId: true, kind: true },
        orderBy: [asc(lessonSources.createdAt)],
      },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    return {
      id: row.id,
      rule: row.rule,
      scope: row.scope,
      status: row.status,
      reinforcedCount: row.reinforcedCount,
      sources: row.sources,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}
