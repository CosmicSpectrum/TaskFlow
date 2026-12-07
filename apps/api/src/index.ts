/** API entrypoint: `node dist/index.js` (container) or `pnpm dev` (watch mode from source). */
import { createDb } from '@kb/db';
import { parseConfig } from '@kb/shared';

import { buildApp } from './app.ts';

const config = parseConfig(process.env);
const db = createDb(config.DATABASE_URL, { applicationName: 'api' });
const app = buildApp({ config, db });
app.addHook('onClose', async () => {
  await db.$client.end();
});

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close(); // stops accepting connections, waits for in-flight requests, closes the pool
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  await app.listen({ host: config.HOST, port: config.API_PORT });
} catch (error) {
  app.log.fatal({ err: error }, 'failed to start');
  await db.$client.end();
  process.exit(1);
}
