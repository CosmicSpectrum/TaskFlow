import { describe, expect, it } from 'vitest';

import { JOBS, defaultSingletonKey, sqlFromParameterized } from '../../src/queue/index.ts';
import { InMemoryJobQueue, fixedClock } from '../../src/testing/index.ts';
import { TraceRecorder, truncateForTrace } from '../../src/trace/index.ts';

const CHANGE_ID = '6f1c2b4e-0d0a-4c39-9f1e-2a8c7f3b5d10';

describe('job definitions', () => {
  it('derives singleton keys per job', () => {
    expect(defaultSingletonKey('process-change', { changeId: CHANGE_ID })).toBe(
      `change:${CHANGE_ID}`,
    );
    expect(defaultSingletonKey('extract-lesson', { proposalId: CHANGE_ID, kind: 'edited' })).toBe(
      `lesson:${CHANGE_ID}:edited`,
    );
    expect(defaultSingletonKey('backfill-embeddings', {})).toBe('backfill-embeddings');
  });
});

describe('InMemoryJobQueue', () => {
  it('validates payloads, de-duplicates by singleton key and runs handlers on drain', async () => {
    const queue = new InMemoryJobQueue();
    await expect(queue.enqueue(JOBS.processChange, { changeId: 'not-a-uuid' })).rejects.toThrow();
    const first = await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID });
    expect(first).toEqual(expect.any(String));
    expect(await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID })).toBeNull();

    const seen: string[] = [];
    await queue.work(JOBS.processChange, async ({ changeId }) => {
      seen.push(changeId);
      await queue.enqueue(JOBS.backfillEmbeddings, {});
    });
    expect(await queue.drain()).toBe(1); // backfill has no handler: stays queued
    expect(seen).toEqual([CHANGE_ID]);
    expect(queue.jobsNamed(JOBS.processChange)[0]?.state).toBe('completed');
    expect(queue.jobsNamed(JOBS.backfillEmbeddings)[0]?.state).toBe('queued');
    // Completed jobs no longer block their singleton key.
    expect(await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID })).not.toBeNull();
  });

  it('can simulate an enqueue failure and records failed handlers', async () => {
    const queue = new InMemoryJobQueue();
    queue.failNextEnqueue();
    await expect(queue.enqueue(JOBS.pollFeed, {})).rejects.toThrow(/enqueue failed/);
    await queue.enqueue(JOBS.pollFeed, {});
    await queue.work(JOBS.pollFeed, () => Promise.reject(new Error('feed down')));
    await queue.drain();
    expect(queue.jobs[0]).toMatchObject({ state: 'failed', error: 'feed down' });
    await queue.schedule(JOBS.pollFeed, '* * * * *', {});
    expect(queue.schedules.get('poll-feed')?.cron).toBe('* * * * *');
  });

  it('retries a failing handler and flags only the final attempt as the last one', async () => {
    const queue = new InMemoryJobQueue({ retryLimit: 2 });
    const seen: { attempt: number; isLastAttempt: boolean }[] = [];
    await queue.work(JOBS.processChange, (_payload, { attempt, isLastAttempt }) => {
      seen.push({ attempt, isLastAttempt });
      return Promise.reject(new Error('model down'));
    });
    await queue.enqueue(JOBS.processChange, { changeId: CHANGE_ID });
    expect(await queue.drain()).toBe(3);
    expect(seen).toEqual([
      { attempt: 1, isLastAttempt: false },
      { attempt: 2, isLastAttempt: false },
      { attempt: 3, isLastAttempt: true },
    ]);
    expect(queue.jobs[0]).toMatchObject({ state: 'failed', attempts: 3, error: 'model down' });
  });
});

describe('sqlFromParameterized', () => {
  it('rejects references to missing values', () => {
    expect(() => sqlFromParameterized('SELECT $2', [1])).toThrow(/\$2/);
  });
});

describe('TraceRecorder', () => {
  it('records failing steps and rethrows', async () => {
    const trace = new TraceRecorder({ clock: fixedClock() });
    await expect(
      trace.step('retrieve', () => {
        throw new Error('db down');
      }),
    ).rejects.toThrow('db down');
    expect(trace.toJSON()).toEqual([
      expect.objectContaining({ name: 'retrieve', output: { error: 'db down' } }),
    ]);
  });

  it('maps and truncates outputs and keeps them JSON-serializable', async () => {
    const trace = new TraceRecorder({ maxOutputChars: 50 });
    await trace.step('retrieve', () => [{ id: 'a', when: new Date(0) }], {
      output: (rows) => rows.map((r) => r.id),
      model: 'none',
    });
    await trace.step('big', () => 'x'.repeat(500));
    const [mapped, big] = trace.toJSON();
    expect(mapped).toMatchObject({ output: ['a'], model: 'none' });
    expect(mapped).not.toHaveProperty('inputTokens');
    expect(String(big?.output)).toMatch(/…\[truncated \d+ chars\]$/);
    expect(truncateForTrace({ at: new Date(0), skip: undefined })).toEqual({
      at: '1970-01-01T00:00:00.000Z',
    });
    expect(JSON.parse(JSON.stringify(trace))).toHaveLength(2);
  });
});
