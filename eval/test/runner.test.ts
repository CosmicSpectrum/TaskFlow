import { describe, expect, it } from 'vitest';

import type { Judge } from '../src/judge.ts';
import type { EvalCase, Turn } from '../src/questions.ts';
import { type RunOptions, runEval } from '../src/runner.ts';
import type { EvalSystem } from '../src/system.ts';
import { VERSION, answer, expectation } from './helpers.ts';

const ask = (label: string, question = label): Turn => ({ label, question, expect: expectation() });

const followUp: EvalCase = {
  kind: 'conversation',
  id: 'q02',
  category: 'direct_fact',
  turns: [ask('q02.1', 'first'), ask('q02.2', 'second')],
};
const postChange: EvalCase = {
  kind: 'post_change',
  id: 'q14',
  category: 'post_change',
  changeIds: ['CHG-001', 'CHG-004'],
  before: ask('q14.before', 'limits?'),
  after: ask('q14.after', 'limits?'),
};

const passingJudge: Judge = () =>
  Promise.resolve({
    facts: [],
    forbidden: [],
    unsupportedClaims: [],
    looseCitations: [],
    unverifiedEvidence: [],
  });

/** Records what the runner does to each sandbox. */
function recordingSystem(failing: { ask?: string; apply?: boolean; read?: boolean } = {}) {
  const log: string[] = [];
  let conversations = 0;
  const system: EvalSystem = {
    openSandbox(name = 'shared') {
      log.push(`open ${name}`);
      return Promise.resolve({
        ask(question, conversationId) {
          log.push(`${name}: ask ${question} in ${conversationId ?? 'new'}`);
          if (question === failing.ask) return Promise.reject(new Error('model is down'));
          return Promise.resolve(
            answer({ conversationId: conversationId ?? `c${++conversations}` }),
          );
        },
        getVersion: () =>
          failing.read ? Promise.reject(new Error('db is down')) : Promise.resolve(VERSION),
        applyChanges(ids) {
          log.push(`${name}: apply ${ids.join('+')}`);
          if (failing.apply) return Promise.reject(new Error('graph failed'));
          return Promise.resolve({ changes: [], accepted: [], notAccepted: [] });
        },
        close() {
          log.push(`close ${name}`);
          return Promise.resolve();
        },
      });
    },
  };
  return { system, log };
}

const run = (system: EvalSystem, options: Partial<RunOptions> = {}) =>
  runEval({
    cases: [followUp, postChange],
    system,
    judge: passingJudge,
    today: () => new Date('2026-12-07T12:00:00.000Z'),
    ...options,
  });

describe('runEval', () => {
  it('keeps a follow-up in one conversation and isolates a post-change question', async () => {
    const { system, log } = recordingSystem();
    const { turns, changes } = await run(system);

    expect(log).toEqual([
      'open shared',
      'shared: ask first in new',
      'shared: ask second in c1',
      'open q14',
      'q14: ask limits? in new',
      'q14: apply CHG-001+CHG-004',
      'q14: ask limits? in new',
      'close q14',
      'close shared',
    ]);
    expect(turns.map((t) => t.label)).toEqual(['q02.1', 'q02.2', 'q14.before', 'q14.after']);
    expect(turns.every((t) => t.error === null && t.failures.length === 0)).toBe(true);
    expect(changes).toMatchObject([{ caseId: 'q14', run: 1 }]);
  });

  it('gives the judge the earlier questions of the conversation', async () => {
    const earlier: string[][] = [];
    await run(recordingSystem().system, {
      cases: [followUp],
      judge: (request) => {
        earlier.push([...request.earlierQuestions]);
        return passingJudge(request);
      },
    });
    expect(earlier).toEqual([[], ['first']]);
  });

  it('adds the code checks and the judge failures of a turn', async () => {
    const { turns } = await run(recordingSystem().system, {
      cases: [
        { ...followUp, turns: [{ ...ask('q'), expect: expectation({ mustCite: [['kb-001']] }) }] },
      ],
      judge: () =>
        Promise.resolve({
          facts: [{ fact: 'x', verdict: 'missing', evidence: '' }],
          forbidden: [],
          unsupportedClaims: [],
          looseCitations: [],
          unverifiedEvidence: [],
        }),
    });
    expect(turns[0]?.failures.map((f) => f.check)).toEqual(['citations', 'fact_missing']);
  });

  it('fails a turn the system crashes on, and the rest of its conversation', async () => {
    const { turns } = await run(recordingSystem({ ask: 'first' }).system, { cases: [followUp] });
    expect(turns.map((t) => t.error)).toEqual([null, null]);
    expect(turns.map((t) => t.failures)).toEqual([
      [{ check: 'system_error', detail: 'model is down' }],
      [{ check: 'system_error', detail: 'not asked: the earlier turn got no answer' }],
    ]);
  });

  it('fails the after question when the change cannot be applied, and closes', async () => {
    const { system, log } = recordingSystem({ apply: true });
    const { turns } = await run(system, { cases: [postChange] });
    expect(turns[1]?.failures).toEqual([
      { check: 'system_error', detail: 'applying CHG-001, CHG-004 failed: graph failed' },
    ]);
    expect(log.at(-1)).toBe('close q14');
  });

  it('records a failing judge as an error of the eval', async () => {
    const { turns } = await run(recordingSystem().system, {
      cases: [postChange],
      judge: () => Promise.reject(new Error('judge is down')),
    });
    expect(turns.map((t) => t.error)).toEqual(['judge: judge is down', 'judge: judge is down']);
  });

  it('records a failing read of a cited version as an error of the eval', async () => {
    const { turns } = await run(recordingSystem({ read: true }).system, { cases: [followUp] });
    expect(turns[0]?.error).toBe('harness: db is down');
  });

  it('repeats on a fresh database per post-change run and one shared seed', async () => {
    const { system, log } = recordingSystem();
    const { turns } = await run(system, { repeat: 3 });
    expect(turns).toHaveLength(12);
    expect(log.filter((l) => l === 'open q14')).toHaveLength(3);
    expect(log.filter((l) => l === 'open shared')).toHaveLength(1);
  });

  it('reports in question order when cases run concurrently', async () => {
    const { turns } = await run(recordingSystem().system, { concurrency: 4, repeat: 2 });
    const labels = ['q02.1', 'q02.2', 'q14.before', 'q14.after'];
    expect(turns.map((t) => t.label)).toEqual([...labels, ...labels]);
  });

  it('stops the run when a database cannot be set up', async () => {
    const system: EvalSystem = { openSandbox: () => Promise.reject(new Error('no database')) };
    await expect(run(system)).rejects.toThrow('no database');
  });
});
