import {
  type ArticleVersionRow,
  type DbExecutor,
  type DbTransaction,
  articleVersions,
  articles,
} from '@kb/db';
import { eq } from '@kb/db/orm';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError, OutdatedError } from '../errors.ts';
import { prepareChunks, replaceChunks } from '../indexing/index.ts';
import { JOBS } from '../queue/jobs.ts';

/** The constraint a second writer of the same version number hits (docs/data-model.md). */
const VERSION_NO_UNIQUE = 'article_versions_article_id_version_no_unique';

/**
 * First statement of every versioned write of an existing article (D6), inside its transaction.
 * `SELECT … FOR NO KEY UPDATE` locks the article row, so concurrent writers of the same article queue
 * here; then the optimistic check: the current version must still be `baseVersionId`. Not
 * `FOR UPDATE`: that would also block inserts that only reference the article by foreign key
 * (proposals), which can deadlock with the change graph.
 * Returns the number the new version gets (current + 1).
 * @throws NotFoundError when the article does not exist.
 * @throws OutdatedError when the current version is no longer `baseVersionId` (409).
 */
export async function lockArticleForWrite(
  tx: DbExecutor,
  articleId: string,
  baseVersionId: string,
): Promise<number> {
  // Lock the article row alone: a join here would hide the row from a writer that waited for the lock.
  const [article] = await tx
    .select({ currentVersionId: articles.currentVersionId })
    .from(articles)
    .where(eq(articles.id, articleId))
    .for('no key update');
  if (!article?.currentVersionId) throw new NotFoundError('article', articleId);

  const current = await loadVersionRef(tx, article.currentVersionId);
  if (current.id !== baseVersionId) {
    throw new OutdatedError(articleId, {
      baseVersionId,
      currentVersionId: current.id,
      currentVersionNo: current.versionNo,
    });
  }
  return current.versionNo + 1;
}

/** Everything the caller decides about a new version; the id and timestamp are assigned here. */
export type VersionToPublish = Omit<
  ArticleVersionRow,
  'id' | 'createdAt' | 'proposalId' | 'rolledBackFromVersionId'
> &
  Partial<Pick<ArticleVersionRow, 'proposalId' | 'rolledBackFromVersionId'>>;

/** The article content of a version row: what a new version can copy from it. */
export function articleContentFrom(version: ArticleVersionRow) {
  const { title, category, tags, url, bodyMd, status } = version;
  return { title, category, tags, url, bodyMd, status };
}

/**
 * Second half of every versioned write, in the same transaction as the lock: append the version, move
 * the pointer, swap the chunks, queue their embedding. The new content is keyword-searchable on
 * commit; no embedding call happens here (C14). Returns the new version id.
 */
export async function publishVersion(
  deps: Pick<CoreDeps, 'clock' | 'queue'>,
  tx: DbTransaction,
  version: VersionToPublish,
): Promise<string> {
  const [inserted] = await tx
    .insert(articleVersions)
    .values({ ...version, createdAt: deps.clock.now() })
    .returning({ id: articleVersions.id });
  if (!inserted) throw new Error(`no version inserted for ${version.articleId}`);

  await tx
    .update(articles)
    .set({ currentVersionId: inserted.id })
    .where(eq(articles.id, version.articleId));
  await replaceChunks(tx, version.articleId, inserted.id, await prepareChunks(version));
  // `executor` puts the job in this transaction: no version without its job, no job without it.
  await deps.queue.enqueue(JOBS.backfillEmbeddings, {}, { executor: tx });
  return inserted.id;
}

/**
 * Safety net around a write transaction: a UNIQUE(article_id, version_no) violation means another
 * writer published that version number first (a write that skipped `lockArticleForWrite`). Returns
 * an `OutdatedError` for it, and `error` unchanged otherwise:
 * `catch (error) { throw await toOutdatedOnVersionConflict(db, articleId, baseVersionId, error); }`
 */
export async function toOutdatedOnVersionConflict(
  db: DbExecutor,
  articleId: string,
  baseVersionId: string,
  error: unknown,
): Promise<unknown> {
  if (!isUniqueViolation(error, VERSION_NO_UNIQUE)) return error;
  const [article] = await db
    .select({ currentVersionId: articles.currentVersionId })
    .from(articles)
    .where(eq(articles.id, articleId));
  if (!article?.currentVersionId) return error;
  const current = await loadVersionRef(db, article.currentVersionId);
  return new OutdatedError(articleId, {
    baseVersionId,
    currentVersionId: current.id,
    currentVersionNo: current.versionNo,
  });
}

async function loadVersionRef(db: DbExecutor, versionId: string) {
  const [version] = await db
    .select({ id: articleVersions.id, versionNo: articleVersions.versionNo })
    .from(articleVersions)
    .where(eq(articleVersions.id, versionId));
  if (!version) throw new Error(`version ${versionId} not found`);
  return version;
}

/** Postgres `unique_violation` (23505) on `constraint`. Drizzle wraps driver errors in `cause`. */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  const pgError = (error as { cause?: unknown } | null)?.cause ?? error;
  const { code, constraint: name } = (pgError ?? {}) as { code?: string; constraint?: string };
  return code === '23505' && name === constraint;
}
