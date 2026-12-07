/**
 * The mock release-notes feed (D8): the CSV rows in `published_at` order, released one at a time.
 * Pure, so the release schedule and the cursor are testable without a server or a timer.
 */
import { intake } from '@kb/core';
import { parse } from 'csv-parse/sync';

export const CHANGES_FILE = 'taskflow-product-changes.csv';

/** Parses the CSV into feed items, oldest `published_at` first (the file itself is not in order). */
export function parseChangesCsv(csv: string): intake.FeedItem[] {
  const rows = parse<Record<string, string>>(csv, { columns: true, skip_empty_lines: true });
  return rows
    .map((row) =>
      intake.FeedItemSchema.parse({
        changeId: row.change_id,
        publishedAt: row.published_at,
        title: row.title,
        changeType: row.change_type,
        plansAffected: row.plans_affected?.split(';'),
        description: row.description,
      }),
    )
    .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

/** One more item per elapsed interval; an interval of 0 releases everything at once. */
export function releasedItems(
  items: readonly intake.FeedItem[],
  intervalSeconds: number,
  elapsedMs: number,
): intake.FeedItem[] {
  if (intervalSeconds === 0) return [...items];
  return items.slice(0, Math.floor(elapsedMs / (intervalSeconds * 1000)));
}

/**
 * The released items after the cursor (the last change id the client received). An unknown cursor
 * reads from the start: the client de-duplicates, so repeating is safe and skipping is not.
 */
export function feedPage(
  released: readonly intake.FeedItem[],
  after: string | null,
): intake.FeedPage {
  const lastSeen = released.findIndex((item) => item.changeId === after);
  const items = released.slice(lastSeen + 1);
  return { items, nextCursor: items.at(-1)?.changeId ?? after };
}
