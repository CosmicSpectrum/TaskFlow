import { createFakeModelProvider } from '@kb/core/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { estimateCost, meterModels } from '../src/usage.ts';

describe('meterModels', () => {
  it('counts every call, including structured output, once per model', async () => {
    const fake = createFakeModelProvider({ chat: { judge: [{ ok: true }, 'plain'] } });
    const meter = meterModels(fake);

    await meter.models
      .chat('judge')
      .withStructuredOutput(z.object({ ok: z.boolean() }))
      .invoke('a question');
    await meter.models.chat('judge').invoke('another');

    const [usage] = meter.usage();
    expect(usage).toMatchObject({ model: 'fake-judge', calls: 2 });
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage?.outputTokens).toBeGreaterThan(0);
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
    model,
    calls: 1,
    inputTokens: 1_000_000,
    outputTokens: 100_000,
  });

  it('prices input and output per model', () => {
    const cost = estimateCost([usage('gemini-4-hydrogen'), usage('gemini-3.8-flash')]);
    expect(cost.usd).toBeCloseTo(1.5 + 0.75 + 0.75 + 0.375);
    expect(cost.unpriced).toEqual([]);
  });

  it('gives no total when a model has no price', () => {
    expect(estimateCost([usage('gemini-4-hydrogen'), usage('other')])).toEqual({
      usd: null,
      unpriced: ['other'],
    });
  });
});
