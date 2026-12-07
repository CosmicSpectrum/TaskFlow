/**
 * @kb/db — Drizzle schema, client, migrations and seed. Imported only by api, worker, core and eval
 * (never by web). Query helpers live in `@kb/db/orm`; test helpers in `@kb/db/testing`.
 */
export * from './schema.ts';
export { formatArticleId, nextArticleId } from './article-ids.ts';
export {
  createDb,
  type CreateDbOptions,
  type Db,
  type DbExecutor,
  type DbTransaction,
  type Schema,
} from './client.ts';
export { ensureDatabase, resetDatabase, runMigrations } from './migrate.ts';
export { DEFAULT_DATA_DIR, MIGRATIONS_DIR } from './paths.ts';
export {
  ARTICLES_FILE,
  SEED_AUTHOR,
  SeedArticleSchema,
  loadSeedArticles,
  resolveDataDir,
  seedArticles,
  type SeedArticle,
  type SeedResult,
} from './seed.ts';

export const PACKAGE_NAME = '@kb/db';
