/** CLI: idempotent seed of DATABASE_URL from DATA_DIR. `pnpm db:seed` (dev) or `node dist/bin/seed.js` (container). */
import { createDb } from '../client.ts';
import { resolveDataDir, seedArticles } from '../seed.ts';
import { dbScriptConfig, redactUrl } from './env.ts';

const { DATABASE_URL, DATA_DIR } = dbScriptConfig();
const dataDir = resolveDataDir({ DATA_DIR });
const db = createDb(DATABASE_URL, { max: 1, applicationName: 'kb-seed' });
try {
  const { inserted, skipped } = await seedArticles(db, { dataDir });
  console.log(
    `Seeded ${redactUrl(DATABASE_URL)} from ${dataDir}: ${inserted.length} inserted, ${skipped.length} already present`,
  );
} finally {
  await db.$client.end();
}
