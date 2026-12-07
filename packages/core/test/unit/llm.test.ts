import { parseConfig } from '@kb/shared';
import type { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { LlmNotConfiguredError } from '../../src/errors.ts';
import {
  LLM_TASKS,
  createModelProvider,
  estimateTokens,
  geminiRetryDelayMs,
  isRetryableLlmError,
  MAX_RETRY_AFTER_MS,
  modelForTask,
  onFailedLlmAttempt,
  retryAfterHeaderMs,
  retryAfterMsHeaderMs,
  retryHintMs,
  temperatureForTask,
  type LlmTask,
} from '../../src/llm/index.ts';
import { ThrowingGoogleEmbeddings } from '../../src/llm/provider.ts';
import { TraceRecorder } from '../../src/trace/index.ts';
import {
  HashEmbeddings,
  ScriptedChatModel,
  createFakeModelProvider,
  fixedClock,
  hashEmbedding,
} from '../../src/testing/index.ts';

function cosine(a: number[], b: number[]): number {
  return a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);
}

describe('model factory', () => {
  it('maps every task to a configured model (D4)', () => {
    const config = parseConfig({});
    expect(modelForTask(config, 'answer')).toBe(config.MODEL_ANSWER);
    expect(modelForTask(config, 'rewrite')).toBe(config.MODEL_SCREEN);
    expect(modelForTask(config, 'screen')).toBe(config.MODEL_SCREEN);
    expect(modelForTask(config, 'draft')).toBe(config.MODEL_DRAFT);
    expect(modelForTask(config, 'judge')).toBe(config.MODEL_JUDGE);
    for (const task of LLM_TASKS) expect(modelForTask(config, task)).toMatch(/^gemini-/);
  });

  it('boots without a key and throws LlmNotConfiguredError only when a model is requested', () => {
    const provider = createModelProvider(parseConfig({}));
    expect(provider.configured).toBe(false);
    expect(provider.modelName('answer')).toBe('gemini-3.8-flash');
    expect(() => provider.chat('answer')).toThrow(LlmNotConfiguredError);
    expect(() => provider.embeddings('query')).toThrow(LlmNotConfiguredError);
  });

  it('builds cached Gemini models when a key is set (no network call)', () => {
    const provider = createModelProvider(parseConfig({ GOOGLE_API_KEY: 'test-key-not-real' }));
    expect(provider.configured).toBe(true);
    const chat = provider.chat('draft');
    expect(provider.chat('draft')).toBe(chat);
    expect(provider.embeddings('query')).not.toBe(provider.embeddings('document'));
  });

  it('passes no temperature when unset, so the provider default applies (C11)', () => {
    const provider = createModelProvider(parseConfig({ GOOGLE_API_KEY: 'test-key-not-real' }));
    for (const task of LLM_TASKS) {
      expect((provider.chat(task) as ChatGoogleGenerativeAI).temperature).toBeUndefined();
    }
  });

  it("passes each task its model variable's temperature when set (C11)", () => {
    const config = parseConfig({
      GOOGLE_API_KEY: 'test-key-not-real',
      MODEL_SCREEN_TEMPERATURE: '0.2',
      MODEL_DRAFT_TEMPERATURE: '1.5',
    });
    expect(temperatureForTask(config, 'rewrite')).toBe(0.2);
    expect(temperatureForTask(config, 'answer')).toBeUndefined();
    const provider = createModelProvider(config);
    const temperature = (task: LlmTask) =>
      (provider.chat(task) as ChatGoogleGenerativeAI).temperature;
    expect(temperature('screen')).toBe(0.2);
    expect(temperature('compliance')).toBe(0.2);
    expect(temperature('draft')).toBe(1.5);
    expect(temperature('lesson')).toBe(1.5);
    expect(temperature('answer')).toBeUndefined();
    expect(temperature('judge')).toBeUndefined();
  });

  it('rejects a temperature outside 0–2', () => {
    expect(() => parseConfig({ MODEL_ANSWER_TEMPERATURE: '2.5' })).toThrow(
      /MODEL_ANSWER_TEMPERATURE/,
    );
  });
});

describe('retry policy', () => {
  afterEach(() => vi.useRealTimers());

  /** The same status in the shapes SDKs use: `status` (Anthropic/OpenAI), string, `statusCode`, `response.status`. */
  const shapes = (status: number) => [
    Object.assign(new Error('boom'), { status }),
    Object.assign(new Error('boom'), { status: String(status) }),
    Object.assign(new Error('boom'), { statusCode: status }),
    Object.assign(new Error('boom'), { response: { status } }),
  ];
  const retries = (error: Error) => expect(() => onFailedLlmAttempt(error)).not.toThrow();
  const stops = (error: Error) => expect(() => onFailedLlmAttempt(error)).toThrow(error);
  const withHeaders = (headers: unknown, status = 429) =>
    Object.assign(new Error('rate limited'), { status, headers });

  it.each([408, 409, 429, 500, 502, 503, 504, 529])('retries %i', (status) => {
    for (const error of shapes(status)) retries(error);
  });

  it.each([400, 401, 403, 404, 413, 422])('stops on %i', (status) => {
    for (const error of shapes(status)) stops(error);
  });

  it('isRetryableLlmError shares the classification (for jobs)', () => {
    expect(isRetryableLlmError(new Error('fetch failed'))).toBe(true);
    expect(isRetryableLlmError(shapes(429)[0])).toBe(true);
    expect(isRetryableLlmError(shapes(503)[0])).toBe(true);
    expect(isRetryableLlmError(shapes(401)[0])).toBe(false);
    expect(isRetryableLlmError(new Error('[400 Bad Request] API key not valid'))).toBe(false);
    // A hint over the limit stops the call-level retry, but a later job retry can still succeed.
    expect(isRetryableLlmError(withHeaders({ 'retry-after': '3600' }))).toBe(true);
  });

  it('retries network errors without a status, stops on aborts', () => {
    retries(new Error('fetch failed'));
    stops(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
    stops(new Error('AbortError: cancelled'));
  });

  it('reads the status from a Gemini error message', () => {
    retries(new Error('[GoogleGenerativeAI Error]: [503 Service Unavailable] overloaded'));
    stops(new Error('[GoogleGenerativeAI Error]: [400 Bad Request] API key not valid'));
  });

  it('reads retry-after in seconds from plain, Headers and response.headers shapes', () => {
    expect(retryAfterHeaderMs(withHeaders({ 'retry-after': '5' }))).toBe(5000);
    expect(retryAfterHeaderMs(withHeaders({ 'Retry-After': 2.5 }))).toBe(2500);
    expect(retryAfterHeaderMs(withHeaders(new Headers({ 'Retry-After': '7' })))).toBe(7000);
    const nested = Object.assign(new Error('x'), { response: { headers: { 'retry-after': '3' } } });
    expect(retryAfterHeaderMs(nested)).toBe(3000);
    expect(retryAfterHeaderMs(new Error('no headers'))).toBeUndefined();
  });

  it('reads retry-after as an HTTP date', () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
    const header = { 'retry-after': 'Mon, 07 Dec 2026 12:00:30 GMT' };
    expect(retryAfterHeaderMs(withHeaders(header))).toBe(30_000);
    const past = { 'retry-after': 'Mon, 07 Dec 2026 11:00:00 GMT' };
    expect(retryAfterHeaderMs(withHeaders(past))).toBe(0);
  });

  it('reads retry-after-ms', () => {
    expect(retryAfterMsHeaderMs(withHeaders({ 'retry-after-ms': '1500' }))).toBe(1500);
    expect(retryAfterMsHeaderMs(withHeaders(new Headers({ 'retry-after-ms': '250' })))).toBe(250);
  });

  it("reads Gemini's hint from the message and from errorDetails", () => {
    const message = new Error('[429 Too Many Requests] Quota exceeded. Please retry in 7.2s.');
    expect(geminiRetryDelayMs(message)).toBe(7200);
    const details = Object.assign(new Error('[429 Too Many Requests] Quota exceeded'), {
      errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '23s' }],
    });
    expect(geminiRetryDelayMs(details)).toBe(23_000);
  });

  it('waits at least the longest hint, on any retryable status', () => {
    const error = withHeaders({ 'retry-after': '2', 'retry-after-ms': '4500' }, 503);
    expect(retryHintMs(error)).toBe(4500);
    retries(error);
    expect((error as { retryAfterMs?: number }).retryAfterMs).toBe(4500);

    const gemini = new Error('[429 Too Many Requests] Please retry in 7.2s.');
    retries(gemini);
    expect((gemini as { retryAfterMs?: number }).retryAfterMs).toBe(7200);
  });

  it('stops when a hint is longer than MAX_RETRY_AFTER_MS', () => {
    const seconds = String(MAX_RETRY_AFTER_MS / 1000 + 1);
    stops(withHeaders({ 'retry-after': seconds }, 503));
    stops(withHeaders({ 'retry-after-ms': String(MAX_RETRY_AFTER_MS + 1) }));
    stops(Object.assign(new Error('Please retry in 3600s'), { status: 429 }));
    retries(withHeaders({ 'retry-after': String(MAX_RETRY_AFTER_MS / 1000) }));
  });
});

describe('Gemini document embeddings', () => {
  const config = parseConfig({ GOOGLE_API_KEY: 'test-key-not-real' });

  it('keep the document task type and 768 dims', () => {
    const embeddings = createModelProvider(config).embeddings('document');
    expect(embeddings).toBeInstanceOf(ThrowingGoogleEmbeddings);
    expect(embeddings).toMatchObject({
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality: 768,
    });
  });

  it('throw the provider error from embedDocuments, through the retry classifier', async () => {
    const rejected = Object.assign(new Error('[400 Bad Request] API key not valid'), {
      status: 400,
    });
    class StubbedEmbeddings extends ThrowingGoogleEmbeddings {
      requests = 0;
      protected override _embedQueryContent(text: string): Promise<number[]> {
        this.requests += 1;
        return text === 'bad' ? Promise.reject(rejected) : Promise.resolve([1, 2, 3]);
      }
    }
    const embeddings = new StubbedEmbeddings({
      apiKey: 'test-key-not-real',
      maxRetries: 4,
      onFailedAttempt: onFailedLlmAttempt,
    });
    expect(await embeddings.embedDocuments(['a', 'b'])).toEqual([
      [1, 2, 3],
      [1, 2, 3],
    ]);
    embeddings.requests = 0;
    await expect(embeddings.embedDocuments(['a', 'bad'])).rejects.toBe(rejected);
    expect(embeddings.requests).toBe(2); // one attempt: a 400 is not retried
  });
});

describe('fake models', () => {
  it('scripts structured output through withStructuredOutput, and the trace captures usage', async () => {
    const model = new ScriptedChatModel({
      model: 'fake-grade',
      responses: [{ relevant: ['kb-024'] }],
    });
    const trace = new TraceRecorder({ clock: fixedClock() });
    const schema = z.object({ relevant: z.array(z.string()) });
    const result = await trace.step('grade', (step) =>
      model.withStructuredOutput(schema).invoke('Which sources are relevant?', step.config),
    );
    expect(result).toEqual({ relevant: ['kb-024'] });
    expect(model.calls).toHaveLength(1);
    const [step] = trace.toJSON();
    expect(step).toMatchObject({
      name: 'grade',
      startedAt: '2026-12-07T12:00:00.000Z',
      model: 'fake-grade',
      output: { relevant: ['kb-024'] },
    });
    expect(step?.inputTokens).toBeGreaterThan(0);
    expect(step?.outputTokens).toBeGreaterThan(0);
  });

  it('supports includeRaw, plain text replies, reply functions and scripted errors', async () => {
    const model = new ScriptedChatModel({
      responses: [
        { answer: 'yes' },
        'plain text',
        (messages) => `echo: ${messages.at(-1)?.text ?? ''}`,
        new Error('rate limited'),
      ],
    });
    const raw = await model
      .withStructuredOutput(z.object({ answer: z.string() }), { includeRaw: true })
      .invoke('q');
    expect(raw.parsed).toEqual({ answer: 'yes' });
    expect((await model.invoke('q')).content).toBe('plain text');
    expect((await model.invoke('hello')).content).toBe('echo: hello');
    await expect(model.invoke('q')).rejects.toThrow('rate limited');
    await expect(model.invoke('q')).rejects.toThrow(/no scripted reply left/);
  });

  it('fake provider counts calls and reports not configured like the real one', async () => {
    const provider = createFakeModelProvider({ chat: { answer: ['42'] } });
    expect((await provider.chat('answer').invoke('q')).content).toBe('42');
    expect(provider.chatCallCount()).toBe(1);
    provider.setConfigured(false);
    expect(() => provider.chat('answer')).toThrow(LlmNotConfiguredError);
  });

  it('hash embeddings are stable, 768-dim, normalized, and similar texts are closer', async () => {
    const embeddings = new HashEmbeddings();
    const a = await embeddings.embedQuery('Standard plan automation actions per month');
    expect(a).toHaveLength(768);
    expect(a).toEqual(hashEmbedding('Standard plan automation actions per month'));
    expect(cosine(a, a)).toBeCloseTo(1);
    const similar = hashEmbedding('How many automation actions does the Standard plan include?');
    const unrelated = hashEmbedding('Deleted boards stay in the trash for thirty days');
    expect(cosine(a, similar)).toBeGreaterThan(cosine(a, unrelated));
    embeddings.failing = true;
    await expect(embeddings.embedDocuments(['x'])).rejects.toThrow(/failing/);
  });
});

describe('estimateTokens', () => {
  it('approximates 4 characters per token', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
  });
});
