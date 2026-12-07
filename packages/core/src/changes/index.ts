/**
 * Change graph (owner: B4, `core/changes/`), D9:
 * normalize (incl. old names in search queries; correction detection) → retrieve lessons (C6) →
 * candidate retrieval (`searchArticles`) → screen each candidate (parallel) → plan actions → draft per
 * action (targeted edits, today's date from `deps.clock`) → deterministic validation (`applyEdits`,
 * retry once with the error, C3) → compliance check (≤ 1 regeneration, then a warning, C5) → persist.
 * Persisting replaces the change's pending proposals in one transaction; proposals of a change that is
 * already superseded are saved as `superseded`.
 */
import type { CoreDeps } from '../deps.ts';
import { NotImplementedError } from '../errors.ts';

export {
  applyEdits,
  findOccurrences,
  type ApplyEditsResult,
  type EditError,
  type EditErrorKind,
} from './edits.ts';
export { referencedChangeIds } from './corrections.ts';

const OWNER = 'B4 (core/changes, core/lessons)' as const;

export interface ProcessChangeResult {
  /** Final change status: `proposed` (≥ 1 proposal saved) or `no_impact`. */
  status: 'proposed' | 'no_impact';
  /** Ids of the proposals saved by this run. */
  proposalIds: string[];
  /** Drafts dropped after failing validation twice (C3), also recorded in `product_changes.error`. */
  droppedDrafts: { articleId: string | null; error: string }[];
}

/**
 * The `process-change` job. Sets the change to `processing`, runs the graph, saves proposals with
 * their trace, applied lessons (`proposal_lessons`) and warnings, and sets the final status. If the
 * change corrects an earlier one, marks that change's pending proposals superseded
 * (`kb.markSupersededForChange`) and drafts against the combined facts of both notes. Throws
 * `LlmNotConfiguredError` without a key. When an attempt with `JobContext.isLastAttempt` throws, the
 * worker's handler sets the change to `failed` (earlier attempts leave it `processing`).
 * Specs: proposals.feature, change-intake.feature, learning-loop.feature (all `@deterministic`
 * scenarios about processing: retries replace pending proposals, status outcomes, nothing reaches the
 * KB without a reviewer, validation retry/drop, lesson application and compliance).
 */
export function processChange(_deps: CoreDeps, _changeId: string): Promise<ProcessChangeResult> {
  throw new NotImplementedError('changes.processChange', OWNER);
}

/**
 * The `regenerate-proposal` job (C4): re-runs ONLY the drafting (+ validation, compliance) for the
 * proposal's change and article against the article's current version, then in one transaction marks
 * the old one `superseded` and saves the new pending proposal (in that order: at most one pending
 * proposal per change + article). No other article is re-drafted. A no-op if
 * the old proposal is no longer pending. Returns the new proposal id (null when nothing was saved).
 * Specs: review-and-versioning.feature "Regenerating replaces an outdated proposal with a new one".
 */
export function regenerateProposal(
  _deps: CoreDeps,
  _proposalId: string,
): Promise<{ proposalId: string | null }> {
  throw new NotImplementedError('changes.regenerateProposal', OWNER);
}
