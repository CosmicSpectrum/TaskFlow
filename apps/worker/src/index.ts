/** Worker entrypoint: `node dist/index.js` (container) or `pnpm dev` (watch mode from source). */
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type CoreDeps, createModelProvider, queue, systemClock } from '@kb/core';
import { createDb } from '@kb/db';
import { parseConfig } from '@kb/shared';
import { pino } from 'pino';

import { startJobs, watchFailedChanges } from './jobs.ts';

const config = parseConfig(process.env);
const logger = pino({ name: 'worker', level: config.LOG_LEVEL });
const db = createDb(config.DATABASE_URL, { applicationName: 'worker' });
const jobQueue = new queue.PgBossJobQueue({
  databaseUrl: config.DATABASE_URL,
  concurrency: config.WORKER_CONCURRENCY,
  logger,
});
const deps: CoreDeps = {
  db,
  models: createModelProvider(config),
  queue: jobQueue,
  config,
  logger,
  clock: systemClock,
};

// Heartbeat for the docker compose healthcheck, which fails when the file is older than 30 s: the
// file is rewritten every 10 s while the event loop is responsive.
const HEARTBEAT_FILE = path.join(tmpdir(), 'kb-worker-heartbeat');
const HEARTBEAT_INTERVAL_MS = 10_000;
function beat(): void {
  writeFile(HEARTBEAT_FILE, new Date().toISOString()).catch((error: unknown) => {
    logger.warn({ err: error }, 'heartbeat write failed');
  });
}
beat();
const heartbeat = setInterval(beat, HEARTBEAT_INTERVAL_MS);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals | 'error', code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  clearInterval(heartbeat);
  try {
    await jobQueue.stop(); // waits for in-flight jobs
    await db.$client.end();
  } catch (error) {
    logger.error({ err: error }, 'shutdown failed');
    code = 1;
  }
  process.exit(code);
}
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  await startJobs(deps);
  await watchFailedChanges(deps, jobQueue);
} catch (error) {
  logger.fatal({ err: error }, 'worker failed to start');
  await shutdown('error', 1);
}
