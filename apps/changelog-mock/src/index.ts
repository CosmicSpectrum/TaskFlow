/**
 * Mock changelog feed entrypoint. Runtime skeleton (step 0f): only `GET /health`. The feed itself
 * (`GET /changes?after=<cursor>` from the CSV, released on a timer, D8) is built in Wave 1 (B3).
 */
import { createServer } from 'node:http';

import { type HealthResponse, parseConfig } from '@kb/shared';
import { pino } from 'pino';

const config = parseConfig(process.env);
const logger = pino({ name: 'changelog-mock', level: config.LOG_LEVEL });

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' } satisfies HealthResponse));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
});

function shutdown(signal: NodeJS.Signals): void {
  logger.info({ signal }, 'shutting down');
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

server.listen(config.CHANGELOG_MOCK_PORT, config.HOST, () => {
  logger.info({ host: config.HOST, port: config.CHANGELOG_MOCK_PORT }, 'changelog mock listening');
});
