/**
 * `invokeStructuredModel`: one retry of an unusable reply (no tool call, or rejected by the schema),
 * no retry of other errors, and `UnusableModelOutputError` after the second unusable reply.
 */
import type { Db } from '@kb/db';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  UnusableModelOutputError,
  invokeStructuredModel,
} from '../../src/changes/structured-model-call.ts';
import { createFakeModelProvider, createTestDeps } from '../../src/testing/index.ts';

const Schema = z.object({ verdict: z.enum(['yes', 'no']) });

function depsReplying(...replies: (Record<string, unknown> | string | Error)[]) {
  const models = createFakeModelProvider({ chat: { screen: replies } });
  // No database is touched here.
  const deps = createTestDeps({ db: undefined as unknown as Db, models });
  const call = () =>
    invokeStructuredModel(deps, {
      task: 'screen',
      schema: Schema,
      outputName: 'screen',
      prompt: 'Is it affected?',
    });
  return { call, model: models.model('screen') };
}

describe('invokeStructuredModel', () => {
  it('returns the parsed reply after one call when it is usable', async () => {
    const { call, model } = depsReplying({ verdict: 'yes' });
    await expect(call()).resolves.toEqual({ verdict: 'yes' });
    expect(model.calls).toHaveLength(1);
  });

  it('retries once when the schema rejects the reply', async () => {
    const { call, model } = depsReplying({ verdict: 'maybe' }, { verdict: 'no' });
    await expect(call()).resolves.toEqual({ verdict: 'no' });
    expect(model.calls).toHaveLength(2);
  });

  it('retries once when the reply has no structured output at all', async () => {
    const { call, model } = depsReplying('Sure! Here it is.', { verdict: 'yes' });
    await expect(call()).resolves.toEqual({ verdict: 'yes' });
    expect(model.calls).toHaveLength(2);
  });

  it('throws UnusableModelOutputError after the second unusable reply', async () => {
    const { call, model } = depsReplying('no json', { verdict: 'maybe' }, { verdict: 'yes' });
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnusableModelOutputError);
    expect((error as Error).message).toMatch(/^The model's screen reply was unusable 2 times/);
    expect(model.calls).toHaveLength(2);
  });

  it('does not retry a provider error: it is thrown at once', async () => {
    const providerError = new Error('[500 Internal Server Error] backend down');
    const { call, model } = depsReplying(providerError, { verdict: 'yes' });
    await expect(call()).rejects.toBe(providerError);
    expect(model.calls).toHaveLength(1);
  });
});
