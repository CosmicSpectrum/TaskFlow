import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../../vitest.shared.ts';

// The tests start a Postgres container (Testcontainers): allow time for image pull/startup.
export default mergeConfig(
  nodeProject,
  defineProject({ test: { name: 'worker', hookTimeout: 180_000, testTimeout: 30_000 } }),
);
