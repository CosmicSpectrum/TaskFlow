import { defaultServerConditions } from 'vite';
import { defineProject } from 'vitest/config';

/**
 * Base config for Node-side test projects: resolve workspace packages (`@kb/*`) from their
 * TypeScript source via the `@kb/source` export condition, so tests never need a prior build.
 */
export const nodeProject = defineProject({
  resolve: {
    conditions: ['@kb/source', ...defaultServerConditions],
  },
  ssr: {
    resolve: {
      conditions: ['@kb/source', ...defaultServerConditions],
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
  },
});
