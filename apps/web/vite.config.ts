import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  // Dev server only: forward API calls to the local api (`pnpm dev`), on API_PORT from the root .env.
  // In Docker, nginx does this.
  const rootEnv = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), '');
  const apiTarget = `http://127.0.0.1:${rootEnv.API_PORT || '3000'}`;

  return {
    plugins: [react()],
    resolve: {
      // Bundle workspace packages (e.g. @kb/shared) straight from their TypeScript source.
      conditions: ['@kb/source', ...defaultClientConditions],
    },
    build: {
      rolldownOptions: {
        treeshake: {
          // @kb/shared's modules have no side effects, so unused ones are dropped. That keeps the
          // server-only config schema (config.ts) out of the browser bundle.
          moduleSideEffects: [{ test: /packages[\\/]shared[\\/]src/, sideEffects: false }],
        },
      },
    },
    server: {
      proxy: {
        '/api': apiTarget,
        '/health': apiTarget,
      },
    },
  };
});
