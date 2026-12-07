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
  /** Set when the turn could not be evaluated (the system or the judge threw). */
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
  const notRun = (testCase: EvalCase, turn: Turn, run: number, error: string) => ({
    ...emptyResult(testCase, turn, run),
    error,
  });

  async function runTurn(
    sandbox: Sandbox,
    testCase: EvalCase,
    turn: Turn,
    run: number,
    conversationId?: string,
    earlierQuestions: string[] = [],
  ): Promise<TurnResult> {
    const result = emptyResult(testCase, turn, run);
    const started = performance.now();
    try {
      const answer = await sandbox.ask(turn.question, conversationId);
      result.latencyMs = Math.round(performance.now() - started);
      result.answer = answer;

      const versions = new Map(
        await Promise.all(
          answer.citations.map(
            async (c) => [c.versionId, await sandbox.getVersion(c.versionId)] as const,
          ),
        ),
      );
      result.failures = checkAnswer(turn.expect, answer, versions);
      result.judgement = await judge({
        question: turn.question,
        earlierQuestions,
        today: today(),
        expect: turn.expect,
        answer,
      });
      result.failures.push(...judgeFailures(result.judgement));
    } catch (error) {
      result.error = message(error);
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
          record(notRun(testCase, turn, run, 'the earlier turn got no answer'));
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
        record(notRun(testCase, testCase.after, run, reason));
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
