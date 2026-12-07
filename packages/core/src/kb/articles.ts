/** Articles: the library read models and the manual writes (edit, archive, rollback). */
import {
  type ArticleRow,
  type ArticleVersionRow,
  type DbExecutor,
  type DbTransaction,
  articleVersions,
  articles,
  proposals,
} from '@kb/db';
import { and, asc, count, desc, eq, sql } from '@kb/db/orm';
import type {
  ArchiveArticleRequest,
  ArticleDetail,
  ArticleListResponse,
  ArticleSummary,
  ArticleVersion,
  ArticleVersionsResponse,
  ListArticlesQuery,
  RollbackArticleRequest,
  UpdateArticleRequest,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotFoundError } from '../errors.ts';
import {
  type VersionToPublish,
  lockArticleForWrite,
  publishVersion,
  toOutdatedOnVersionConflict,
} from './versioning.ts';

// --- Read models ---------------------------------------------------------------------------------

/** Every article joined with its current version and its number of pending proposals (C12). */
function selectArticles(db: CoreDeps['db']) {
  const pending = db
    .select({ articleId: proposals.articleId, total: count().as('total') })
    .from(proposals)
    .where(eq(proposals.status, 'pending'))
    .groupBy(proposals.articleId)
    .as('pending');

  return db
    .select({
      article: articles,
      version: articleVersions,
      pendingProposals: sql`coalesce(${pending.total}, 0)`.mapWith(Number),
    })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .leftJoin(pending, eq(pending.articleId, articles.id))
    .$dynamic();
}

function toSummary(row: {
  article: ArticleRow;
  version: ArticleVersionRow;
  pendingProposals: number;
}): ArticleSummary {
  const { article, version, pendingProposals } = row;
  return {
    id: article.id,
    title: version.title,
    category: version.category,
    tags: version.tags,
    url: version.url,
    status: version.status,
    currentVersion: { id: version.id, versionNo: version.versionNo },
    createdAt: article.createdAt.toISOString(),
    updatedAt: version.createdAt.toISOString(),
    pendingProposals,
  };
}

/**
 * Full-text match on a version's title + body. It reads the versions table, not the chunks, because
 * archived articles have no chunks and must still be findable in the library.
 */
function matchesKeywords(q: string) {
  return sql`to_tsvector('english', ${articleVersions.title} || ' ' || ${articleVersions.bodyMd})
    @@ websearch_to_tsquery('english', ${q})`;
}

/**
 * GET /api/articles. Current version of every article (active and archived), filtered by `category`
 * and `status` (the current version's) and by keyword `q` (works without an LLM key), paginated,
 * ordered by id.
 */
export async function listArticles(
  deps: CoreDeps,
  query: ListArticlesQuery,
): Promise<ArticleListResponse> {
  const { q, category, status, page, pageSize } = query;
  const where = and(
    q ? matchesKeywords(q) : undefined,
    category ? eq(articleVersions.category, category) : undefined,
    status ? eq(articleVersions.status, status) : undefined,
  );

  const [matching] = await deps.db
    .select({ total: count() })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(where);
  const rows = await selectArticles(deps.db)
    .where(where)
    .orderBy(asc(articles.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { items: rows.map(toSummary), total: matching?.total ?? 0, page, pageSize };
}

/** GET /api/articles/:id. */
export async function getArticle(deps: CoreDeps, articleId: string): Promise<ArticleDetail> {
  const [row] = await selectArticles(deps.db).where(eq(articles.id, articleId));
  if (!row) throw new NotFoundError('article', articleId);
  const { bodyMd, source, author, note } = row.version;
  return { ...toSummary(row), bodyMd, source, author, note };
}

function toVersion(row: ArticleVersionRow): ArticleVersion {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

/** GET /api/articles/:id/versions: newest first, without bodies. */
export async function listArticleVersions(
  deps: CoreDeps,
  articleId: string,
): Promise<ArticleVersionsResponse> {
  const rows = await deps.db
    .select()
    .from(articleVersions)
    .where(eq(articleVersions.articleId, articleId))
    .orderBy(desc(articleVersions.versionNo));
  // Every article has at least version 1, so no rows means no article.
  if (rows.length === 0) throw new NotFoundError('article', articleId);

  return {
    items: rows.map((row) => {
      const { bodyMd: _bodyMd, ...summary } = toVersion(row);
      return summary;
    }),
  };
}

async function findVersion(
  db: DbExecutor,
  articleId: string,
  versionId: string,
): Promise<ArticleVersionRow> {
  const [version] = await db
    .select()
    .from(articleVersions)
    .where(and(eq(articleVersions.id, versionId), eq(articleVersions.articleId, articleId)));
  if (!version) throw new NotFoundError('version', versionId);
  return version;
}

/** GET /api/articles/:id/versions/:versionId. */
export async function getArticleVersion(
  deps: CoreDeps,
  articleId: string,
  versionId: string,
): Promise<ArticleVersion> {
  return toVersion(await findVersion(deps.db, articleId, versionId));
}

// --- Manual writes -------------------------------------------------------------------------------

/** The part of a version that a new version can copy from it. */
export function contentOf(version: ArticleVersionRow) {
  const { title, category, tags, url, bodyMd, status } = version;
  return { title, category, tags, url, bodyMd, status };
}

/** What a manual write decides; `writeArticle` adds the article id and version number. */
type NextVersion = Omit<VersionToPublish, 'articleId' | 'versionNo'>;

/**
 * One manual write of an existing article, following the write recipe (docs/data-model.md): lock and
 * check the base version, build the new version from it, publish. Returns the updated article.
 */
async function writeArticle(
  deps: CoreDeps,
  articleId: string,
  baseVersionId: string,
  nextVersion: (
    tx: DbTransaction,
    current: ArticleVersionRow,
  ) => NextVersion | Promise<NextVersion>,
): Promise<ArticleDetail> {
  try {
    const published = await deps.db.transaction(async (tx) => {
      const versionNo = await lockArticleForWrite(tx, articleId, baseVersionId);
      const current = await findVersion(tx, articleId, baseVersionId);
      const version = await nextVersion(tx, current);
      await publishVersion(deps, tx, { ...version, articleId, versionNo });
      return { versionNo, source: version.source };
    });
    deps.logger.info({ articleId, ...published }, 'article version published');
  } catch (error) {
    throw await toOutdatedOnVersionConflict(deps.db, articleId, baseVersionId, error);
  }
  return getArticle(deps, articleId);
}

/**
 * PUT /api/articles/:id: manual edit. Keeps the current status: an archived article stays archived
 * (and gets no chunks); restoring it is a rollback.
 */
export function editArticle(
  deps: CoreDeps,
  articleId: string,
  request: UpdateArticleRequest,
): Promise<ArticleDetail> {
  return writeArticle(deps, articleId, request.baseVersionId, (_tx, current) => ({
    ...contentOf(current),
    title: request.title,
    category: request.category,
    tags: request.tags,
    bodyMd: request.bodyMd,
    source: 'manual',
    author: request.author,
    note: request.note ?? null,
  }));
}

/**
 * POST /api/articles/:id/archive: same content, status `archived`, no chunks, so it can never be
 * cited (D6).
 */
export function archiveArticle(
  deps: CoreDeps,
  articleId: string,
  request: ArchiveArticleRequest,
): Promise<ArticleDetail> {
  return writeArticle(deps, articleId, request.baseVersionId, (_tx, current) => ({
    ...contentOf(current),
    status: 'archived',
    source: 'manual',
    author: request.author,
    note: request.note ?? null,
  }));
}

/**
 * POST /api/articles/:id/rollback: a NEW version copied from `toVersionId`. The status is copied too,
 * so rolling back an archive restores the article.
 */
export function rollbackArticle(
  deps: CoreDeps,
  articleId: string,
  request: RollbackArticleRequest,
): Promise<ArticleDetail> {
  return writeArticle(deps, articleId, request.baseVersionId, async (tx) => {
    const target = await findVersion(tx, articleId, request.toVersionId);
    return {
      ...contentOf(target),
      source: 'rollback',
      rolledBackFromVersionId: target.id,
      author: request.author,
      note: request.note ?? null,
    };
  });
}
