import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('learning-loop');

/**
 * Step definitions for specs/learning-loop.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owners: B1 ("Rejections with a reason and edits queue lesson extraction, nothing else does");
 * B4 (lesson extraction, retrieval, compliance).
 */
describeSpec(feature, () => {});
