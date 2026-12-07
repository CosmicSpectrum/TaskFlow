/** API entrypoint: `node dist/index.js` (container) or `pnpm dev` (watch mode from source). */
import { createDb } from '@kb/db';
import { parseConfig } from '@kb/shared';

import { buildApp } from './app.ts';
import { unavailableQueue } from './queue.ts';

const config = parseConfig(process.env);
const db = createDb(config.DATABASE_URL, { applicationName: 'api' });
// TODO(B3): build the pg-boss queue here (producer only) once B3 is merged, and delete queue.ts.
// Until then every write that queues a job fails with 500.
const queue = unavailableQueue;
const app = buildApp({ config, db, queue });

/** In this order: in-flight requests may still enqueue, and the queue may still need the database. */
async function close(): Promise<void> {
  await app.close(); // stops accepting connections, waits for in-flight requests
  await queue.stop();
  await db.$client.end();
}

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  await queue.start();
  await app.listen({ host: config.HOST, port: config.API_PORT });
} catch (error) {
  app.log.fatal({ err: error }, 'failed to start');
  await close();
  process.exit(1);
}
