/**
 * Reads used by the change graph: the change, earlier changes it may correct, and article versions.
 */
import { type DbExecutor, articleVersions, articles, productChanges } from '@kb/db';
import { and, asc, desc, eq, inArray, lte, ne } from '@kb/db/orm';
import type { ArticleCategory } from '@kb/shared';

import { NotFoundError } from '../errors.ts';
import { referencedChangeIds } from './corrections.ts';

export type ChangeRow = typeof productChanges.$inferSelect;

export async function loadChange(db: DbExecutor, changeId: string): Promise<ChangeRow> {
  const [change] = await db.select().from(productChanges).where(eq(productChanges.id, changeId));
  if (!change) throw new NotFoundError('change', changeId);
  return change;
}

/**
 * The earlier change this one may correct: `supersedes_change_id` (set by intake), or else the first
 * stored change whose id the text names (D9). Only a hint: the normalize step asks the model to confirm
 * it, since a note can name a change without correcting it ("see also CHG-001"). Null when neither
 * applies.
 */
export async function findSuspectedCorrectedChange(
  db: DbExecutor,
  change: ChangeRow,
): Promise<ChangeRow | null> {
  if (change.supersedesChangeId) return loadChange(db, change.supersedesChangeId);
  for (const externalId of referencedChangeIds(change.description, change.externalId)) {
    const [earlier] = await db
      .select()
      .from(productChanges)
      .where(and(eq(productChanges.externalId, externalId), ne(productChanges.id, change.id)))
      .orderBy(asc(productChanges.publishedAt))
      .limit(1);
    if (earlier) return earlier;
  }
  return null;
}

/** How many earlier changes the normalize step sees when looking for a correction in words. */
const RECENT_CHANGES_FOR_CORRECTION = 20;

/** Changes published before (or with) this one, newest first: what a correction could refer to. */
export async function listEarlierChanges(db: DbExecutor, change: ChangeRow): Promise<ChangeRow[]> {
  return db
    .select()
    .from(productChanges)
    .where(
      and(ne(productChanges.id, change.id), lte(productChanges.publishedAt, change.publishedAt)),
    )
    .orderBy(desc(productChanges.publishedAt))
    .limit(RECENT_CHANGES_FOR_CORRECTION);
}

/** An article's version with its content. */
export interface ArticleVersionContent {
  articleId: string;
  versionId: string;
  versionNo: number;
  title: string;
  category: ArticleCategory;
  tags: string[];
  bodyMd: string;
  status: 'active' | 'archived';
}

const articleVersionColumns = {
  articleId: articleVersions.articleId,
  versionId: articleVersions.id,
  versionNo: articleVersions.versionNo,
  title: articleVersions.title,
  category: articleVersions.category,
  tags: articleVersions.tags,
  bodyMd: articleVersions.bodyMd,
  status: articleVersions.status,
};

/** Current versions of the given articles, by article id. */
export async function loadCurrentArticleVersions(
  db: DbExecutor,
  articleIds: readonly string[],
): Promise<Map<string, ArticleVersionContent>> {
  if (articleIds.length === 0) return new Map();
  const rows = await db
    .select(articleVersionColumns)
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(inArray(articles.id, [...articleIds]));
  return new Map(rows.map((row) => [row.articleId, row]));
}

/** The first active article of a category (by id): the style example for a new article. */
export async function loadFirstActiveArticleInCategory(
  db: DbExecutor,
  category: ArticleCategory,
): Promise<ArticleVersionContent | null> {
  const [row] = await db
    .select(articleVersionColumns)
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(and(eq(articleVersions.category, category), eq(articleVersions.status, 'active')))
    .orderBy(asc(articles.id))
    .limit(1);
  return row ?? null;
}
