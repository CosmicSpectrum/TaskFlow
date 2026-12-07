import { readFileSync } from 'node:fs';

/** Application version: the api package version (`package.json` sits one level above src/ and dist/). */
export const APP_VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
