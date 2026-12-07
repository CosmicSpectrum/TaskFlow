/**
 * Retry policy for provider calls (D4: simple exponential backoff with jitter on 429/5xx).
 *
 * We use LangChain's built-in `AsyncCaller` (every model and embeddings class has one): it retries
 * through p-retry with exponential backoff (1 s, 2 s, 4 s, … ) and `randomize: true` (each delay is
 * multiplied by a random factor in [1, 2), i.e. jitter). We only replace its `onFailedAttempt`
 * classifier, because the default one gives up on a 429 that has no `Retry-After` header, and
 * Gemini's 429s carry the delay in the error body instead ("Please retry in 23.4s" / `retryDelay`).
 *
 * Job-level retries (pg-boss) sit on top of this for longer outages.
 */

/** Retries after the first attempt (so at most 5 calls; ~1+2+4+8 s × jitter of waiting). */
export const LLM_MAX_RETRIES = 4;

/** A provider-suggested wait longer than this is not worth blocking a request for: fail instead. */
export const MAX_RETRY_AFTER_MS = 60_000;

function statusOf(error: object): number | undefined {
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const value of [record.status, record.statusCode, record.response?.status]) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value);
  }
  // @google/generative-ai puts the status only in the message: "[429 Too Many Requests]".
  const message = (error as { message?: unknown }).message;
  if (typeof message === 'string') {
    const match = /\[(\d{3}) [^\]]*\]/.exec(message);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

/** Parses Gemini's retry hint ("Please retry in 23.4s", `"retryDelay":"23s"`) in milliseconds. */
export function parseRetryDelayMs(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const text = [
    (error as { message?: unknown }).message,
    JSON.stringify((error as { errorDetails?: unknown }).errorDetails ?? null),
  ]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
  const match =
    /retry in (\d+(?:\.\d+)?)\s*s\b/i.exec(text) ??
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
  return match?.[1] ? Math.ceil(Number(match[1]) * 1000) : undefined;
}

/**
 * `onFailedAttempt` for LangChain's AsyncCaller. Returning lets the caller retry (after its
 * exponential, jittered delay, or `retryAfterMs` if longer); throwing stops retrying.
 * - 429: retry, honouring the provider's hint; stop when the hint is longer than a minute.
 * - 5xx and network errors (no status): retry.
 * - Other 4xx (bad request, auth, not found): stop, retrying cannot help.
 * - Aborts: stop.
 */
export function onFailedLlmAttempt(error: unknown): void {
  if (!(error instanceof Error)) return;
  if (error.name === 'AbortError' || error.message.startsWith('AbortError')) throw error;
  const status = statusOf(error);
  if (status === 429) {
    const retryAfterMs = parseRetryDelayMs(error);
    if (retryAfterMs !== undefined) {
      if (retryAfterMs > MAX_RETRY_AFTER_MS) throw error;
      (error as { retryAfterMs?: number }).retryAfterMs = retryAfterMs;
    }
    return;
  }
  if (status !== undefined && status >= 400 && status < 500) throw error;
}
