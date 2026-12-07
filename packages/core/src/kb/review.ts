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
  LessonFeedbackKind,
  Proposal,
  RegenerateProposalRequest,
  RegenerateProposalResponse,
  RejectProposalRequest,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError, NotFoundError, NotPendingError } from '../errors.ts';
import { JOBS } from '../queue/jobs.ts';
import { contentOf } from './articles.ts';
import { InvalidReviewError } from './errors.ts';
import { getProposal } from './proposals.ts';
import { lockArticleForWrite, publishVersion, toOutdatedOnVersionConflict } from './versioning.ts';

function assertPending(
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
  assertPending(proposal, proposalId);
  return proposal;
}

/** The article and version an `update` / `archive` proposal was drafted against. */
function targetOf(proposal: ProposalRow) {
  const { articleId, baseVersionId } = proposal;
  if (!articleId || !baseVersionId) {
    throw new Error(`${proposal.type} proposal ${proposal.id} has no target article or version`);
  }
  return { articleId, baseVersionId };
}

/** What gets published: the reviewer's wording, or `proposed` as stored (edits are not re-applied). */
function contentToPublish(proposal: ProposalRow, request: AcceptProposalRequest) {
  const content = request.edited ?? proposal.proposed;
  if (!content) throw new Error(`${proposal.type} proposal ${proposal.id} has no proposed content`);
  return content;
}

/** Writes the version a proposal asks for. Returns the article and the new version. */
async function applyProposal(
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
      ...contentToPublish(proposal, request),
      ...provenance,
      articleId,
      versionNo: 1,
      url: null,
      status: 'active',
    });
    return { articleId, versionId };
  }

  const { articleId, baseVersionId } = targetOf(proposal);
  const versionNo = await lockArticleForWrite(tx, articleId, baseVersionId);
  const [base] = await tx
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.id, baseVersionId));
  if (!base) throw new Error(`version ${baseVersionId} not found`);

  const overrides =
    proposal.type === 'archive'
      ? { status: 'archived' as const }
      : contentToPublish(proposal, request);
  const versionId = await publishVersion(deps, tx, {
    ...contentOf(base),
    ...overrides,
    ...provenance,
    articleId,
    versionNo,
  });
  return { articleId, versionId };
}

/**
 * Queued after the review has committed. A queue failure is logged, not thrown: the reviewer's
 * decision is already saved, and an error would suggest it was not.
 */
async function queueLesson(
  deps: CoreDeps,
  proposalId: string,
  kind: LessonFeedbackKind,
): Promise<void> {
  try {
    await deps.queue.enqueue(JOBS.extractLesson, { proposalId, kind });
  } catch (error) {
    deps.logger.error({ err: error, proposalId, kind }, 'could not queue lesson extraction');
  }
}

/**
 * POST /api/proposals/:id/accept. One transaction: lock the pending proposal, publish the new version
 * (`OutdatedError` if the article moved on), mark the proposal accepted. Edit-and-accept then queues
 * lesson extraction (C8). Returns the updated proposal.
 */
export async function acceptProposal(
  deps: CoreDeps,
  proposalId: string,
  request: AcceptProposalRequest,
): Promise<Proposal> {
  // Remembered outside the transaction for the version-conflict safety net below.
  let target: { articleId: string; baseVersionId: string } | undefined;
  try {
    const accepted = await deps.db.transaction(async (tx) => {
      const proposal = await lockPendingProposal(tx, proposalId);
      if (proposal.type === 'archive' && request.edited) {
        throw new InvalidReviewError('body.edited', 'An archive proposal has no content to edit');
      }
      if (proposal.type !== 'create') target = targetOf(proposal);

      const { articleId, versionId } = await applyProposal(deps, tx, proposal, request);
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
      return { changeId: proposal.changeId, articleId, versionId };
    });
    deps.logger.info({ proposalId, ...accepted }, 'proposal accepted');
  } catch (error) {
    if (!target) throw error;
    throw await toOutdatedOnVersionConflict(deps.db, target.articleId, target.baseVersionId, error);
  }

  if (request.edited) await queueLesson(deps, proposalId, 'edited');
  return getProposal(deps, proposalId);
}

/**
 * POST /api/proposals/:id/reject. The article is left as is (C7). A reason queues lesson extraction;
 * without one there is nothing to learn from (C8).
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
    return proposal.changeId;
  });
  deps.logger.info({ proposalId, changeId }, 'proposal rejected');

  if (request.reason) await queueLesson(deps, proposalId, 'rejected');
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
  assertPending(proposal, proposalId);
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
