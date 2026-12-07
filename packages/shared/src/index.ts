/**
 * @kb/shared — API contracts (zod schemas + inferred types), domain enums and config schema.
 * Imported by api, worker, core, eval and web. Never imports DB code.
 */
export * from './api.ts';
export * from './articles.ts';
export * from './ask.ts';
export * from './changes.ts';
export * from './common.ts';
export * from './config.ts';
export * from './enums.ts';
export * from './errors.ts';
export * from './lessons.ts';
export * from './limits.ts';
export * from './proposals.ts';
export * from './status.ts';
export * from './trace.ts';

export const PACKAGE_NAME = '@kb/shared';
