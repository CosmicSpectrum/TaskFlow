/**
 * Change intake (owner: B3, `core/intake/`): feed and manual changes enter the same table and the same
 * `process-change` job (D8). Every change is stored once and processed once.
 */
import { ChangeTypeSchema, type CreateChangeRequest, type ProductChange } from '@kb/shared';
import { z } from 'zod';

import type { CoreDeps } from '../deps.ts';
import { NotImplementedError } from '../errors.ts';

const OWNER = 'B3 (core/intake)' as const;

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
export function ingestFeedItems(
  _deps: CoreDeps,
  _items: readonly FeedItem[],
): Promise<IngestResult> {
  throw new NotImplementedError('intake.ingestFeedItems', OWNER);
}

/**
 * The `poll-feed` job: fetches `${CHANGELOG_FEED_URL}/changes?after=<cursor>`, validates with
 * `FeedPageSchema`, calls `ingestFeedItems`, then advances `feed_cursors` (an optimization only; the
 * unique constraint is the guarantee). `fetchImpl` is injectable for tests.
 * Specs: change-intake.feature "Each feed change is stored and processed exactly once" (cursor lost).
 */
export function pollFeed(_deps: CoreDeps, _fetchImpl: typeof fetch = fetch): Promise<IngestResult> {
  throw new NotImplementedError('intake.pollFeed', OWNER);
}

/**
 * POST /api/changes — stores a manual change (source `manual`, external id = generated uuid, author,
 * `published_at` = now from `deps.clock`, title/changeType null until normalized). With a key: status
 * `received` and a `process-change` job in the same transaction. Without: `waiting_for_ai`, no job
 * (C2). Returns the stored change.
 * Specs: change-intake.feature "A manual change enters the same pipeline as feed changes";
 * runtime.feature "Product changes are kept and wait for AI".
 */
export function submitManualChange(
  _deps: CoreDeps,
  _request: CreateChangeRequest,
): Promise<ProductChange> {
  throw new NotImplementedError('intake.submitManualChange', OWNER);
}

/**
 * Worker start-up with a key (C2): moves every `waiting_for_ai` change to `received` and enqueues its
 * `process-change` job, row update and job in one transaction per change, with the change's singleton
 * key, so restarting never queues a change twice. Returns how many changes were enqueued. No-op without
 * a key.
 * Specs: runtime.feature "Waiting changes are processed once a key is added".
 */
export function enqueueWaitingChanges(_deps: CoreDeps): Promise<number> {
  throw new NotImplementedError('intake.enqueueWaitingChanges', OWNER);
}
