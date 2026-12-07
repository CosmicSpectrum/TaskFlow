/**
 * Arranges changes and proposals for the kb service tests. The change graph (B4) creates them in
 * production; here they are inserted directly.
 */
import {
  type Db,
  articleChunks,
  articleVersions,
  articles,
  productChanges,
  proposals,
} from '@kb/db';
import { eq } from '@kb/db/orm';
import type { ProposalEdit, ProposalStatus, ProposalType, ProposedContent } from '@kb/shared';

export async function currentVersion(db: Db, articleId: string) {
  const [row] = await db
    .select({ version: articleVersions })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(eq(articles.id, articleId));
  if (!row) throw new Error(`${articleId} not found`);
  return row.version;
}

export function chunksOf(db: Db, articleId: string) {
  return db.select().from(articleChunks).where(eq(articleChunks.articleId, articleId));
}

/** The change row for `externalId`, created on first use. */
export async function ensureChange(db: Db, externalId: string): Promise<string> {
  await db
    .insert(productChanges)
    .values({
      source: externalId.startsWith('CHG-') ? 'feed' : 'manual',
      externalId,
      title: `Change ${externalId}`,
      changeType: 'update',
      description: `Release note of ${externalId}`,
      publishedAt: new Date('2026-11-16T00:00:00.000Z'),
    })
    .onConflictDoNothing();
  const [change] = await db
    .select({ id: productChanges.id })
    .from(productChanges)
    .where(eq(productChanges.externalId, externalId));
  if (!change) throw new Error(`change ${externalId} not found`);
  return change.id;
}

export interface ProposalFixture {
  change?: string;
  type?: ProposalType;
  /** Target of an update or archive proposal. */
  articleId?: string;
  /** Exact find → replace pairs applied to the current body (update). */
  replace?: readonly (readonly [find: string, replace: string])[];
  /** Version drafted against (default: the current one). */
  baseVersionId?: string;
  /** Content of a create proposal. */
  content?: ProposedContent;
  status?: ProposalStatus;
}

/** Inserts a proposal drafted against the article's current version. Returns its id. */
export async function insertProposal(db: Db, fixture: ProposalFixture): Promise<string> {
  const type = fixture.type ?? 'update';
  let base = fixture.articleId ? await currentVersion(db, fixture.articleId) : null;
  if (fixture.baseVersionId) {
    [base = null] = await db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.id, fixture.baseVersionId));
  }

  let proposed: ProposedContent | null = fixture.content ?? null;
  const edits: ProposalEdit[] = [];
  if (type === 'update' && base) {
    let bodyMd = base.bodyMd;
    for (const [find, replace] of fixture.replace ?? []) {
      if (!bodyMd.includes(find)) throw new Error(`"${find}" not found in ${base.articleId}`);
      bodyMd = bodyMd.replace(find, replace);
      edits.push({ find, replace, reason: 'test edit' });
    }
    proposed = { title: base.title, category: base.category, tags: base.tags, bodyMd };
  }

  const [row] = await db
    .insert(proposals)
    .values({
      changeId: await ensureChange(db, fixture.change ?? 'CHG-001'),
      type,
      articleId: base?.articleId ?? null,
      baseVersionId: base?.id ?? null,
      proposed,
      edits,
      rationale: 'test proposal',
      status: fixture.status ?? 'pending',
    })
    .returning({ id: proposals.id });
  if (!row) throw new Error('proposal not inserted');
  return row.id;
}
