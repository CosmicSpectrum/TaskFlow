import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('proposals');

/**
 * Step definitions for specs/proposals.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owners: B4 (change graph, validation, supersede on save); B1 ("Only pending proposals are
 * superseded by a correction": kb.markSupersededForChange).
 */
describeSpec(feature, () => {});
