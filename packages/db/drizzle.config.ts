import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit is used only to GENERATE SQL migrations (`pnpm --filter @kb/db db:generate`); they are
 * committed and applied by `src/migrate.ts`. Migration 0000 is a hand-written custom migration that
 * enables pgvector.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  strict: true,
  verbose: true,
});
