/** Product changes: read models for the Changes page. Intake is `core/intake`. */
import { type ProductChangeRow, productChanges } from '@kb/db';
import { type SQL, desc, eq } from '@kb/db/orm';
import type {
  ChangeListResponse,
  ListChangesQuery,
  ProductChange,
  ProposalCounts,
  ProposalStatus,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError } from '../errors.ts';

type ChangeWithRelations = ProductChangeRow & {
  supersedes: ProductChangeRow | null;
  proposals: { status: ProposalStatus }[];
};

function findChanges(db: CoreDeps['db'], where: SQL | undefined) {
  return db.query.productChanges.findMany({
    where,
    orderBy: [desc(productChanges.publishedAt), desc(productChanges.createdAt)],
    with: { supersedes: true, proposals: { columns: { status: true } } },
  });
}

function countByStatus(items: { status: ProposalStatus }[]): ProposalCounts {
  const counts: ProposalCounts = { pending: 0, accepted: 0, rejected: 0, superseded: 0 };
  for (const { status } of items) counts[status] += 1;
  return counts;
}

function toChange(row: ChangeWithRelations): ProductChange {
  const { supersedes } = row;
  return {
    id: row.id,
    source: row.source,
    externalId: row.externalId,
    title: row.title,
    changeType: row.changeType,
    plansAffected: row.plansAffected,
    description: row.description,
    publishedAt: row.publishedAt.toISOString(),
    author: row.author,
    status: row.status,
    error: row.error,
    supersedes: supersedes
      ? { id: supersedes.id, externalId: supersedes.externalId, title: supersedes.title }
      : null,
    proposalCounts: countByStatus(row.proposals),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** GET /api/changes: newest `publishedAt` first, optionally filtered by status. */
export async function listChanges(
  deps: CoreDeps,
  query: ListChangesQuery,
): Promise<ChangeListResponse> {
  const rows = await findChanges(
    deps.db,
    query.status ? eq(productChanges.status, query.status) : undefined,
  );
  return { items: rows.map(toChange) };
}

/** GET /api/changes/:id. */
export async function getChange(deps: CoreDeps, changeId: string): Promise<ProductChange> {
  const [row] = await findChanges(deps.db, eq(productChanges.id, changeId));
  if (!row) throw new NotFoundError('change', changeId);
  return toChange(row);
}
