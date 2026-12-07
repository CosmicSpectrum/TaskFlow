/**
 * @kb/core — domain and AI layer shared by `api` (answer graph), `worker` (change graph, jobs) and
 * the in-process eval (D1). Every service takes `CoreDeps` as its first argument.
 *
 * Areas are exported as namespaces (`kb.acceptProposal`, `answer.answerQuestion`, …) so call sites
 * read like the folder layout; the shared infrastructure is also exported flat.
 * Test doubles live in `@kb/core/testing`.
 */
export * as answer from './answer/index.ts';
export * as changes from './changes/index.ts';
export * as indexing from './indexing/index.ts';
export * as intake from './intake/index.ts';
export * as kb from './kb/index.ts';
export * as lessons from './lessons/index.ts';
export * as llm from './llm/index.ts';
export * as queue from './queue/index.ts';
export * as retrieval from './retrieval/index.ts';
export * as trace from './trace/index.ts';

export {
  noopLogger,
  systemClock,
  type Clock,
  type CoreDeps,
  type LogFn,
  type Logger,
} from './deps.ts';
export {
  CoreError,
  LlmNotConfiguredError,
  NotFoundError,
  NotImplementedError,
  NotPendingError,
  OutdatedError,
  isCoreError,
  type Builder,
  type EntityKind,
} from './errors.ts';
export {
  createModelProvider,
  isLlmConfigured,
  type LlmTask,
  type ModelProvider,
} from './llm/index.ts';
export {
  JOBS,
  type EnqueueOptions,
  type JobHandler,
  type JobName,
  type JobPayload,
  type JobQueue,
} from './queue/index.ts';
export { HybridRetriever, searchArticles, searchChunks } from './retrieval/index.ts';
export { TraceRecorder } from './trace/index.ts';

export const PACKAGE_NAME = '@kb/core';
