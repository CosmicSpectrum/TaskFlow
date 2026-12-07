/**
 * Mock changelog feed entrypoint: `GET /changes?after=<cursor>` serves the CSV, releasing one change
 * every FEED_RELEASE_INTERVAL_SECONDS after startup (D8), plus `GET /health`.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type HealthResponse, parseConfig } from '@kb/shared';
import { pino } from 'pino';

import { CHANGES_FILE, feedPage, parseChangesCsv, releasedItems } from './feed.ts';

const config = parseConfig(process.env);
const logger = pino({ name: 'changelog-mock', level: config.LOG_LEVEL });

// The repository's data/ directory sits three levels up from both src/ and dist/.
const dataDir = config.DATA_DIR ?? fileURLToPath(new URL('../../../data', import.meta.url));
const changes = parseChangesCsv(await readFile(path.join(dataDir, CHANGES_FILE), 'utf8'));
const startedAt = Date.now();

const server = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');

  if (req.method === 'GET' && pathname === '/health') {
    send(200, { status: 'ok' } satisfies HealthResponse);
  } else if (req.method === 'GET' && pathname === '/changes') {
    const released = releasedItems(
      changes,
      config.FEED_RELEASE_INTERVAL_SECONDS,
      Date.now() - startedAt,
    );
    send(200, feedPage(released, searchParams.get('after')));
  } else {
    send(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  }
});

function shutdown(signal: NodeJS.Signals): void {
  logger.info({ signal }, 'shutting down');
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

server.listen(config.CHANGELOG_MOCK_PORT, config.HOST, () => {
  logger.info(
    { host: config.HOST, port: config.CHANGELOG_MOCK_PORT, changes: changes.length },
    'changelog mock listening',
  );
});
