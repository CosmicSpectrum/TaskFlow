import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import {
  BaseChatModel,
  type BaseChatModelCallOptions,
  type BaseChatModelParams,
  type BindToolsInput,
  type LangSmithParams,
} from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type { Runnable } from '@langchain/core/runnables';

import { estimateTokens } from '../llm/tokens.ts';

/** A JSON object reply: returned as a tool call when structured output is requested. */
export type StructuredReply = Record<string, unknown>;

type ResolvedReply = string | StructuredReply | Error;

/**
 * One scripted reply: text, a structured object (for `withStructuredOutput`), an Error to throw, or a
 * function of the prompt messages (route replies by prompt content in graph tests). A function may
 * return a promise, e.g. one that never settles to simulate a model that hangs.
 */
export type ScriptedReply =
  | ResolvedReply
  | ((messages: BaseMessage[], callIndex: number) => ResolvedReply | Promise<ResolvedReply>);

export interface ScriptedChatModelFields extends BaseChatModelParams {
  /** Replies consumed in order, one per call. */
  responses?: ScriptedReply[];
  /** Keep answering with the last reply once the script is exhausted (default false: throw). */
  repeatLast?: boolean;
  /** Reported as `ls_model_name` (shows up in traces). Default `scripted`. */
  model?: string;
  /**
   * Thinking tokens reported per call, the way `@langchain/google-genai` reports Gemini's: inside
   * `total_tokens` only, not in `output_tokens`. Default 0.
   */
  thinkingTokens?: number;
}

export interface ScriptedChatModelCallOptions extends BaseChatModelCallOptions {
  tools?: BindToolsInput[];
}

function toolName(tool: BindToolsInput | undefined): string | undefined {
  if (!tool || typeof tool !== 'object') return undefined;
  const record = tool as { name?: unknown; function?: { name?: unknown } };
  if (typeof record.function?.name === 'string') return record.function.name;
  if (typeof record.name === 'string') return record.name;
  return undefined;
}

function messageText(message: BaseMessage): string {
  return typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
}

/**
 * Deterministic chat model for tests (no network). Replies are scripted; every call's messages are
 * recorded in `calls`. Supports `withStructuredOutput(zodSchema)` (incl. `includeRaw`): an object reply
 * becomes a tool call that LangChain parses, a string reply makes structured output fail like a real
 * model that ignored the schema. Reports approximate `usage_metadata` so traces have token counts.
 *
 * ```ts
 * const grader = new ScriptedChatModel({ responses: [{ relevant: ['kb-024'] }] });
 * const out = await grader.withStructuredOutput(GradeSchema).invoke('…');
 * expect(grader.calls).toHaveLength(1);
 * ```
 */
export class ScriptedChatModel extends BaseChatModel<ScriptedChatModelCallOptions> {
  static override lc_name() {
    return 'ScriptedChatModel';
  }

  /** Messages of every call, in order. */
  readonly calls: BaseMessage[][] = [];
  readonly modelName: string;
  readonly #responses: ScriptedReply[];
  readonly #repeatLast: boolean;
  readonly #thinkingTokens: number;
  #last: ScriptedReply | undefined;

  constructor(fields: ScriptedChatModelFields = {}) {
    super(fields);
    this.#responses = [...(fields.responses ?? [])];
    this.#repeatLast = fields.repeatLast ?? false;
    this.modelName = fields.model ?? 'scripted';
    this.#thinkingTokens = fields.thinkingTokens ?? 0;
  }

  _llmType(): string {
    return 'scripted';
  }

  /** Appends replies to the script. */
  push(...replies: ScriptedReply[]): this {
    this.#responses.push(...replies);
    return this;
  }

  /** Replies not consumed yet. */
  get remaining(): number {
    return this.#responses.length;
  }

  override getLsParams(options: this['ParsedCallOptions']): LangSmithParams {
    return {
      ...super.getLsParams(options),
      ls_provider: 'scripted',
      ls_model_name: this.modelName,
    };
  }

  override bindTools(
    tools: BindToolsInput[],
    kwargs?: Partial<ScriptedChatModelCallOptions>,
  ): Runnable<BaseLanguageModelInput, AIMessageChunk, ScriptedChatModelCallOptions> {
    return this.withConfig({ ...kwargs, tools });
  }

  async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
    _runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    const callIndex = this.calls.length;
    this.calls.push(messages);
    let reply = this.#responses.shift();
    if (reply === undefined) {
      if (!this.#repeatLast || this.#last === undefined) {
        throw new Error(
          `ScriptedChatModel(${this.modelName}): no scripted reply left for call #${callIndex + 1}`,
        );
      }
      reply = this.#last;
    }
    this.#last = reply;
    const resolved = typeof reply === 'function' ? await reply(messages, callIndex) : reply;
    if (resolved instanceof Error) throw resolved;

    const tool = toolName(options.tools?.[0]);
    const text = typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
    const inputTokens = messages.reduce((sum, m) => sum + estimateTokens(messageText(m)), 0);
    const outputTokens = estimateTokens(text);
    const asToolCall = tool !== undefined && typeof resolved !== 'string';
    // A chunk, like real providers return: LangChain's structured-output parser requires it.
    const message = new AIMessageChunk({
      content: asToolCall ? '' : text,
      tool_calls: asToolCall
        ? [{ name: tool, args: resolved, id: `call_${callIndex + 1}`, type: 'tool_call' as const }]
        : [],
      usage_metadata: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens + this.#thinkingTokens,
      },
    });
    await Promise.resolve();
    return { generations: [{ text, message }] };
  }
}
