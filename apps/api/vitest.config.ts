import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../../vitest.shared.ts';

// One integration test starts a Postgres container (Testcontainers): allow time for the image.
export default mergeConfig(
  nodeProject,
  defineProject({
    test: { name: 'api', hookTimeout: 180_000, testTimeout: 30_000 },
  }),
);
