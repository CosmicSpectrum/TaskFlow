import { defineConfig } from 'vitest/config';

// One Vitest project per workspace package that has tests (a package opts in by adding a vitest.config.ts).
export default defineConfig({
  test: {
    projects: ['{apps/*,packages/*,eval}/vitest.config.ts'],
  },
});
