/** CLI: apply migrations to DATABASE_URL. `pnpm db:migrate` (dev) or `node dist/bin/migrate.js` (container). */
import { runMigrations } from '../migrate.ts';
import { dbScriptConfig, redactUrl } from './env.ts';

const { DATABASE_URL } = dbScriptConfig();
await runMigrations(DATABASE_URL);
console.log(`Migrations applied to ${redactUrl(DATABASE_URL)}`);
