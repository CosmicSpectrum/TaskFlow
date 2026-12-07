/**
 * The one way the change graph and the learning loop call a model for structured output.
 *
 * A reply that cannot be parsed into the schema (not JSON, truncated, no tool call, or rejected by
 * zod) is retried once, for that call only, with LangChain's `.withRetry()`. Provider errors (rate
 * limits, 5xx, network) are not retried here: the model's own `AsyncCaller` already retried them
 * (see `llm/retry.ts`), so they are thrown at once and the job's retry handles longer outages.
 *
 * If the second reply is unusable too, `UnusableModelOutputError` is thrown and the caller handles it
 * locally (a draft is dropped, a change fails cleanly), so one bad reply never reruns the whole job.
 */
import type { RunnableConfig } from '@langchain/core/runnables';
import { OutputParserException } from '@langchain/core/output_parsers';
import { RunnableLambda } from '@langchain/core/runnables';
import { z } from 'zod';

import type { CoreDeps } from '../deps.ts';
import type { LlmTask } from '../llm/tasks.ts';

/** Model calls per structured request: the first one, plus one retry after an unusable reply. */
const STRUCTURED_CALL_ATTEMPTS = 2;

/** The model's reply was unusable on every attempt. */
export class UnusableModelOutputError extends Error {
  readonly outputName: string;

  constructor(outputName: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `The model's ${outputName} reply was unusable ${STRUCTURED_CALL_ATTEMPTS} times: ${reason}`,
      { cause },
    );
    this.name = 'UnusableModelOutputError';
    this.outputName = outputName;
  }
}

/** True for a reply that could not be turned into the schema, false for provider and other errors. */
function isUnusableReplyError(error: unknown): boolean {
  if (error instanceof OutputParserException || error instanceof z.ZodError) return true;
  // LangChain's default structured output (used by some models) throws plain errors for these.
  return error instanceof Error && /^No tool calls? found/.test(error.message);
}

/**
 * Calls the task's model with `prompt` and returns its reply parsed by `schema`. The reply is always
 * validated by `schema` here too, because not every LangChain structured-output parser does.
 * `config` carries a trace step's callbacks, so token usage of both attempts is recorded.
 *
 * @throws UnusableModelOutputError when both replies are unusable.
 */
export async function invokeStructuredModel<T extends Record<string, unknown>>(
  deps: CoreDeps,
  request: {
    task: LlmTask;
    schema: z.ZodType<T>;
    /** Name of the output (the tool name the model sees), e.g. `normalize`. */
    outputName: string;
    prompt: string;
    config?: RunnableConfig;
  },
): Promise<T> {
  const { schema } = request;
  const callWithRetry = deps.models
    .chat(request.task)
    .withStructuredOutput(schema, { name: request.outputName })
    .pipe(RunnableLambda.from((reply: unknown) => schema.parse(reply)))
    .withRetry({
      stopAfterAttempt: STRUCTURED_CALL_ATTEMPTS,
      // Throwing here stops the retry: only an unusable reply is worth asking for again.
      onFailedAttempt: (error) => {
        if (!isUnusableReplyError(error)) throw error;
      },
    });
  try {
    return await callWithRetry.invoke(request.prompt, request.config);
  } catch (error) {
    if (isUnusableReplyError(error)) throw new UnusableModelOutputError(request.outputName, error);
    throw error;
  }
}
