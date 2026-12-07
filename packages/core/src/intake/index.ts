/**
 * Change intake (owner: B3, `core/intake/`): feed and manual changes enter the same table and the same
 * `process-change` job (D8). Every change is stored once and processed once.
 */
import { randomUUID } from 'node:crypto';

import {
  type DbExecutor,
  type NewProductChangeRow,
  type ProductChangeRow,
  feedCursors,
  productChanges,
} from '@kb/db';
import { and, asc, eq, inArray } from '@kb/db/orm';
import {
  type ChangeRef,
  ChangeTypeSchema,
  type CreateChangeRequest,
  type ProductChange,
} from '@kb/shared';
import { z } from 'zod';

import { referencedChangeIds } from '../changes/index.ts';
import type { CoreDeps } from '../deps.ts';
import { JOBS } from '../queue/jobs.ts';

/** The `feed_cursors` row of the changelog feed. */
const FEED_SOURCE = 'feed';
const FEED_TIMEOUT_MS = 10_000;

/**
 * One item of the changelog feed (`GET /changes?after=<cursor>` served by `apps/changelog-mock` from
 * `data/taskflow-product-changes.csv`). JSON field names mirror the CSV columns in camelCase;
 * `plansAffected` is the CSV's `;`-separated list split into an array. B3 owns both ends and may extend
 * this schema.
 */
export const FeedItemSchema = z.object({
  /** `CHG-001`: becomes `product_changes.external_id` (UNIQUE with source `feed`). */
  changeId: z.string().min(1),
  /** `YYYY-MM-DD` (stored as UTC midnight) or a full ISO timestamp. */
  publishedAt: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  title: z.string().min(1),
  changeType: ChangeTypeSchema,
  plansAffected: z.array(z.string()),
  description: z.string().min(1),
});
export type FeedItem = z.infer<typeof FeedItemSchema>;

/** Feed page: items in `published_at` order, plus the cursor for the next poll. */
export const FeedPageSchema = z.object({
  items: z.array(FeedItemSchema),
  nextCursor: z.string().nullable(),
});
export type FeedPage = z.infer<typeof FeedPageSchema>;

export interface IngestResult {
  /** External ids newly stored by this call. */
  inserted: string[];
  /** External ids that already existed (left untouched, no job). */
  skipped: string[];
}

/** A change as it arrives, before intake decides its status and what it corrects. */
type IncomingChange = Omit<NewProductChangeRow, 'status' | 'supersedesChangeId'>;

/** The first stored feed change that the text names (D9: "Correction to … (CHG-001)"). */
async function findCorrectedChange(
  executor: DbExecutor,
  change: IncomingChange,
): Promise<string | null> {
  const named = referencedChangeIds(change.description, change.externalId);
  if (named.length === 0) return null;
  const stored = await executor
    .select({ id: productChanges.id, externalId: productChanges.externalId })
    .from(productChanges)
    .where(and(eq(productChanges.source, 'feed'), inArray(productChanges.externalId, named)));
  const byExternalId = new Map(stored.map((row) => [row.externalId, row.id]));
  return named.map((externalId) => byExternalId.get(externalId)).find(Boolean) ?? null;
}

/**
 * Stores a change and, with a key, queues its processing job in the same transaction, so neither
 * exists without the other (D5, D8). Returns null when the change was already stored.
 */
function storeChange(deps: CoreDeps, change: IncomingChange): Promise<ProductChangeRow | null> {
  return deps.db.transaction(async (tx) => {
    const supersedesChangeId = await findCorrectedChange(tx, change);
    const [row] = await tx
      .insert(productChanges)
      .values({
        ...change,
        status: deps.models.configured ? 'received' : 'waiting_for_ai',
        supersedesChangeId,
      })
      .onConflictDoNothing({ target: [productChanges.source, productChanges.externalId] })
      .returning();
    if (!row) return null;

    if (row.status === 'received') {
      await deps.queue.enqueue(JOBS.processChange, { changeId: row.id }, { executor: tx });
    }
    deps.logger.info(
      { changeId: row.id, externalId: row.externalId, status: row.status },
      'product change stored',
    );
    return row;
  });
}

/**
 * Stores feed items with `INSERT … ON CONFLICT (source, external_id) DO NOTHING`. Only newly inserted
 * rows get a `process-change` job, enqueued in the SAME transaction (`EnqueueOptions.executor`), so a
 * change is never stored without its job (D5, D8). Without an LLM key rows are stored with status
 * `waiting_for_ai` and no job (C2). Deterministic correction detection (D9) happens here: when the
 * description names an already stored change (`referencedChangeIds` from `core/changes`), set
 * `supersedes_change_id`. Phrasing-based detection ("the November 16 announcement") is B4's normalize
 * step, which also marks the earlier change's pending proposals superseded.
 * Specs: change-intake.feature "Each feed change is stored and processed exactly once", "With a key, a
 * change is never stored without its processing job", "A change that names an earlier change ID is
 * recorded as its correction"; runtime.feature "Product changes are kept and wait for AI".
 */
export async function ingestFeedItems(
  deps: CoreDeps,
  items: readonly FeedItem[],
): Promise<IngestResult> {
  const result: IngestResult = { inserted: [], skipped: [] };
  // One transaction per item, in feed order: a correction finds the change it names already stored.
  for (const item of items) {
    const row = await storeChange(deps, {
      source: 'feed',
      externalId: item.changeId,
      title: item.title,
      changeType: item.changeType,
      plansAffected: item.plansAffected,
      description: item.description,
      publishedAt: new Date(item.publishedAt),
    });
    (row ? result.inserted : result.skipped).push(item.changeId);
  }
  return result;
}

/**
 * The `poll-feed` job: fetches `${CHANGELOG_FEED_URL}/changes?after=<cursor>`, validates with
 * `FeedPageSchema`, calls `ingestFeedItems`, then advances `feed_cursors` (an optimization only; the
 * unique constraint is the guarantee). `fetchImpl` is injectable for tests.
 * Specs: change-intake.feature "Each feed change is stored and processed exactly once" (cursor lost).
 */
export async function pollFeed(
  deps: CoreDeps,
  fetchImpl: typeof fetch = fetch,
): Promise<IngestResult> {
  const [saved] = await deps.db
    .select({ cursor: feedCursors.cursor })
    .from(feedCursors)
    .where(eq(feedCursors.source, FEED_SOURCE));

  const url = new URL(`${deps.config.CHANGELOG_FEED_URL.replace(/\/$/, '')}/changes`);
  if (saved) url.searchParams.set('after', saved.cursor);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Changelog feed responded with HTTP ${response.status}`);
  const page = FeedPageSchema.parse(await response.json());

  const result = await ingestFeedItems(deps, page.items);

  // Only after every item is stored: a failure above leaves the cursor, and the next poll repeats.
  if (page.nextCursor !== null) {
    await deps.db
      .insert(feedCursors)
      .values({ source: FEED_SOURCE, cursor: page.nextCursor })
      .onConflictDoUpdate({ target: feedCursors.source, set: { cursor: page.nextCursor } });
  }
  return result;
}

/** API shape of a change that was just stored: it has no proposals yet. */
function toNewProductChange(row: ProductChangeRow, supersedes: ChangeRef | null): ProductChange {
  return {
    id: row.id,
    source: row.source,
    externalId: row.externalId,
    title: row.title,
    changeType: row.changeType,
    plansAffected: row.plansAffected,
    description: row.description,
    publishedAt: row.publishedAt.toISOString(),
    author: row.author,
    status: row.status,
    error: row.error,
    supersedes,
    proposalCounts: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * POST /api/changes — stores a manual change (source `manual`, external id = generated uuid, author,
 * `published_at` = now from `deps.clock`, title/changeType null until normalized). With a key: status
 * `received` and a `process-change` job in the same transaction. Without: `waiting_for_ai`, no job
 * (C2). Returns the stored change.
 * Specs: change-intake.feature "A manual change enters the same pipeline as feed changes";
 * runtime.feature "Product changes are kept and wait for AI".
 */
export async function submitManualChange(
  deps: CoreDeps,
  request: CreateChangeRequest,
): Promise<ProductChange> {
  const row = await storeChange(deps, {
    source: 'manual',
    externalId: randomUUID(),
    description: request.text,
    publishedAt: deps.clock.now(),
    author: request.author,
  });
  if (!row) throw new Error('A new manual change collided with an existing external id');

  let supersedes: ChangeRef | null = null;
  if (row.supersedesChangeId) {
    const [corrected] = await deps.db
      .select({
        id: productChanges.id,
        externalId: productChanges.externalId,
        title: productChanges.title,
      })
      .from(productChanges)
      .where(eq(productChanges.id, row.supersedesChangeId));
    supersedes = corrected ?? null;
  }
  return toNewProductChange(row, supersedes);
}

/**
 * Worker start-up with a key (C2): moves every `waiting_for_ai` change to `received` and enqueues its
 * `process-change` job, row update and job in one transaction per change, with the change's singleton
 * key, so restarting never queues a change twice. Returns how many changes were enqueued. No-op without
 * a key.
 * Specs: runtime.feature "Waiting changes are processed once a key is added".
 */
export async function enqueueWaitingChanges(deps: CoreDeps): Promise<number> {
  if (!deps.models.configured) return 0;
  const waiting = await deps.db
    .select({ id: productChanges.id })
    .from(productChanges)
    .where(eq(productChanges.status, 'waiting_for_ai'))
    .orderBy(asc(productChanges.publishedAt));

  let enqueued = 0;
  for (const { id } of waiting) {
    enqueued += await deps.db.transaction(async (tx) => {
      // The status condition makes this safe with several workers: only one moves the row.
      const moved = await tx
        .update(productChanges)
        .set({ status: 'received' })
        .where(and(eq(productChanges.id, id), eq(productChanges.status, 'waiting_for_ai')))
        .returning({ id: productChanges.id });
      if (moved.length === 0) return 0;
      await deps.queue.enqueue(JOBS.processChange, { changeId: id }, { executor: tx });
      return 1;
    });
  }
  return enqueued;
}
