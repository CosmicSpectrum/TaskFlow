/**
 * Retry policy for provider calls (D4: simple exponential backoff with jitter on transient errors).
 *
 * We use LangChain's built-in `AsyncCaller` (every model and embeddings class has one): it retries
 * through p-retry with exponential backoff (1 s, 2 s, 4 s, … ) and `randomize: true` (each delay is
 * multiplied by a random factor in [1, 2), i.e. jitter). We only replace its `onFailedAttempt`
 * classifier with a provider-neutral one: it decides by HTTP status, and reads the standard
 * `retry-after` / `retry-after-ms` headers as well as Gemini's hint in the error body
 * ("Please retry in 23.4s" / `retryDelay`), which LangChain's default classifier does not understand.
 *
 * Job-level retries (pg-boss) sit on top of this for longer outages.
 */

/** Retries after the first attempt (so at most 5 calls; ~1+2+4+8 s × jitter of waiting). */
export const LLM_MAX_RETRIES = 4;

/** A provider-suggested wait longer than this is not worth blocking a request for: fail instead. */
export const MAX_RETRY_AFTER_MS = 60_000;

/** The fields provider SDKs put on their errors (Gemini, Anthropic, OpenAI, fetch-based clients). */
type ProviderError = Error & {
  status?: unknown;
  statusCode?: unknown;
  headers?: unknown;
  errorDetails?: unknown;
  response?: { status?: unknown; headers?: unknown };
  retryAfterMs?: number;
};

/** 4xx statuses that are transient: request timeout, conflict, rate limit. */
const RETRYABLE_4XX = new Set([408, 409, 429]);

function toStatus(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value);
  return undefined;
}

/** HTTP status of a provider error; undefined for network errors. */
function statusOf(error: ProviderError): number | undefined {
  const status =
    toStatus(error.status) ?? toStatus(error.statusCode) ?? toStatus(error.response?.status);
  if (status !== undefined) return status;
  // @google/generative-ai puts the status only in the message: "[429 Too Many Requests]".
  const match = /\[(\d{3}) [^\]]*\]/.exec(error.message);
  return match?.[1] ? Number(match[1]) : undefined;
}

/** A response header from a `Headers` instance or a plain object (any case), on the error or its `response`. */
function headerOf(error: ProviderError, name: string): string | undefined {
  for (const headers of [error.headers, error.response?.headers]) {
    if (typeof headers !== 'object' || headers === null) continue;
    const value =
      'get' in headers && typeof headers.get === 'function'
        ? (headers.get as (key: string) => unknown).call(headers, name)
        : Object.entries(headers as Record<string, unknown>).find(
            ([key]) => key.toLowerCase() === name,
          )?.[1];
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  }
  return undefined;
}

const NUMBER = /^\d+(\.\d+)?$/;

/** Standard `retry-after` header: seconds, or an HTTP date. */
export function retryAfterHeaderMs(error: ProviderError): number | undefined {
  const value = headerOf(error, 'retry-after');
  if (!value) return undefined;
  if (NUMBER.test(value)) return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/** Non-standard `retry-after-ms` header: milliseconds. */
export function retryAfterMsHeaderMs(error: ProviderError): number | undefined {
  const value = headerOf(error, 'retry-after-ms');
  return value && NUMBER.test(value) ? Math.ceil(Number(value)) : undefined;
}

/** Gemini's hint in the error body: "Please retry in 23.4s" or `"retryDelay":"23s"` in errorDetails. */
export function geminiRetryDelayMs(error: ProviderError): number | undefined {
  const text = `${error.message} ${JSON.stringify(error.errorDetails ?? null)}`;
  const match =
    /retry in (\d+(?:\.\d+)?)\s*s\b/i.exec(text) ??
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
  return match?.[1] ? Math.ceil(Number(match[1]) * 1000) : undefined;
}

/** The longest wait the provider asked for, in ms; undefined when it gave no hint. */
export function retryHintMs(error: ProviderError): number | undefined {
  const hints = [retryAfterHeaderMs, retryAfterMsHeaderMs, geminiRetryDelayMs]
    .map((read) => read(error))
    .filter((ms) => ms !== undefined);
  return hints.length > 0 ? Math.max(...hints) : undefined;
}

/**
 * Whether retrying a failed provider call can help (later, or right away):
 * - Yes: 408, 409, 429, every 5xx (incl. Anthropic's 529 "overloaded"), network errors (no status).
 * - No: every other 4xx (bad request, auth, not found, wrong model), and aborts.
 * Shared by the call-level classifier below and by jobs that decide whether to fail for a retry.
 */
export function isRetryableLlmError(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  if (error.name === 'AbortError' || error.message.startsWith('AbortError')) return false;
  const status = statusOf(error);
  return status === undefined || status < 400 || status >= 500 || RETRYABLE_4XX.has(status);
}

/**
 * `onFailedAttempt` for LangChain's AsyncCaller. Returning lets the caller retry (after its
 * exponential, jittered delay, or `retryAfterMs` if longer); throwing stops retrying.
 * Stops on errors that are not retryable (`isRetryableLlmError`). A retry hint (header or Gemini
 * body) becomes the minimum wait; a hint over a minute stops too.
 */
export function onFailedLlmAttempt(error: unknown): void {
  if (!isRetryableLlmError(error)) throw error;
  if (!(error instanceof Error)) return;
  const hintMs = retryHintMs(error);
  if (hintMs === undefined) return;
  if (hintMs > MAX_RETRY_AFTER_MS) throw error;
  (error as ProviderError).retryAfterMs = hintMs;
}
