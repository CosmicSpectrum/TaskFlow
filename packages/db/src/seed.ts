import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { ArticleCategorySchema, ArticleIdSchema } from '@kb/shared';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './client.ts';
import { DEFAULT_DATA_DIR } from './paths.ts';
import { articleVersions, articles } from './schema.ts';

export const ARTICLES_FILE = 'taskflow-kb-articles.json';

/** Shape of `data/taskflow-kb-articles.json`. */
export const SeedArticleSchema = z.object({
  id: ArticleIdSchema,
  title: z.string().min(1),
  category: ArticleCategorySchema,
  tags: z.array(z.string()),
  url: z.string(),
  /** `YYYY-MM-DD`; becomes version 1's created_at (UTC midnight). */
  updated_at: z.iso.date(),
  body: z.string().min(1),
});
export type SeedArticle = z.infer<typeof SeedArticleSchema>;

export const SEED_AUTHOR = 'seed';

export interface SeedResult {
  inserted: string[];
  skipped: string[];
}

/** Reads and validates the articles file from `dataDir` (default: env DATA_DIR, else the repo `data/`). */
export async function loadSeedArticles(dataDir = resolveDataDir()): Promise<SeedArticle[]> {
  const raw = await readFile(path.join(dataDir, ARTICLES_FILE), 'utf8');
  return z.array(SeedArticleSchema).parse(JSON.parse(raw));
}

export function resolveDataDir(env: Record<string, string | undefined> = process.env): string {
  const fromEnv = env.DATA_DIR?.trim();
  return fromEnv ? path.resolve(fromEnv) : DEFAULT_DATA_DIR;
}

/**
 * Idempotent seed: for each article not yet present, inserts the article, version 1 (source `seed`,
 * author `seed`, status active, created_at = the article's `updated_at`) and the current-version
 * pointer, in one transaction per article. Existing articles are left untouched. Then moves
 * `article_id_seq` to the highest article number, so new articles continue after it (`kb-031`).
 * Creates no chunks or embeddings (core/indexing backfills them) and ignores the changes CSV.
 */
export async function seedArticles(
  db: Db,
  options: { dataDir?: string; articles?: SeedArticle[] } = {},
): Promise<SeedResult> {
  const seedData = options.articles ?? (await loadSeedArticles(options.dataDir));
  const result: SeedResult = { inserted: [], skipped: [] };

  for (const article of seedData) {
    const createdAt = new Date(`${article.updated_at}T00:00:00.000Z`);
    const inserted = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(articles)
        .values({ id: article.id, createdAt })
        .onConflictDoNothing({ target: articles.id })
        .returning({ id: articles.id });
      if (!row) return false;

      const [version] = await tx
        .insert(articleVersions)
        .values({
          articleId: article.id,
          versionNo: 1,
          title: article.title,
          category: article.category,
          tags: article.tags,
          url: article.url,
          bodyMd: article.body,
          status: 'active',
          source: 'seed',
          author: SEED_AUTHOR,
          createdAt,
        })
        .returning({ id: articleVersions.id });
      if (!version) throw new Error(`Failed to insert version 1 of ${article.id}`);

      await tx
        .update(articles)
        .set({ currentVersionId: version.id })
        .where(eq(articles.id, article.id));
      return true;
    });
    (inserted ? result.inserted : result.skipped).push(article.id);
  }

  // No-op without articles: setval(…, NULL) returns NULL and leaves the sequence alone.
  await db.execute(
    sql`SELECT setval('article_id_seq', max(substring(${articles.id} FROM 4)::int)) FROM ${articles}`,
  );
  return result;
}
