import { articleVersions, articles } from '@kb/db';
import { and, eq, max } from '@kb/db/orm';
import type { ArticleCategory, VersionSource, VersionStatus } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { embedChunks, prepareChunks, replaceChunks } from '../indexing/index.ts';

export interface VersionFixtureInput {
  articleId: string;
  /** Exact find → replace pairs applied to the current body (each `find` must occur). */
  replace?: readonly (readonly [find: string, replace: string])[];
  /** Full new body (instead of `replace`). */
  bodyMd?: string;
  title?: string;
  category?: ArticleCategory;
  tags?: string[];
  status?: VersionStatus;
  source?: VersionSource;
  author?: string;
  note?: string | null;
  /** Default: `deps.clock.now()`. */
  createdAt?: Date;
}

export interface VersionFixture {
  versionId: string;
  versionNo: number;
  bodyMd: string;
}

/**
 * TEST-ONLY shortcut that publishes a new version of an existing article the way `core/kb` must
 * (append-only row, pointer moved with an optimistic check, chunks replaced in the same transaction,
 * embeddings computed before it and null when unavailable), without going through the kb services.
 * Lets builders arrange "kb-024 is at version 2" before B1's services exist. Production writes go
 * through `core/kb` only.
 */
export async function publishVersionFixture(
  deps: Pick<CoreDeps, 'db' | 'models' | 'logger' | 'clock'>,
  input: VersionFixtureInput,
): Promise<VersionFixture> {
  const { db } = deps;
  const [current] = await db
    .select({ version: articleVersions })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(eq(articles.id, input.articleId));
  if (!current) throw new Error(`publishVersionFixture: article ${input.articleId} not found`);
  const base = current.version;

  let bodyMd = input.bodyMd ?? base.bodyMd;
  for (const [find, replacement] of input.replace ?? []) {
    if (!bodyMd.includes(find)) {
      throw new Error(`publishVersionFixture: "${find}" not found in ${input.articleId}`);
    }
    bodyMd = bodyMd.replace(find, replacement);
  }
  const title = input.title ?? base.title;
  const status = input.status ?? base.status;

  // Chunk ids need the version id, so prepare with a placeholder and re-target inside the transaction.
  const prepared = await prepareChunks({
    articleId: input.articleId,
    versionId: 'pending',
    title,
    bodyMd,
    status,
  });
  const embedded = await embedChunks(deps, prepared);

  return db.transaction(async (tx) => {
    const [last] = await tx
      .select({ n: max(articleVersions.versionNo) })
      .from(articleVersions)
      .where(eq(articleVersions.articleId, input.articleId));
    const versionNo = (last?.n ?? 0) + 1;
    const [inserted] = await tx
      .insert(articleVersions)
      .values({
        articleId: input.articleId,
        versionNo,
        title,
        category: input.category ?? base.category,
        tags: input.tags ?? base.tags,
        url: base.url,
        bodyMd,
        status,
        source: input.source ?? 'manual',
        author: input.author ?? 'fixture',
        note: input.note ?? null,
        rolledBackFromVersionId: null,
        createdAt: input.createdAt ?? deps.clock.now(),
      })
      .returning({ id: articleVersions.id });
    if (!inserted) throw new Error('publishVersionFixture: insert failed');
    const moved = await tx
      .update(articles)
      .set({ currentVersionId: inserted.id })
      .where(and(eq(articles.id, input.articleId), eq(articles.currentVersionId, base.id)))
      .returning({ id: articles.id });
    if (moved.length !== 1) throw new Error(`publishVersionFixture: ${input.articleId} moved on`);
    await replaceChunks(
      tx,
      input.articleId,
      inserted.id,
      embedded.map((chunk) => ({ ...chunk, versionId: inserted.id })),
    );
    return { versionId: inserted.id, versionNo, bodyMd };
  });
}
