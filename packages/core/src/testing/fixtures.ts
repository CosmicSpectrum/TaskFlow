import { articleVersions, articles } from '@kb/db';
import { eq } from '@kb/db/orm';
import type { ArticleCategory, VersionSource, VersionStatus } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { embedChunks, prepareChunks, replaceChunks } from '../indexing/index.ts';
import { lockArticleForWrite, toOutdatedOnVersionConflict } from '../kb/versioning.ts';

export interface VersionFixtureInput {
  articleId: string;
  /** Version the write is based on (the optimistic lock). Default: the current version. */
  baseVersionId?: string;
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
 * TEST-ONLY shortcut that publishes a new version of an existing article with the same write recipe
 * `core/kb` must use (docs/data-model.md), without going through the kb services: embeddings computed
 * before the transaction (null when unavailable); inside it, `lockArticleForWrite`, insert the
 * version, move the pointer, replace the chunks; a version-number conflict becomes `OutdatedError`.
 * Lets tests arrange "kb-024 is at version 2" without the KB services in `core/kb`. Production writes
 * go through `core/kb` only.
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
  const baseVersionId = input.baseVersionId ?? base.id;

  let bodyMd = input.bodyMd ?? base.bodyMd;
  for (const [find, replacement] of input.replace ?? []) {
    if (!bodyMd.includes(find)) {
      throw new Error(`publishVersionFixture: "${find}" not found in ${input.articleId}`);
    }
    bodyMd = bodyMd.replace(find, replacement);
  }
  const title = input.title ?? base.title;
  const status = input.status ?? base.status;
  const embedded = await embedChunks(deps, await prepareChunks({ title, bodyMd, status }));

  try {
    return await db.transaction(async (tx) => {
      const versionNo = await lockArticleForWrite(tx, input.articleId, baseVersionId);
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
      await tx
        .update(articles)
        .set({ currentVersionId: inserted.id })
        .where(eq(articles.id, input.articleId));
      await replaceChunks(tx, input.articleId, inserted.id, embedded);
      return { versionId: inserted.id, versionNo, bodyMd };
    });
  } catch (error) {
    throw await toOutdatedOnVersionConflict(db, input.articleId, baseVersionId, error);
  }
}
