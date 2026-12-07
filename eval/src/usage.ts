/** Counts the tokens of every chat call per task and prices them. */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { UsageMetadata } from '@langchain/core/messages';
import type { ChatGeneration, LLMResult } from '@langchain/core/outputs';
import { type LlmTask, type ModelProvider, llm } from '@kb/core';

/**
 * USD per 1M tokens, paid tier, Standard. From Google's Gemini API pricing page, read 2026-12-07.
 * `gemini-3.8-flash` doubles on 2027-01-01. Thinking tokens are billed at the output price.
 */
export const PRICES_PER_MILLION: Record<string, { input: number; output: number }> = {
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
};

export interface TaskUsage {
  /** `judge` is the eval's own; every other task belongs to the system under test. */
  task: LlmTask;
  model: string;
  calls: number;
  inputTokens: number;
  /** The visible reply. */
  outputTokens: number;
  /** The model's thinking tokens: billed as output, on top of `outputTokens` (C20). */
  thinkingTokens: number;
}

class TokenCounter extends BaseCallbackHandler {
  name = 'kb_eval_tokens';
  override awaitHandlers = true;
  readonly usage: TaskUsage;

  constructor(usage: TaskUsage) {
    super();
    this.usage = usage;
  }

  override handleLLMEnd(output: LLMResult): void {
    this.usage.calls += 1;
    for (const generation of output.generations.flat()) {
      const message = (generation as Partial<ChatGeneration>).message as
        { usage_metadata?: UsageMetadata } | undefined;
      const usage = message?.usage_metadata;
      if (!usage) continue;
      // Same split as the traces: `output_tokens` leaves out Gemini's thinking, the total has it.
      const read = llm.readUsage(usage);
      this.usage.inputTokens += read.inputTokens;
      this.usage.outputTokens += read.outputTokens;
      this.usage.thinkingTokens += read.thinkingTokens;
    }
  }
}

/** Wraps a provider so that every chat model it hands out reports its tokens here. */
export function meterModels(models: ModelProvider): {
  models: ModelProvider;
  usage: () => TaskUsage[];
} {
  const byTask: TaskUsage[] = [];
  // The provider hands out one instance per task, so each instance gets one counter.
  const metered = new WeakSet<BaseChatModel>();

  return {
    usage: () => byTask.filter((u) => u.calls > 0),
    models: {
      get configured() {
        return models.configured;
      },
      embeddingModelName: models.embeddingModelName,
      modelName: (task) => models.modelName(task),
      embeddings: (purpose) => models.embeddings(purpose),
      chat(task) {
        const chat = models.chat(task);
        if (!metered.has(chat)) {
          metered.add(chat);
          const model = models.modelName(task);
          const usage = {
            task,
            model,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            thinkingTokens: 0,
          };
          byTask.push(usage);
          chat.callbacks = [new TokenCounter(usage)];
        }
        return chat;
      },
    },
  };
}

export interface Cost {
  /** Null when a used model has no price: a partial sum would understate the cost. */
  usd: number | null;
  unpriced: string[];
}

/** Prices input, and the reply plus thinking as billed output (Gemini bills thinking as output). */
export function estimateCost(usage: readonly TaskUsage[]): Cost {
  let usd = 0;
  const unpriced: string[] = [];
  for (const { model, inputTokens, outputTokens, thinkingTokens } of usage) {
    const price = PRICES_PER_MILLION[model];
    if (!price) unpriced.push(model);
    else {
      usd +=
        (inputTokens * price.input + (outputTokens + thinkingTokens) * price.output) / 1_000_000;
    }
  }
  return { usd: unpriced.length > 0 ? null : usd, unpriced: [...new Set(unpriced)] };
}
