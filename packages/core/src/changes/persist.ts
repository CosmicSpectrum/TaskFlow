/**
 * Saving the change graph's results (D9): one transaction per change, idempotent on retry.
 *
 * Lock order (no deadlocks with `kb.acceptProposal`, which locks a proposal, then its article):
 * change rows (own change, then the corrected one), then proposal rows, and never an article row.
 * Accept never locks a change row, so the two can wait on each other's proposal rows but never in a
 * cycle.
 */
import { type DbExecutor, productChanges, proposalLessons, proposals } from '@kb/db';
import { and, eq, inArray } from '@kb/db/orm';
import type { ChangeType, Trace } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { markSupersededForChange } from '../kb/index.ts';
import type { DraftedProposal } from './draft.ts';
import type { NormalizedChange } from './prompts/normalize.ts';

interface SaveChangeInput {
  changeId: string;
  /**
   * The earlier change this one corrects, as confirmed by the normalize step: its pending proposals
   * become superseded. Null clears a link intake made from a mere mention of an id.
   */
  correctsChangeId: string | null;
  normalized: NormalizedChange;
  drafted: readonly DraftedProposal[];
  lessonIds: readonly string[];
  /** Trace steps shared by every proposal of the change (normalize … plan). */
  sharedTrace: Trace;
  /** Why drafts were dropped (C3); null when none was. */
  error: string | null;
  /** Filled from the normalized facts when the change lacks them (manual changes). */
  missingFields: { title?: string; changeType?: ChangeType; plansAffected?: string[] };
}

/**
 * In one transaction: supersede the corrected change's pending proposals, replace this change's
 * pending proposals (so a retried job never duplicates them), save the new ones with their applied
 * lessons, and set the change's status and normalized facts. Proposals of a change that a finished
 * correction already superseded are saved as `superseded`.
 */
export async function saveChangeProposals(
  deps: CoreDeps,
  input: SaveChangeInput,
): Promise<{ status: 'proposed' | 'no_impact'; proposalIds: string[] }> {
  return deps.db.transaction(async (tx) => {
    // Lock order: this change, then the one it corrects. A correction saving at the same time as
    // the corrected change waits here, so "is this change superseded?" below is always up to date.
    await lockChangeRow(tx, input.changeId);
    if (input.correctsChangeId) {
      await lockChangeRow(tx, input.correctsChangeId);
      await markSupersededForChange(tx, input.correctsChangeId);
    }

    await tx
      .delete(proposals)
      .where(and(eq(proposals.changeId, input.changeId), eq(proposals.status, 'pending')));

    const status = (await isChangeCorrected(tx, input.changeId)) ? 'superseded' : 'pending';
    const proposalIds: string[] = [];
    for (const draft of input.drafted) {
      const id = await insertProposalWithLessons(tx, {
        changeId: input.changeId,
        draft,
        status,
        trace: [...input.sharedTrace, ...draft.trace],
        lessonIds: input.lessonIds,
      });
      proposalIds.push(id);
    }

    const changeStatus = proposalIds.length > 0 ? 'proposed' : 'no_impact';
    await tx
      .update(productChanges)
      .set({
        status: changeStatus,
        error: input.error,
        normalized: input.normalized,
        ...input.missingFields,
        supersedesChangeId: input.correctsChangeId,
      })
      .where(eq(productChanges.id, input.changeId));
    return { status: changeStatus, proposalIds };
  });
}

/**
 * Regenerate (C4): in one transaction, supersede the old proposal and save its replacement for the
 * same change and article (in that order: at most one pending proposal per change + article). Returns
 * null, saving nothing, when the old proposal is no longer pending. Like `saveChangeProposals`, the new
 * proposal is saved as `superseded` when a correction of its change has already arrived.
 */
export async function saveRegeneratedProposal(
  deps: CoreDeps,
  input: { oldProposalId: string; changeId: string; draft: DraftedProposal; lessonIds: string[] },
): Promise<string | null> {
  return deps.db.transaction(async (tx) => {
    // Same lock order as saveChangeProposals (change, then proposals), so a correction saving at the
    // same time is either fully before this (the old proposal is no longer pending) or fully after.
    await lockChangeRow(tx, input.changeId);
    const [old] = await tx
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, input.oldProposalId))
      .for('update');
    if (old?.status !== 'pending') return null;
    await tx
      .update(proposals)
      .set({ status: 'superseded' })
      .where(eq(proposals.id, input.oldProposalId));
    return insertProposalWithLessons(tx, {
      changeId: input.changeId,
      draft: input.draft,
      status: (await isChangeCorrected(tx, input.changeId)) ? 'superseded' : 'pending',
      trace: input.draft.trace,
      lessonIds: input.lessonIds,
    });
  });
}

/** Records why a regenerated draft could not be saved (C3), keeping the change's status. */
export async function recordChangeError(
  db: DbExecutor,
  changeId: string,
  error: string,
): Promise<void> {
  await db.update(productChanges).set({ error }).where(eq(productChanges.id, changeId));
}

async function lockChangeRow(tx: DbExecutor, changeId: string): Promise<void> {
  await tx
    .select({ id: productChanges.id })
    .from(productChanges)
    .where(eq(productChanges.id, changeId))
    .for('update');
}

/**
 * Statuses of a change whose correction link is final. Before that, `supersedes_change_id` may be an
 * intake link that the normalize step has not confirmed yet (and may clear).
 */
const FINISHED_CHANGE_STATUSES = ['proposed', 'no_impact'] as const;

/**
 * True when a later change that finished processing corrects this one (its proposals are then saved
 * as superseded). A correction still processing doesn't count: when it saves, it supersedes this
 * change's pending proposals itself, in its own transaction (`markSupersededForChange`).
 */
async function isChangeCorrected(tx: DbExecutor, changeId: string): Promise<boolean> {
  const [correction] = await tx
    .select({ id: productChanges.id })
    .from(productChanges)
    .where(
      and(
        eq(productChanges.supersedesChangeId, changeId),
        inArray(productChanges.status, [...FINISHED_CHANGE_STATUSES]),
      ),
    )
    .limit(1);
  return correction !== undefined;
}

async function insertProposalWithLessons(
  tx: DbExecutor,
  input: {
    changeId: string;
    draft: DraftedProposal;
    status: 'pending' | 'superseded';
    trace: Trace;
    lessonIds: readonly string[];
  },
): Promise<string> {
  const { draft } = input;
  const [row] = await tx
    .insert(proposals)
    .values({
      changeId: input.changeId,
      type: draft.type,
      articleId: draft.articleId,
      baseVersionId: draft.baseVersionId,
      proposed: draft.proposed,
      edits: draft.edits,
      rationale: draft.rationale,
      evidence: draft.evidence,
      warnings: draft.warnings,
      status: input.status,
      trace: input.trace,
    })
    .returning({ id: proposals.id });
  if (!row) throw new Error('inserting the proposal returned no row');
  if (input.lessonIds.length > 0) {
    await tx
      .insert(proposalLessons)
      .values(input.lessonIds.map((lessonId) => ({ proposalId: row.id, lessonId })));
  }
  return row.id;
}
