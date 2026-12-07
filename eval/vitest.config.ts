import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../vitest.shared.ts';

// The core-system test starts a Postgres container (Testcontainers): allow time for startup.
export default mergeConfig(
  nodeProject,
  defineProject({
    test: { name: 'eval', hookTimeout: 180_000, testTimeout: 60_000 },
  }),
);
