/**
 * Gherkin harness for `specs/*.feature` (convention: specs/README.md, "Running the specs").
 *
 * - `loadSpec('runtime')` loads `<repo>/specs/runtime.feature`.
 * - `describeSpec(feature, callback)` wraps vitest-cucumber's `describeFeature`:
 *   - `@llm` scenarios are excluded (covered by `pnpm eval`).
 *   - Scenarios the callback does not implement are tagged `@pending` and excluded too, and listed as
 *     `todo` tests, so builders implement scenarios incrementally without the suite failing.
 *     vitest-cucumber still fails on a misspelled scenario title or a missing step inside an
 *     implemented scenario.
 *   - `Scenario.skip(...)` keeps a fully written scenario visible as skipped (e.g. waiting for
 *     another builder's service).
 */
import { fileURLToPath } from 'node:url';

import { describeFeature, loadFeature } from '@amiceli/vitest-cucumber';
import { describe, it } from 'vitest';

export type Feature = Awaited<ReturnType<typeof loadFeature>>;
type FeatureCallback = Parameters<typeof describeFeature>[1];

/** Tags never run by Vitest. */
export const EXCLUDED_TAGS = ['llm'] as const;
/** Added at runtime to scenarios that have no step implementation yet. */
export const PENDING_TAG = 'pending';

const SPECS_DIR = fileURLToPath(new URL('../../../../../specs/', import.meta.url));

/** Loads `<repo>/specs/<name>.feature`. */
export function loadSpec(name: string): Promise<Feature> {
  return loadFeature(`${SPECS_DIR}${name}.feature`);
}

/** Aborts `describeFeature` before it registers an empty suite (Vitest fails on those). */
class NothingImplemented extends Error {}

export function describeSpec(feature: Feature, callback: FeatureCallback): void {
  const pending: string[] = [];
  try {
    describeFeature(
      feature,
      (params) => {
        const result = callback(params);
        let implemented = 0;
        for (const scenario of feature.scenarii) {
          const excluded = EXCLUDED_TAGS.some((tag) => scenario.tags.has(tag));
          if (scenario.isCalled) implemented += 1;
          else if (!excluded) {
            scenario.tags.add(PENDING_TAG);
            pending.push(scenario.description);
          }
        }
        const background = feature.background;
        if (background && !background.isCalled) background.tags.add(PENDING_TAG);
        if (implemented === 0) throw new NothingImplemented();
        return result;
      },
      { excludeTags: [...EXCLUDED_TAGS, PENDING_TAG] },
    );
  } catch (error) {
    if (!(error instanceof NothingImplemented)) throw error;
  }
  if (pending.length > 0) {
    describe(`${feature.name}: not implemented yet`, () => {
      for (const name of pending) it.todo(name);
    });
  }
}
