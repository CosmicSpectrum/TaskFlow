import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('review-and-versioning');

/**
 * Step definitions for specs/review-and-versioning.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owner: B1 (versioning, accept/reject, outdated, rollback, archive). "Regenerating replaces an
 * outdated proposal with a new one" spans B1 (requestRegenerate) and B4 (regenerateProposal).
 */
describeSpec(feature, () => {});
