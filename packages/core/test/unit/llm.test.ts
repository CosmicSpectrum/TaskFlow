import { parseConfig } from '@kb/shared';
import type { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { LlmNotConfiguredError } from '../../src/errors.ts';
import {
  LLM_TASKS,
  TASK_THINKING_DEFAULTS,
  createModelProvider,
  estimateTokens,
  geminiRetryDelayMs,
  geminiThinkingConfig,
  invokeWithTimeout,
  isRetryableLlmError,
  MAX_RETRY_AFTER_MS,
  modelForTask,
  onFailedLlmAttempt,
  readUsage,
  retryAfterHeaderMs,
  retryAfterMsHeaderMs,
  retryHintMs,
  temperatureForTask,
  thinkingLevelForTask,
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
    // Rewrite resolves follow-ups: flash-lite kept them unchanged, so it runs on the answer model (C21).
    expect(modelForTask(config, 'rewrite')).toBe(config.MODEL_ANSWER);
    // Grade and verify are short judgements: flash-lite since live run 1 (C20).
    expect(modelForTask(config, 'grade')).toBe(config.MODEL_SCREEN);
    expect(modelForTask(config, 'verify')).toBe(config.MODEL_SCREEN);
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
    expect(temperatureForTask(config, 'grade')).toBe(0.2);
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

describe('thinking level per task (C20)', () => {
  const thinking = (env: Record<string, string>, task: LlmTask) =>
    (
      createModelProvider(parseConfig({ GOOGLE_API_KEY: 'test-key-not-real', ...env })).chat(
        task,
      ) as ChatGoogleGenerativeAI
    ).thinkingConfig;

  afterEach(() => vi.unstubAllGlobals());

  it('defaults: minimal for short judgements, low for answer, rewrite and normalize, the provider default for the rest', () => {
    const config = parseConfig({});
    for (const task of ['grade', 'verify', 'screen', 'compliance'] as const) {
      expect(thinkingLevelForTask(config, task)).toBe('minimal');
    }
    expect(thinkingLevelForTask(config, 'normalize')).toBe('low');
    expect(thinkingLevelForTask(config, 'answer')).toBe('low');
    expect(thinkingLevelForTask(config, 'rewrite')).toBe('low');
    for (const task of ['plan', 'draft', 'lesson', 'judge'] as const) {
      expect(thinkingLevelForTask(config, task)).toBe('default');
    }
    expect(Object.keys(TASK_THINKING_DEFAULTS).sort()).toEqual([...LLM_TASKS].sort());
  });

  it('sends a thinking level to Gemini 3+ and nothing for `default`', () => {
    expect(thinking({}, 'grade')).toEqual({ thinkingLevel: 'MINIMAL' });
    expect(thinking({}, 'normalize')).toEqual({ thinkingLevel: 'LOW' });
    expect(thinking({}, 'answer')).toEqual({ thinkingLevel: 'LOW' });
    expect(thinking({ THINKING_LEVEL_ANSWER: 'default' }, 'answer')).toBeUndefined();
    expect(thinking({}, 'draft')).toBeUndefined();
  });

  it('is overridable per task through THINKING_LEVEL_<TASK>', () => {
    expect(thinking({ THINKING_LEVEL_GRADE: 'default' }, 'grade')).toBeUndefined();
    expect(thinking({ THINKING_LEVEL_DRAFT: 'high' }, 'draft')).toEqual({ thinkingLevel: 'HIGH' });
    // Per task, not per model: screen shares grade's model but keeps its own level.
    expect(thinking({ THINKING_LEVEL_GRADE: 'medium' }, 'screen')).toEqual({
      thinkingLevel: 'MINIMAL',
    });
    expect(() => parseConfig({ THINKING_LEVEL_GRADE: 'none' })).toThrow(/THINKING_LEVEL_GRADE/);
  });

  it('gives Gemini 2.x a thinking budget instead (Pro models cannot turn thinking off)', () => {
    expect(geminiThinkingConfig('gemini-2.5-flash-lite', 'minimal')).toEqual({ thinkingBudget: 0 });
    expect(geminiThinkingConfig('gemini-2.5-pro', 'minimal')).toEqual({ thinkingBudget: 128 });
    expect(geminiThinkingConfig('models/gemini-2.0-flash', 'low')).toEqual({
      thinkingBudget: 1024,
    });
    expect(geminiThinkingConfig('gemini-3.5-flash-lite', 'medium')).toEqual({
      thinkingLevel: 'MEDIUM',
    });
    expect(geminiThinkingConfig('gemini-2.5-pro', 'default')).toBeUndefined();
  });

  it('puts the level in the request and records thinking tokens from the reply (fetch stubbed)', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return Promise.resolve(
          Response.json({
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'ok' }] },
                finishReason: 'STOP',
                index: 0,
              },
            ],
            // Gemini counts thinking apart from the reply; LangChain only keeps it in the total.
            usageMetadata: {
              promptTokenCount: 10,
              candidatesTokenCount: 3,
              thoughtsTokenCount: 40,
              totalTokenCount: 53,
            },
          }),
        );
      }),
    );
    const provider = createModelProvider(parseConfig({ GOOGLE_API_KEY: 'test-key-not-real' }));
    const trace = new TraceRecorder({ clock: fixedClock() });
    await trace.step('grade', (step) => provider.chat('grade').invoke('Relevant?', step.config));

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: 'MINIMAL' } },
    });
    expect(trace.toJSON()[0]).toMatchObject({
      model: 'gemini-3.5-flash-lite',
      inputTokens: 10,
      outputTokens: 3,
      thinkingTokens: 40,
    });
    expect(trace.totalUsage).toEqual({ inputTokens: 10, outputTokens: 3, thinkingTokens: 40 });
  });
});

describe('readUsage', () => {
  it('splits thinking from the visible reply, whichever way the provider reports it', () => {
    // @langchain/google-genai: thinking only in the total.
    expect(readUsage({ input_tokens: 10, output_tokens: 3, total_tokens: 53 })).toEqual({
      inputTokens: 10,
      outputTokens: 3,
      thinkingTokens: 40,
    });
    // Reasoning inside output_tokens, broken out in output_token_details.
    expect(
      readUsage({
        input_tokens: 10,
        output_tokens: 43,
        total_tokens: 53,
        output_token_details: { reasoning: 40 },
      }),
    ).toEqual({ inputTokens: 10, outputTokens: 3, thinkingTokens: 40 });
    expect(readUsage({ input_tokens: 10, output_tokens: 3, total_tokens: 13 })).toEqual({
      inputTokens: 10,
      outputTokens: 3,
      thinkingTokens: 0,
    });
  });
});

describe('judge timeout (C20)', () => {
  const Verdict = z.object({ supported: z.boolean() });
  /** A reply that never comes: the model hangs. */
  const hang = () => new Promise<never>(() => undefined);

  it('retries once when the call times out', async () => {
    const model = new ScriptedChatModel({ responses: [hang, { supported: true }] });
    await expect(
      invokeWithTimeout(model.withStructuredOutput(Verdict), 'Supported?', {}, 30),
    ).resolves.toEqual({ supported: true });
    expect(model.calls).toHaveLength(2);
  });

  it('fails as before when the retry times out too', async () => {
    const model = new ScriptedChatModel({ responses: [hang, hang, { supported: true }] });
    await expect(
      invokeWithTimeout(model.withStructuredOutput(Verdict), 'Supported?', {}, 30),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(model.calls).toHaveLength(2);
  });

  it('does not retry other errors or a caller abort', async () => {
    const failing = new ScriptedChatModel({
      responses: [new Error('bad request'), { supported: true }],
    });
    await expect(
      invokeWithTimeout(failing.withStructuredOutput(Verdict), 'Supported?', {}, 30),
    ).rejects.toThrow('bad request');
    expect(failing.calls).toHaveLength(1);

    const aborted = new ScriptedChatModel({ responses: [hang, { supported: true }] });
    const controller = new AbortController();
    const call = invokeWithTimeout(
      aborted.withStructuredOutput(Verdict),
      'Supported?',
      { signal: controller.signal },
      10_000,
    );
    controller.abort();
    await expect(call).rejects.toThrow();
    expect(aborted.calls.length).toBeLessThanOrEqual(1);
  });

  it('records thinking tokens from the fake like Gemini reports them', async () => {
    const model = new ScriptedChatModel({ responses: [{ supported: true }], thinkingTokens: 25 });
    const trace = new TraceRecorder({ clock: fixedClock() });
    await trace.step('verify:judge', (step) =>
      invokeWithTimeout(model.withStructuredOutput(Verdict), 'Supported?', step.config),
    );
    expect(trace.toJSON()[0]?.thinkingTokens).toBe(25);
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
