/** Review actions on proposals (D11): accept, reject, ask to regenerate, supersede. */
import {
  type DbExecutor,
  type DbTransaction,
  type ProposalRow,
  articleVersions,
  articles,
  nextArticleId,
  proposals,
} from '@kb/db';
import { and, eq } from '@kb/db/orm';
import type {
  AcceptProposalRequest,
  Proposal,
  RegenerateProposalRequest,
  RegenerateProposalResponse,
  RejectProposalRequest,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError, NotFoundError, NotPendingError } from '../errors.ts';
import { JOBS } from '../queue/jobs.ts';
import { InvalidReviewError } from './errors.ts';
import { getProposal } from './proposals.ts';
import {
  articleContentFrom,
  lockArticleForWrite,
  publishVersion,
  toOutdatedOnVersionConflict,
} from './versioning.ts';

function assertPendingProposal(
  proposal: ProposalRow | undefined,
  proposalId: string,
): asserts proposal is ProposalRow {
  if (!proposal) throw new NotFoundError('proposal', proposalId);
  if (proposal.status !== 'pending') throw new NotPendingError(proposalId, proposal.status);
}

/** Locks the proposal row, so two reviewers acting on it queue up and the second sees the result. */
async function lockPendingProposal(tx: DbTransaction, proposalId: string): Promise<ProposalRow> {
  const [proposal] = await tx
    .select()
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .for('update');
  assertPendingProposal(proposal, proposalId);
  return proposal;
}

/** The article and version an `update` / `archive` proposal was drafted against. */
function targetIdsFromProposal(proposal: ProposalRow) {
  const { articleId, baseVersionId } = proposal;
  if (!articleId || !baseVersionId) {
    throw new Error(`${proposal.type} proposal ${proposal.id} has no target article or version`);
  }
  return { articleId, baseVersionId };
}

/** What gets published: the reviewer's wording, or `proposed` as stored (edits are not re-applied). */
function articleContentToPublish(proposal: ProposalRow, request: AcceptProposalRequest) {
  const content = request.edited ?? proposal.proposed;
  if (!content) throw new Error(`${proposal.type} proposal ${proposal.id} has no proposed content`);
  return content;
}

/** Publishes the article version a proposal asks for. Returns the article and version ids. */
async function publishProposalVersion(
  deps: CoreDeps,
  tx: DbTransaction,
  proposal: ProposalRow,
  request: AcceptProposalRequest,
): Promise<{ articleId: string; versionId: string }> {
  const provenance = {
    source: 'proposal',
    proposalId: proposal.id,
    author: request.reviewer,
    note: request.reason ?? null,
  } as const;

  if (proposal.type === 'create') {
    const articleId = await nextArticleId(tx);
    await tx.insert(articles).values({ id: articleId, createdAt: deps.clock.now() });
    const versionId = await publishVersion(deps, tx, {
      ...articleContentToPublish(proposal, request),
      ...provenance,
      articleId,
      versionNo: 1,
      url: null,
      status: 'active',
    });
    return { articleId, versionId };
  }

  const { articleId, baseVersionId } = targetIdsFromProposal(proposal);
  const versionNo = await lockArticleForWrite(tx, articleId, baseVersionId);
  const [base] = await tx
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.id, baseVersionId));
  if (!base) throw new Error(`version ${baseVersionId} not found`);

  const overrides =
    proposal.type === 'archive'
      ? { status: 'archived' as const }
      : articleContentToPublish(proposal, request);
  const versionId = await publishVersion(deps, tx, {
    ...articleContentFrom(base),
    ...overrides,
    ...provenance,
    articleId,
    versionNo,
  });
  return { articleId, versionId };
}

/**
 * POST /api/proposals/:id/accept. One transaction: lock the pending proposal, publish the new version
 * (`OutdatedError` if the article moved on), mark the proposal accepted and, for edit-and-accept,
 * queue lesson extraction (C8). Returns the updated proposal.
 */
export async function acceptProposal(
  deps: CoreDeps,
  proposalId: string,
  request: AcceptProposalRequest,
): Promise<Proposal> {
  // For the safety net in `catch`. Read up front because the target of an update or archive proposal
  // never changes; a `create` proposal has no base version.
  const [target] = await deps.db
    .select({ articleId: proposals.articleId, baseVersionId: proposals.baseVersionId })
    .from(proposals)
    .where(eq(proposals.id, proposalId));

  try {
    const accepted = await deps.db.transaction(async (tx) => {
      const proposal = await lockPendingProposal(tx, proposalId);
      if (proposal.type === 'archive' && request.edited) {
        throw new InvalidReviewError('body.edited', 'An archive proposal has no content to edit');
      }

      const { articleId, versionId } = await publishProposalVersion(deps, tx, proposal, request);
      await tx
        .update(proposals)
        .set({
          status: 'accepted',
          articleId,
          resultingVersionId: versionId,
          reviewer: request.reviewer,
          reviewReason: request.reason ?? null,
          reviewerEdited: request.edited !== undefined,
          reviewedAt: deps.clock.now(),
        })
        .where(eq(proposals.id, proposalId));
      if (request.edited) {
        await deps.queue.enqueue(
          JOBS.extractLesson,
          { proposalId, kind: 'edited' },
          { executor: tx },
        );
      }
      return { changeId: proposal.changeId, articleId, versionId };
    });
    deps.logger.info({ proposalId, ...accepted }, 'proposal accepted');
  } catch (error) {
    if (!target?.articleId || !target.baseVersionId) throw error;
    throw await toOutdatedOnVersionConflict(deps.db, target.articleId, target.baseVersionId, error);
  }
  return getProposal(deps, proposalId);
}

/**
 * POST /api/proposals/:id/reject. The article is left as is (C7). A reason queues lesson extraction in
 * the same transaction; without one there is nothing to learn from (C8).
 */
export async function rejectProposal(
  deps: CoreDeps,
  proposalId: string,
  request: RejectProposalRequest,
): Promise<Proposal> {
  const changeId = await deps.db.transaction(async (tx) => {
    const proposal = await lockPendingProposal(tx, proposalId);
    await tx
      .update(proposals)
      .set({
        status: 'rejected',
        reviewer: request.reviewer,
        reviewReason: request.reason ?? null,
        reviewedAt: deps.clock.now(),
      })
      .where(eq(proposals.id, proposalId));
    if (request.reason) {
      await deps.queue.enqueue(
        JOBS.extractLesson,
        { proposalId, kind: 'rejected' },
        { executor: tx },
      );
    }
    return proposal.changeId;
  });
  deps.logger.info({ proposalId, changeId }, 'proposal rejected');
  return getProposal(deps, proposalId);
}

/**
 * POST /api/proposals/:id/regenerate (C4). Only queues the job: the worker drafts the new proposal and
 * supersedes this one. Asking again while the job is waiting queues nothing new.
 */
export async function requestRegenerate(
  deps: CoreDeps,
  proposalId: string,
  request: RegenerateProposalRequest,
): Promise<RegenerateProposalResponse> {
  const [proposal] = await deps.db.select().from(proposals).where(eq(proposals.id, proposalId));
  assertPendingProposal(proposal, proposalId);
  if (!deps.models.configured) throw new LlmNotConfiguredError('regenerate');

  await deps.queue.enqueue(JOBS.regenerateProposal, {
    proposalId,
    requestedBy: request.reviewer,
  });
  return { proposalId, queued: true };
}

/**
 * Marks every PENDING proposal of `changeId` as `superseded` (a correcting change arrived, D9);
 * reviewed ones stay. Runs on the given executor so the change graph can call it inside its own
 * transaction. Returns how many were superseded.
 */
export async function markSupersededForChange(
  executor: DbExecutor,
  changeId: string,
): Promise<number> {
  const superseded = await executor
    .update(proposals)
    .set({ status: 'superseded' })
    .where(and(eq(proposals.changeId, changeId), eq(proposals.status, 'pending')))
    .returning({ id: proposals.id });
  return superseded.length;
}
