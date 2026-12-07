import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('follow-ups');

/**
 * Step definitions for specs/follow-ups.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owner: B2 (history window, rewrite step, server-owned history).
 */
describeSpec(feature, () => {});
