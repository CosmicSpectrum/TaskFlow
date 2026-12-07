import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('change-intake');

/**
 * Step definitions for specs/change-intake.feature. Unimplemented scenarios are reported as todo
 * (see specs/README.md, "Running the specs").
 *
 * Owners: B3 (feed order and release, stored/processed once, manual changes, correction id
 * detection); B4 (status outcomes, retries replace pending proposals, nothing reaches the KB).
 */
describeSpec(feature, () => {});
