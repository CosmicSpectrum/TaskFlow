import { parseConfig } from '@kb/shared';
import type { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { LlmNotConfiguredError } from '../../src/errors.ts';
import {
  LLM_TASKS,
  createModelProvider,
  estimateTokens,
  modelForTask,
  onFailedLlmAttempt,
  parseRetryDelayMs,
  temperatureForTask,
  type LlmTask,
} from '../../src/llm/index.ts';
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
  const statusError = (status: number, message = 'boom') =>
    Object.assign(new Error(message), { status });

  it('retries 429 and 5xx and network errors, stops on other 4xx', () => {
    expect(() => onFailedLlmAttempt(statusError(429))).not.toThrow();
    expect(() => onFailedLlmAttempt(statusError(503))).not.toThrow();
    expect(() => onFailedLlmAttempt(new Error('fetch failed'))).not.toThrow();
    expect(() => onFailedLlmAttempt(statusError(400))).toThrow();
    expect(() => onFailedLlmAttempt(statusError(403))).toThrow();
  });

  it('reads the status from a Gemini error message and honours its retry hint', () => {
    const error = new Error(
      '[GoogleGenerativeAI Error]: Error fetching: [429 Too Many Requests] Quota exceeded. Please retry in 7.2s.',
    );
    expect(parseRetryDelayMs(error)).toBe(7200);
    onFailedLlmAttempt(error);
    expect((error as { retryAfterMs?: number }).retryAfterMs).toBe(7200);
  });

  it('gives up when the provider asks to wait more than a minute', () => {
    const error = Object.assign(new Error('Please retry in 3600s'), { status: 429 });
    expect(() => onFailedLlmAttempt(error)).toThrow();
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
