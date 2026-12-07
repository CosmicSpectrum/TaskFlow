import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../../vitest.shared.ts';

// Integration tests and Gherkin specs start a Postgres container (Testcontainers): allow time for the
// image pull/startup. Gherkin step files are `test/specs/<feature>.spec.ts` (see specs/README.md).
export default mergeConfig(
  nodeProject,
  defineProject({
    test: {
      name: 'core',
      include: ['test/specs/**/*.spec.ts'],
      hookTimeout: 180_000,
      testTimeout: 30_000,
    },
  }),
);
