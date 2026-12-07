import type { Runnable, RunnableConfig } from '@langchain/core/runnables';

/**
 * Per-call timeout for the judge-style calls (`grade`, `verify`, `compliance`; C20): short inputs, a
 * small structured verdict, minimal thinking. A healthy call takes a few seconds; one that hangs
 * past this is abandoned and tried again once.
 */
export const JUDGE_TIMEOUT_MS = 20_000;

/** Extra attempts after a timeout (so at most two calls). */
export const JUDGE_TIMEOUT_RETRIES = 1;

/** The error LangChain throws when a call's `timeout` expires (the reason of `AbortSignal.timeout`). */
export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/**
 * Invokes a judge-style runnable with LangChain's per-call `timeout` (it becomes the call's abort
 * signal) and retries once when that timeout expires; any other error, or a second timeout, is
 * thrown as before. This sits on top of the call-level retry for API errors (`retry.ts`), which
 * never sees a timeout. A caller's own abort is not a timeout and is never retried.
 */
export async function invokeWithTimeout<Input, Output>(
  runnable: Runnable<Input, Output>,
  input: Input,
  config: RunnableConfig = {},
  timeoutMs: number = JUDGE_TIMEOUT_MS,
): Promise<Output> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runnable.invoke(input, { ...config, timeout: timeoutMs });
    } catch (error) {
      if (attempt >= JUDGE_TIMEOUT_RETRIES || !isTimeoutError(error)) throw error;
    }
  }
}
