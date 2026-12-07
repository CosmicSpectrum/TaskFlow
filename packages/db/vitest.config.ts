import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../../vitest.shared.ts';

// Integration tests start a Postgres container (Testcontainers): allow time for the image pull/startup.
export default mergeConfig(
  nodeProject,
  defineProject({ test: { name: 'db', hookTimeout: 180_000, testTimeout: 30_000 } }),
);
