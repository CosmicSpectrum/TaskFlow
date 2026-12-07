import { ConfigSchema } from '@kb/shared';

/** The subset of config the DB scripts need (DATABASE_URL defaults to the local dev database). */
export function dbScriptConfig(env: Record<string, string | undefined> = process.env) {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  return ConfigSchema.pick({ DATABASE_URL: true, DATA_DIR: true }).parse(cleaned);
}

/** Hides the password when logging a connection URL. */
export function redactUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.password) parsed.password = '***';
  return parsed.toString();
}
