/** Runs the cases against a system, then checks and judges every answer. */
import type { AskResponse } from '@kb/shared';

import { type Failure, checkAnswer } from './checks.ts';
import { type Judge, type Judgement, judgeFailures } from './judge.ts';
import type { EvalCase, Turn } from './questions.ts';
import type { AppliedChanges, EvalSystem, Sandbox } from './system.ts';

export interface TurnResult {
  caseId: string;
  category: string;
  label: string;
  /** 1-based `--repeat` run. */
  run: number;
  question: string;
  expect: Turn['expect'];
  answer: AskResponse | null;
  judgement: Judgement | null;
  failures: Failure[];
  /**
   * Set when the eval itself could not judge the turn (`judge: …` or `harness: …`). A system that
   * throws is not this: it is a `system_error` failure.
   */
  error: string | null;
  latencyMs: number;
}

export interface ChangeLog extends AppliedChanges {
  caseId: string;
  run: number;
}

export interface RunOptions {
  cases: EvalCase[];
  system: EvalSystem;
  judge: Judge;
  today: () => Date;
  repeat?: number;
  concurrency?: number;
  onResult?: (result: TurnResult) => void;
}

export interface RunResult {
  turns: TurnResult[];
  changes: ChangeLog[];
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runEval(options: RunOptions): Promise<RunResult> {
  const { cases, system, judge, today, repeat = 1, concurrency = 1 } = options;
  const turns: TurnResult[] = [];
  const changes: ChangeLog[] = [];

  // Opened on first use and kept for every run: these questions never change the knowledge base.
  let shared: Promise<Sandbox> | undefined;
  const sharedSandbox = () => (shared ??= system.openSandbox());

  const emptyResult = (testCase: EvalCase, turn: Turn, run: number): TurnResult => ({
    caseId: testCase.id,
    category: testCase.category,
    label: turn.label,
    run,
    question: turn.question,
    expect: turn.expect,
    answer: null,
    judgement: null,
    failures: [],
    error: null,
    latencyMs: 0,
  });
  /** The system under test produced no answer: a failure of the system, not of the eval. */
  const crashed = (testCase: EvalCase, turn: Turn, run: number, detail: string): TurnResult => ({
    ...emptyResult(testCase, turn, run),
    failures: [{ check: 'system_error', detail }],
  });

  async function runTurn(
    sandbox: Sandbox,
    testCase: EvalCase,
    turn: Turn,
    run: number,
    conversationId?: string,
    earlierQuestions: string[] = [],
  ): Promise<TurnResult> {
    const started = performance.now();
    let answer: AskResponse;
    try {
      answer = await sandbox.ask(turn.question, conversationId);
    } catch (error) {
      return crashed(testCase, turn, run, message(error));
    }
    const result = emptyResult(testCase, turn, run);
    result.latencyMs = Math.round(performance.now() - started);
    result.answer = answer;

    let stage = 'harness';
    try {
      const versions = new Map(
        await Promise.all(
          answer.citations.map(
            async (c) => [c.versionId, await sandbox.getVersion(c.versionId)] as const,
          ),
        ),
      );
      result.failures = checkAnswer(turn.expect, answer, versions);
      stage = 'judge';
      result.judgement = await judge({
        question: turn.question,
        earlierQuestions,
        today: today(),
        expect: turn.expect,
        answer,
        versionTexts: new Map(
          [...versions].flatMap(([id, version]) => (version ? [[id, version.bodyMd]] : [])),
        ),
      });
      result.failures.push(...judgeFailures(result.judgement));
    } catch (error) {
      result.error = `${stage}: ${message(error)}`;
    }
    return result;
  }

  async function runCase(testCase: EvalCase, run: number): Promise<TurnResult[]> {
    const results: TurnResult[] = [];
    const record = (result: TurnResult) => {
      results.push(result);
      options.onResult?.(result);
    };

    if (testCase.kind === 'conversation') {
      const sandbox = await sharedSandbox();
      let conversationId: string | undefined;
      const asked: string[] = [];
      for (const [i, turn] of testCase.turns.entries()) {
        if (i > 0 && conversationId === undefined) {
          record(crashed(testCase, turn, run, 'not asked: the earlier turn got no answer'));
          continue;
        }
        const result = await runTurn(sandbox, testCase, turn, run, conversationId, [...asked]);
        record(result);
        conversationId = result.answer?.conversationId;
        asked.push(turn.question);
      }
      return results;
    }

    const sandbox = await system.openSandbox(testCase.id);
    try {
      record(await runTurn(sandbox, testCase, testCase.before, run));
      let applied: AppliedChanges;
      try {
        applied = await sandbox.applyChanges(testCase.changeIds);
      } catch (error) {
        const reason = `applying ${testCase.changeIds.join(', ')} failed: ${message(error)}`;
        record(crashed(testCase, testCase.after, run, reason));
        return results;
      }
      changes.push({ caseId: testCase.id, run, ...applied });
      record(await runTurn(sandbox, testCase, testCase.after, run));
      return results;
    } finally {
      await sandbox.close();
    }
  }

  try {
    // Runs are sequential so that two runs of a post-change question never share its database.
    for (let run = 1; run <= repeat; run++) {
      // Concurrent cases finish in any order: each fills its own slot, in question order.
      const slots: TurnResult[][] = cases.map(() => []);
      const queue = [...cases.entries()];
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const [index, testCase] = next;
          slots[index] = await runCase(testCase, run);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      turns.push(...slots.flat());
    }
  } finally {
    if (shared) await (await shared).close();
  }
  return { turns, changes };
}
