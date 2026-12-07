/** The product changes of the assignment CSV, in the shape the change feed delivers them. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { intake } from '@kb/core';
import { parse } from 'csv-parse/sync';

export const CHANGES_FILE = 'taskflow-product-changes.csv';

export async function loadChanges(dataDir: string): Promise<intake.FeedItem[]> {
  const csv = await readFile(path.join(dataDir, CHANGES_FILE), 'utf8');
  const rows = parse<Record<string, string>>(csv, { columns: true, skip_empty_lines: true });
  return rows.map((row) =>
    intake.FeedItemSchema.parse({
      changeId: row.change_id,
      publishedAt: row.published_at,
      title: row.title,
      changeType: row.change_type,
      plansAffected: row.plans_affected?.split(';') ?? [],
      description: row.description,
    }),
  );
}
