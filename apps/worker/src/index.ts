/** Worker entrypoint: `node dist/index.js` (container) or `pnpm dev` (watch mode from source). */
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createModelProvider, indexing } from '@kb/core';
import { createDb } from '@kb/db';
import { parseConfig } from '@kb/shared';
import { pino } from 'pino';

const config = parseConfig(process.env);
const logger = pino({ name: 'worker', level: config.LOG_LEVEL });
const db = createDb(config.DATABASE_URL, { applicationName: 'worker' });
const models = createModelProvider(config);

// Heartbeat for the docker compose healthcheck, which fails when the file is older than 30 s: the
// file is rewritten every 10 s while the event loop is responsive. It also keeps the process alive
// until Wave 1 (B3) adds the pg-boss queue (jobs, feed poller, enqueueing changes waiting for AI).
const HEARTBEAT_FILE = path.join(tmpdir(), 'kb-worker-heartbeat');
function beat(): void {
  writeFile(HEARTBEAT_FILE, new Date().toISOString()).catch((error: unknown) => {
    logger.warn({ err: error }, 'heartbeat write failed');
  });
}
beat();
const heartbeat = setInterval(beat, 10_000);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals | 'error', code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  clearInterval(heartbeat);
  try {
    await db.$client.end();
  } catch (error) {
    logger.error({ err: error }, 'closing the database pool failed');
    code = 1;
  }
  process.exit(code);
}
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

logger.info({ llmConfigured: models.configured }, 'worker starting');
try {
  // Chunks every current article version; embeds them only when a key is set (C1, D14).
  await indexing.backfill({ db, models, logger });
} catch (error) {
  if (error instanceof indexing.EmbeddingUnavailableError) {
    // Provider down or rate-limited: chunks exist (keyword-searchable); a later backfill embeds them.
    logger.warn({ err: error }, 'startup backfill could not embed; continuing without embeddings');
  } else {
    logger.error({ err: error }, 'startup backfill failed');
    await shutdown('error', 1);
  }
}
logger.info('worker idle (job processing arrives in Wave 1)');
