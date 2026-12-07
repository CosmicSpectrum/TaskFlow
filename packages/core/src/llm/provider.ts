import type { EmbeddingsInterface } from '@langchain/core/embeddings';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { type Config, EMBEDDING_DIMENSIONS, type ThinkingLevel, isLlmConfigured } from '@kb/shared';
import {
  ChatGoogleGenerativeAI,
  GoogleGenerativeAIEmbeddings,
  type GoogleGenerativeAIChatInput,
} from '@langchain/google-genai';

import { LlmNotConfiguredError } from '../errors.ts';
import { LLM_MAX_RETRIES, onFailedLlmAttempt } from './retry.ts';
import {
  type LlmTask,
  type TemperatureConfigKey,
  type ThinkingConfigKey,
  modelForTask,
  temperatureForTask,
  thinkingLevelForTask,
} from './tasks.ts';

/**
 * Embeddings are asymmetric (D4): documents (chunks, lessons) and search queries use different
 * Gemini task types (`RETRIEVAL_DOCUMENT` vs `RETRIEVAL_QUERY`), so they get separate instances.
 */
export type EmbeddingPurpose = 'query' | 'document';

/**
 * Hands out LangChain models per task (D4). Implementations: `createModelProvider(config)` (Gemini) and
 * the fakes in `@kb/core/testing`.
 *
 * Without an API key the provider still exists (the app must boot, D14) but `configured` is false and
 * `chat()` / `embeddings()` throw `LlmNotConfiguredError`. Check `configured` first wherever a
 * degraded path exists (keyword-only search, storing changes as `waiting_for_ai`, null embeddings).
 */
export interface ModelProvider {
  /** True when a provider API key is set: AI features are available. */
  readonly configured: boolean;
  /**
   * Chat model for a task: the task's configured temperature (unset = provider default, C11) and
   * thinking level (C20), retries with exponential backoff + jitter on 429/5xx. Use
   * `.withStructuredOutput(zodSchema)` for structured output. Pass a `TraceRecorder` step's
   * `config` to `invoke` so token usage lands in the trace.
   * @throws LlmNotConfiguredError when `configured` is false.
   */
  chat(task: LlmTask): BaseChatModel;
  /** Model name configured for a task (for traces and logs). Never throws. */
  modelName(task: LlmTask): string;
  /**
   * Embeddings (768 dims). `embedQuery` / `embedDocuments` both exist on each instance; pick the
   * instance by purpose, not the method.
   * @throws LlmNotConfiguredError when `configured` is false.
   */
  embeddings(purpose: EmbeddingPurpose): EmbeddingsInterface;
  /** Embedding model name (for traces and logs). */
  readonly embeddingModelName: string;
}

type ModelConfig = Pick<
  Config,
  | 'LLM_PROVIDER'
  | 'GOOGLE_API_KEY'
  | 'MODEL_ANSWER'
  | 'MODEL_SCREEN'
  | 'MODEL_DRAFT'
  | 'MODEL_JUDGE'
  | TemperatureConfigKey
  | ThinkingConfigKey
  | 'MODEL_EMBEDDINGS'
  | 'EMBEDDING_DIMENSIONS'
>;

type GoogleTaskType = NonNullable<
  NonNullable<ConstructorParameters<typeof GoogleGenerativeAIEmbeddings>[0]>['taskType']
>;
/** String values of `@google/generative-ai`'s `TaskType` enum (not a direct dependency). */
const GEMINI_TASK_TYPE: Record<EmbeddingPurpose, GoogleTaskType> = {
  query: 'RETRIEVAL_QUERY' as GoogleTaskType,
  document: 'RETRIEVAL_DOCUMENT' as GoogleTaskType,
};

type GeminiThinkingConfig = NonNullable<GoogleGenerativeAIChatInput['thinkingConfig']>;

/**
 * Thinking budgets (tokens) for Gemini models before 3, which take a budget instead of a level.
 * `minimal` turns thinking off where the model allows it; Pro models can't, 128 is their minimum.
 */
const GEMINI_THINKING_BUDGETS: Record<Exclude<ThinkingLevel, 'default'>, number> = {
  minimal: 0,
  low: 1024,
  medium: 8192,
  high: 24_576,
};
const GEMINI_PRO_MIN_THINKING_BUDGET = 128;

/**
 * Gemini's `thinkingConfig` for a thinking level (C20), or undefined for `default` (nothing is sent,
 * so the model's default applies). Gemini 3 and later take `thinkingLevel` (MINIMAL / LOW / MEDIUM /
 * HIGH); older models (2.x) take `thinkingBudget` in tokens. A name that is not `gemini-<n>…` is
 * treated as current (a level).
 */
export function geminiThinkingConfig(
  model: string,
  level: ThinkingLevel,
): GeminiThinkingConfig | undefined {
  if (level === 'default') return undefined;
  const major = /^(?:models\/)?gemini-(\d+)/.exec(model)?.[1];
  if (major !== undefined && Number(major) < 3) {
    const budget = GEMINI_THINKING_BUDGETS[level];
    return {
      thinkingBudget: model.includes('-pro')
        ? Math.max(budget, GEMINI_PRO_MIN_THINKING_BUDGET)
        : budget,
    };
  }
  // LangChain's type predates MINIMAL; the API accepts it (Gemini 3 Flash / Flash-Lite).
  return { thinkingLevel: level.toUpperCase() as GeminiThinkingConfig['thinkingLevel'] };
}

/** Embedding requests in flight at once per batch (one request per text). */
export const EMBEDDING_CONCURRENCY = 5;

/**
 * `GoogleGenerativeAIEmbeddings` whose `embedDocuments` throws when the provider fails. The parent
 * sends its batch requests through `Promise.allSettled` and returns empty vectors for a failed batch,
 * so the retry classifier never sees the error and callers cannot tell a failure from a result.
 * Here each text is embedded with the request `embedQuery` uses (same task type and dimensions), and
 * `Promise.all` rejects with the provider's error: the call-level retry applies and the caller gets
 * the cause. Trade-off: one request per text instead of one per 100 texts, so requests are sent in
 * small groups (`EMBEDDING_CONCURRENCY` at a time) to stay clear of rate limits.
 */
export class ThrowingGoogleEmbeddings extends GoogleGenerativeAIEmbeddings {
  protected override async _embedDocumentsContent(documents: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < documents.length; i += EMBEDDING_CONCURRENCY) {
      const group = documents.slice(i, i + EMBEDDING_CONCURRENCY);
      vectors.push(...(await Promise.all(group.map((text) => this._embedQueryContent(text)))));
    }
    return vectors;
  }
}

/**
 * Builds the provider from config. Model instances are created lazily and cached per task / purpose.
 * Never throws for a missing key: the returned provider reports `configured: false`.
 */
export function createModelProvider(config: ModelConfig): ModelProvider {
  const configured = isLlmConfigured(config);
  const apiKey = config.GOOGLE_API_KEY;
  const chats = new Map<LlmTask, BaseChatModel>();
  const embeddings = new Map<EmbeddingPurpose, EmbeddingsInterface>();

  return {
    configured,
    embeddingModelName: config.MODEL_EMBEDDINGS,
    modelName: (task) => modelForTask(config, task),
    chat(task) {
      if (!configured || apiKey === undefined) throw new LlmNotConfiguredError(task);
      let model = chats.get(task);
      if (!model) {
        const name = modelForTask(config, task);
        const temperature = temperatureForTask(config, task);
        const thinkingConfig = geminiThinkingConfig(name, thinkingLevelForTask(config, task));
        model = new ChatGoogleGenerativeAI({
          model: name,
          apiKey,
          // Unset → omitted, so the provider default applies (C11).
          ...(temperature === undefined ? {} : { temperature }),
          // `default` → omitted, so the model's default thinking applies (C20).
          ...(thinkingConfig === undefined ? {} : { thinkingConfig }),
          maxRetries: LLM_MAX_RETRIES,
          onFailedAttempt: onFailedLlmAttempt,
        });
        chats.set(task, model);
      }
      return model;
    },
    embeddings(purpose) {
      if (!configured || apiKey === undefined) throw new LlmNotConfiguredError(`embeddings`);
      let model = embeddings.get(purpose);
      if (!model) {
        model = new ThrowingGoogleEmbeddings({
          model: config.MODEL_EMBEDDINGS,
          apiKey,
          taskType: GEMINI_TASK_TYPE[purpose],
          outputDimensionality: EMBEDDING_DIMENSIONS,
          maxRetries: LLM_MAX_RETRIES,
          onFailedAttempt: onFailedLlmAttempt,
        });
        embeddings.set(purpose, model);
      }
      return model;
    },
  };
}
