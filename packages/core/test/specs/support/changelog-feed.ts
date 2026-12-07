/**
 * The mock changelog feed for specs, without HTTP or timers: the mock's own parsing and paging over the
 * real CSV, served through a fake `fetch`.
 */
import { readFile } from 'node:fs/promises';

import {
  CHANGES_FILE,
  feedPage,
  parseChangesCsv,
} from '../../../../../apps/changelog-mock/src/feed.ts';
import type { FeedItem } from '../../../src/intake/index.ts';

export const csvItems = parseChangesCsv(
  await readFile(new URL(`../../../../../data/${CHANGES_FILE}`, import.meta.url), 'utf8'),
);

/** The CSV items with these change ids, in the feed's order. */
export function csvItemsById(...ids: string[]): FeedItem[] {
  return csvItems.filter((item) => ids.includes(item.changeId));
}

/** A `fetch` that answers `GET /changes?after=<cursor>` with the released items. */
export function feedFetch(released: readonly FeedItem[]): typeof fetch {
  return (input) => {
    const after = new URL(input as URL).searchParams.get('after');
    return Promise.resolve(Response.json(feedPage(released, after)));
  };
}
