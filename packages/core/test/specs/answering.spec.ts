import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('answering');

/**
 * Step definitions for specs/answering.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owners: B2 (answer graph, gaps, quote check, citations).
 * "A citation is marked when its article has moved on" may use publishVersionFixture until B1 lands.
 */
describeSpec(feature, () => {});
