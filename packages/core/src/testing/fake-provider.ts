import type { EmbeddingsInterface } from '@langchain/core/embeddings';

import { LlmNotConfiguredError } from '../errors.ts';
import type { EmbeddingPurpose, ModelProvider } from '../llm/provider.ts';
import type { LlmTask } from '../llm/tasks.ts';
import { HashEmbeddings } from './fake-embeddings.ts';
import { type ScriptedReply, ScriptedChatModel } from './fake-chat.ts';

export interface FakeModelProviderOptions {
  /** Default true. False behaves like a missing API key (`LlmNotConfiguredError`). */
  configured?: boolean;
  /** Scripted replies or ready-made models per task. Unscripted tasks throw when invoked. */
  chat?: Partial<Record<LlmTask, ScriptedChatModel | ScriptedReply[]>>;
  embeddings?: HashEmbeddings;
}

/** `ModelProvider` for tests, plus access to the fakes behind it. */
export interface FakeModelProvider extends ModelProvider {
  /** Toggle "API key present" (e.g. for "the app is restarted with a key"). */
  setConfigured(configured: boolean): void;
  /** The scripted model for a task (created empty on first access). */
  model(task: LlmTask): ScriptedChatModel;
  /** Appends replies to a task's script and returns its model. */
  script(task: LlmTask, ...replies: ScriptedReply[]): ScriptedChatModel;
  /** The fake embeddings used for both purposes. */
  readonly embeddingModel: HashEmbeddings;
  /** Purposes requested from `embeddings()`, in order (asserts query vs document task types). */
  readonly embeddingRequests: EmbeddingPurpose[];
  /** Total chat calls over all tasks (asserts "no model is called"). */
  chatCallCount(): number;
}

/**
 * Deterministic `ModelProvider` for tests: `ScriptedChatModel` per task (model name `fake-<task>`) and
 * `HashEmbeddings`. No network, ever.
 */
export function createFakeModelProvider(options: FakeModelProviderOptions = {}): FakeModelProvider {
  let configured = options.configured ?? true;
  const models = new Map<LlmTask, ScriptedChatModel>();
  const embeddingModel = options.embeddings ?? new HashEmbeddings();
  const embeddingRequests: EmbeddingPurpose[] = [];

  const model = (task: LlmTask): ScriptedChatModel => {
    let existing = models.get(task);
    if (!existing) {
      existing = new ScriptedChatModel({ model: `fake-${task}` });
      models.set(task, existing);
    }
    return existing;
  };

  for (const [task, value] of Object.entries(options.chat ?? {}) as [
    LlmTask,
    ScriptedChatModel | ScriptedReply[],
  ][]) {
    models.set(
      task,
      value instanceof ScriptedChatModel
        ? value
        : new ScriptedChatModel({ model: `fake-${task}`, responses: value }),
    );
  }

  return {
    get configured() {
      return configured;
    },
    setConfigured(value) {
      configured = value;
    },
    embeddingModelName: 'fake-embeddings',
    modelName: (task) => `fake-${task}`,
    chat(task) {
      if (!configured) throw new LlmNotConfiguredError(task);
      return model(task);
    },
    embeddings(purpose): EmbeddingsInterface {
      if (!configured) throw new LlmNotConfiguredError('embeddings');
      embeddingRequests.push(purpose);
      return embeddingModel;
    },
    model,
    script(task, ...replies) {
      return model(task).push(...replies);
    },
    embeddingModel,
    embeddingRequests,
    chatCallCount: () => [...models.values()].reduce((sum, m) => sum + m.calls.length, 0),
  };
}
