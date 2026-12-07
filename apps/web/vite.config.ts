import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Bundle workspace packages (e.g. @kb/shared) straight from their TypeScript source.
    conditions: ['@kb/source', ...defaultClientConditions],
  },
});
