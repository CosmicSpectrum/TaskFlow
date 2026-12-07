import { ScriptedChatModel, createFakeModelProvider } from '@kb/core/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { estimateCost, meterModels } from '../src/usage.ts';

describe('meterModels', () => {
  it('counts every call, including structured output, per task', async () => {
    const fake = createFakeModelProvider({ chat: { judge: [{ ok: true }, 'plain'] } });
    const meter = meterModels(fake);

    await meter.models
      .chat('judge')
      .withStructuredOutput(z.object({ ok: z.boolean() }))
      .invoke('a question');
    await meter.models.chat('judge').invoke('another');

    const [usage] = meter.usage();
    expect(usage).toMatchObject({ task: 'judge', model: 'fake-judge', calls: 2 });
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage?.outputTokens).toBeGreaterThan(0);
    expect(usage?.thinkingTokens).toBe(0);
  });

  it('counts thinking apart from the visible reply, as Gemini reports it', async () => {
    const fake = createFakeModelProvider({
      chat: {
        judge: new ScriptedChatModel({
          model: 'fake-judge',
          responses: ['ok'],
          thinkingTokens: 70,
        }),
      },
    });
    const meter = meterModels(fake);
    await meter.models.chat('judge').invoke('think first');
    expect(meter.usage()[0]?.thinkingTokens).toBe(70);
  });

  it('keeps the judge apart from the system even on the same model', async () => {
    const fake = createFakeModelProvider({ chat: { judge: ['a'], draft: ['b'] } });
    // As in the real config: drafting and judging both run on one model.
    const meter = meterModels({
      ...fake,
      modelName: () => 'gemini-4-hydrogen',
      chat: (task) => fake.chat(task),
    });

    await meter.models.chat('draft').invoke('write');
    await meter.models.chat('judge').invoke('grade');

    expect(meter.usage().map((u) => [u.task, u.model, u.calls])).toEqual([
      ['draft', 'gemini-4-hydrogen', 1],
      ['judge', 'gemini-4-hydrogen', 1],
    ]);
  });

  it('keeps the provider behaviour', () => {
    const meter = meterModels(createFakeModelProvider({ configured: false }));
    expect(meter.models.configured).toBe(false);
    expect(() => meter.models.chat('answer')).toThrow(/GOOGLE_API_KEY/);
    expect(meter.usage()).toEqual([]);
  });
});

describe('estimateCost', () => {
  const usage = (model: string) => ({
    task: 'draft' as const,
    model,
    calls: 1,
    inputTokens: 1_000_000,
    outputTokens: 40_000,
    thinkingTokens: 60_000,
  });

  it('prices input, and output plus thinking as billed output, per model', () => {
    const cost = estimateCost([usage('gemini-4-hydrogen'), usage('gemini-3.8-flash')]);
    expect(cost.usd).toBeCloseTo(1.5 + 0.75 + 0.75 + 0.375);
    expect(cost.unpriced).toEqual([]);
  });

  it('gives no total when a model has no price', () => {
    expect(estimateCost([usage('gemini-4-hydrogen'), usage('other'), usage('other')])).toEqual({
      usd: null,
      unpriced: ['other'],
    });
  });
});
