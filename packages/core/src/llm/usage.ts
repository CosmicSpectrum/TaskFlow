import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { Serialized } from '@langchain/core/load/serializable';
import type { UsageMetadata } from '@langchain/core/messages';
import type { ChatGeneration, LLMResult } from '@langchain/core/outputs';

/** Token usage of one or more model calls. */
export interface TokenUsage {
  inputTokens: number;
  /** The visible reply. */
  outputTokens: number;
  /** The model's thinking (reasoning) tokens: billed as output, not part of `outputTokens`. */
  thinkingTokens: number;
}

/**
 * Reads one call's `usage_metadata` into `TokenUsage`, with thinking apart from the visible reply.
 *
 * `@langchain/google-genai` (2.3.8, `convertUsageMetadata`) maps Gemini's `promptTokenCount` to
 * `input_tokens`, `candidatesTokenCount` to `output_tokens` and `totalTokenCount` to `total_tokens`,
 * and drops `thoughtsTokenCount`: the thinking tokens are only inside the total. So thinking =
 * total − input − output. Providers that count reasoning inside `output_tokens` and report it in
 * `output_token_details.reasoning` instead (OpenAI, `@langchain/google-common`) are split the same way.
 */
export function readUsage(usage: UsageMetadata): TokenUsage {
  const outsideOutput = usage.total_tokens - usage.input_tokens - usage.output_tokens;
  if (outsideOutput > 0) {
    return {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      thinkingTokens: outsideOutput,
    };
  }
  const reasoning = Math.min(usage.output_token_details?.reasoning ?? 0, usage.output_tokens);
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens - reasoning,
    thinkingTokens: reasoning,
  };
}

/**
 * LangChain callback that sums `usage_metadata` (via `readUsage`, so thinking is counted apart) over
 * every chat-model call it sees and remembers the
 * model names (`ls_model_name`). Works through `withStructuredOutput`, retries and nested runnables,
 * because callbacks propagate. Handlers are awaited so the totals are complete when `invoke` returns.
 */
export class UsageCollector extends BaseCallbackHandler {
  name = 'kb_usage_collector';
  override awaitHandlers = true;

  inputTokens = 0;
  outputTokens = 0;
  thinkingTokens = 0;
  calls = 0;
  readonly models = new Set<string>();

  override handleChatModelStart(
    _llm: Serialized,
    _messages: unknown,
    _runId: string,
    _parentRunId?: string,
    _extraParams?: Record<string, unknown>,
    _tags?: string[],
    metadata?: Record<string, unknown>,
  ): void {
    const model = metadata?.ls_model_name;
    if (typeof model === 'string' && model !== '') this.models.add(model);
  }

  override handleLLMEnd(output: LLMResult): void {
    this.calls += 1;
    for (const generations of output.generations) {
      for (const generation of generations) {
        const message = (generation as Partial<ChatGeneration>).message as
          { usage_metadata?: UsageMetadata } | undefined;
        const usage = message?.usage_metadata;
        if (usage) {
          const read = readUsage(usage);
          this.inputTokens += read.inputTokens;
          this.outputTokens += read.outputTokens;
          this.thinkingTokens += read.thinkingTokens;
        }
      }
    }
  }

  get usage(): TokenUsage {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      thinkingTokens: this.thinkingTokens,
    };
  }
}
