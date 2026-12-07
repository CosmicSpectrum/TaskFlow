/** Proposals: the review-queue read models. */
import {
  type ArticleRow,
  type ArticleVersionRow,
  type ProductChangeRow,
  type ProposalRow,
  type ReviewLessonRow,
  proposals,
} from '@kb/db';
import { and, desc, eq } from '@kb/db/orm';
import type { ListProposalsQuery, Proposal, ProposalListResponse, VersionRef } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError } from '../errors.ts';

type ProposalWithRelations = Omit<ProposalRow, 'trace'> & {
  change: ProductChangeRow;
  article: (ArticleRow & { currentVersion: ArticleVersionRow | null }) | null;
  baseVersion: ArticleVersionRow | null;
  appliedLessons: { lesson: ReviewLessonRow }[];
};

const PROPOSAL_RELATIONS = {
  change: true,
  article: { with: { currentVersion: true } },
  baseVersion: true,
  appliedLessons: { with: { lesson: true } },
} as const;

function toVersionRef(version: ArticleVersionRow | null): VersionRef | null {
  return version ? { id: version.id, versionNo: version.versionNo } : null;
}

function toProposal(row: ProposalWithRelations): Proposal {
  const { change, article, baseVersion: base } = row;
  const current = article?.currentVersion ?? null;
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    change: { id: change.id, externalId: change.externalId, title: change.title },
    article: article && current ? { id: article.id, title: current.title } : null,
    baseVersion: toVersionRef(base),
    currentVersion: toVersionRef(current),
    // Never stored (C4): the article moved on while the proposal was waiting.
    isOutdated: row.status === 'pending' && base !== null && base.id !== current?.id,
    proposed: row.proposed,
    base: base
      ? { title: base.title, category: base.category, tags: base.tags, bodyMd: base.bodyMd }
      : null,
    edits: row.edits,
    rationale: row.rationale,
    evidence: row.evidence,
    appliedLessons: row.appliedLessons
      .map(({ lesson }) => lesson)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(({ id, rule }) => ({ id, rule })),
    warnings: row.warnings,
    reviewer: row.reviewer,
    reviewReason: row.reviewReason,
    reviewerEdited: row.reviewerEdited,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    resultingVersionId: row.resultingVersionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** GET /api/proposals: newest first, without `trace`. Omitted filters match everything. */
export async function listProposals(
  deps: CoreDeps,
  query: ListProposalsQuery,
): Promise<ProposalListResponse> {
  const { status, changeId, articleId, type } = query;
  const rows = await deps.db.query.proposals.findMany({
    // Traces are large and only the detail view shows them.
    columns: { trace: false },
    where: and(
      status ? eq(proposals.status, status) : undefined,
      changeId ? eq(proposals.changeId, changeId) : undefined,
      articleId ? eq(proposals.articleId, articleId) : undefined,
      type ? eq(proposals.type, type) : undefined,
    ),
    orderBy: [desc(proposals.createdAt), desc(proposals.id)],
    with: PROPOSAL_RELATIONS,
  });
  return { items: rows.map(toProposal) };
}

/** GET /api/proposals/:id: a list item plus the graph `trace`. */
export async function getProposal(deps: CoreDeps, proposalId: string): Promise<Proposal> {
  const row = await deps.db.query.proposals.findFirst({
    where: eq(proposals.id, proposalId),
    with: PROPOSAL_RELATIONS,
  });
  if (!row) throw new NotFoundError('proposal', proposalId);
  return { ...toProposal(row), trace: row.trace ?? [] };
}
