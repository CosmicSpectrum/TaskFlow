import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { CHANGES_FILE, feedPage, parseChangesCsv, releasedItems } from '../src/feed.ts';

const items = parseChangesCsv(
  await readFile(new URL(`../../../data/${CHANGES_FILE}`, import.meta.url), 'utf8'),
);
const ids = (page: { items: { changeId: string }[] }) => page.items.map((item) => item.changeId);

describe('mock changelog feed', () => {
  it('parses quoted descriptions and splits the affected plans', () => {
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ changeId: 'CHG-001', plansAffected: ['Standard', 'Pro'] });
    expect(items[0]?.description).toContain('from 250 to 1,000 actions per month');
  });

  it('releases nothing before the first interval, and everything at once when the interval is 0', () => {
    expect(releasedItems(items, 60, 59_999)).toEqual([]);
    expect(releasedItems(items, 60, 120_000)).toHaveLength(2);
    expect(releasedItems(items, 60, 3_600_000)).toHaveLength(4);
    expect(releasedItems(items, 0, 0)).toHaveLength(4);
  });

  it('returns only what follows the cursor, and keeps the cursor when nothing is new', () => {
    const first = feedPage(releasedItems(items, 60, 120_000), null);
    expect(ids(first)).toEqual(['CHG-001', 'CHG-002']);
    expect(first.nextCursor).toBe('CHG-002');

    expect(feedPage(releasedItems(items, 60, 120_000), 'CHG-002')).toEqual({
      items: [],
      nextCursor: 'CHG-002',
    });
    expect(ids(feedPage(items, 'CHG-002'))).toEqual(['CHG-004', 'CHG-003']);
  });

  it('reads from the start when the cursor is unknown (e.g. the feed restarted)', () => {
    expect(ids(feedPage(releasedItems(items, 60, 60_000), 'CHG-003'))).toEqual(['CHG-001']);
  });
});
