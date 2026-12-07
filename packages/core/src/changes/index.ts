/**
 * Change graph (`core/changes/`), D9:
 * normalize (incl. old names in search queries; correction detection) → retrieve lessons (C6) →
 * candidate retrieval (`searchArticles`) → screen each candidate (parallel) → plan actions → draft per
 * action (targeted edits, today's date from `deps.clock`) → deterministic validation (`applyEdits`,
 * retry once with the error, C3) → compliance check (≤ 1 regeneration, then a warning, C5) → persist.
 * Persisting replaces the change's pending proposals in one transaction; proposals of a change that is
 * already superseded are saved as `superseded`.
 */
import { productChanges } from '@kb/db';
import { eq } from '@kb/db/orm';

import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError } from '../errors.ts';
import { type ProcessChangeResult, runChangeGraph } from './graph.ts';
import { loadChange } from './load.ts';

export {
  applyEdits,
  findOccurrences,
  type ApplyEditsResult,
  type EditError,
  type EditErrorKind,
} from './edits.ts';
export { referencedChangeIds } from './corrections.ts';
export { CANDIDATE_K, type ProcessChangeResult } from './graph.ts';
export {
  NormalizedChangeSchema,
  type NormalizedChange,
  type NormalizedChangeOutput,
} from './prompts/normalize.ts';

/**
 * The `process-change` job. Sets the change to `processing`, runs the graph, saves proposals with
 * their trace, applied lessons (`proposal_lessons`) and warnings, and sets the final status. If the
 * normalize step confirms that the change corrects an earlier one (naming its id is only a hint),
 * marks that change's pending proposals superseded (`kb.markSupersededForChange`) and drafts against
 * the combined facts of both notes. Throws `LlmNotConfiguredError` without a key, and throws when a
 * model reply cannot be parsed (C18): the job fails and the queue retries it. When an attempt with
 * `JobContext.isLastAttempt` throws, the worker's handler sets the change to `failed` (earlier
 * attempts leave it `processing`).
 * Specs: proposals.feature, change-intake.feature, learning-loop.feature (all `@deterministic`
 * scenarios about processing: retries replace pending proposals, status outcomes, nothing reaches the
 * KB without a reviewer, validation retry/drop, lesson application and compliance).
 */
export async function processChange(
  deps: CoreDeps,
  changeId: string,
): Promise<ProcessChangeResult> {
  if (!deps.models.configured) throw new LlmNotConfiguredError('normalize');
  const change = await loadChange(deps.db, changeId);
  await deps.db
    .update(productChanges)
    .set({ status: 'processing', error: null })
    .where(eq(productChanges.id, changeId));
  return runChangeGraph(deps, { ...change, status: 'processing', error: null });
}
