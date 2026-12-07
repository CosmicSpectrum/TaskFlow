/**
 * Test doubles and helpers (`@kb/core/testing`). Never import from production code.
 * No real LLM calls: every model here is deterministic.
 */
export {
  SPEC_TODAY,
  TEST_API_KEY,
  createTestDeps,
  fixedClock,
  testConfig,
  type CreateTestDepsOptions,
  type FixedClock,
  type TestDeps,
} from './deps.ts';
export {
  ScriptedChatModel,
  type ScriptedChatModelCallOptions,
  type ScriptedChatModelFields,
  type ScriptedReply,
  type StructuredReply,
} from './fake-chat.ts';
export {
  MODEL_OUTPUT_SCHEMAS,
  geminiProblemsOf,
  geminiResponseSchema,
  geminiSchemaProblems,
  structuredOutputSchemaNames,
} from './gemini-schemas.ts';
export { HashEmbeddings, hashEmbedding } from './fake-embeddings.ts';
export {
  createFakeModelProvider,
  type FakeModelProvider,
  type FakeModelProviderOptions,
} from './fake-provider.ts';
export {
  publishVersionFixture,
  type VersionFixture,
  type VersionFixtureInput,
} from './fixtures.ts';
export { InMemoryJobQueue, type InMemoryJob, type InMemoryJobState } from './in-memory-queue.ts';
