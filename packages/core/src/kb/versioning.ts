import { type DbExecutor, articleVersions, articles } from '@kb/db';
import { eq } from '@kb/db/orm';

import { NotFoundError, OutdatedError } from '../errors.ts';

/** The constraint a second writer of the same version number hits (docs/data-model.md). */
const VERSION_NO_UNIQUE = 'article_versions_article_id_version_no_unique';

/**
 * First statement of every versioned write of an existing article (D6), inside its transaction.
 * `SELECT … FOR UPDATE` locks the article row, so concurrent writers of the same article queue here;
 * then the optimistic check: the current version must still be `baseVersionId`.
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
    .for('update');
  if (!article?.currentVersionId) throw new NotFoundError('article', articleId);

  const current = await versionRef(tx, article.currentVersionId);
  if (current.id !== baseVersionId) {
    throw new OutdatedError(articleId, {
      baseVersionId,
      currentVersionId: current.id,
      currentVersionNo: current.versionNo,
    });
  }
  return current.versionNo + 1;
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
  const current = await versionRef(db, article.currentVersionId);
  return new OutdatedError(articleId, {
    baseVersionId,
    currentVersionId: current.id,
    currentVersionNo: current.versionNo,
  });
}

async function versionRef(db: DbExecutor, versionId: string) {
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
