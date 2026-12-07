/** Layer 3 of the judging (D12): a question passes only if every check of every turn passes. */
import type { CheckName } from './checks.ts';
import type { TurnResult } from './runner.ts';

export type Status = 'PASS' | 'FAIL' | 'ERROR';

export function turnStatus(turn: TurnResult): Status {
  if (turn.error !== null) return 'ERROR';
  return turn.failures.length === 0 ? 'PASS' : 'FAIL';
}

/** Failures that mean the user was told something false, invented or unsupported. */
const WRONG_ANSWER_CHECKS: ReadonlySet<CheckName> = new Set([
  'fact_contradicted',
  'forbidden_claim',
  'forbidden_token',
  'faithfulness',
  'quotes',
]);

/**
 * "A wrong answer is worse than no answer": answering what should have been declined, or saying
 * something wrong. Declining too much, omitting a fact or missing a citation fails the question but
 * is not a wrong answer.
 */
export function isWrongAnswer(turn: TurnResult): boolean {
  if (turn.error !== null || !turn.answer) return false;
  const answeredInsteadOfDeclining =
    turn.expect.outcome === 'declined' && turn.answer.outcome !== 'declined';
  return answeredInsteadOfDeclining || turn.failures.some((f) => WRONG_ANSWER_CHECKS.has(f.check));
}

/** A share such as 12 of 15; `value` is null when there is nothing to measure. */
export interface Rate {
  count: number;
  of: number;
  value: number | null;
}

const rate = (count: number, of: number): Rate => ({
  count,
  of,
  value: of === 0 ? null : count / of,
});

export interface QuestionStability {
  caseId: string;
  runs: number;
  passed: number;
  errors: number;
  /** Passed in some runs and not in others. */
  flaky: boolean;
}

export interface Summary {
  /** Questions × runs that could be evaluated, and those that could not. */
  evaluated: number;
  errors: number;
  passRate: Rate;
  wrongAnswerRate: Rate;
  /** Of the declines the system made, how many were expected. */
  declinePrecision: Rate;
  /** Of the expected declines, how many the system made. */
  declineRecall: Rate;
  /** Answers that should cite: required citations present, quotes verbatim, versions current. */
  citationAccuracy: Rate;
  averageLatencyMs: number | null;
  stability: QuestionStability[];
}

/** The turns of one question in one run. */
function questionRuns(turns: TurnResult[]): TurnResult[][] {
  const groups = new Map<string, TurnResult[]>();
  for (const turn of turns) {
    const key = `${turn.run}:${turn.caseId}`;
    groups.set(key, [...(groups.get(key) ?? []), turn]);
  }
  return [...groups.values()];
}

function questionStatus(turns: TurnResult[]): Status {
  const statuses = turns.map(turnStatus);
  if (statuses.includes('ERROR')) return 'ERROR';
  return statuses.includes('FAIL') ? 'FAIL' : 'PASS';
}

export const CITATION_CHECKS: ReadonlySet<CheckName> = new Set([
  'citations',
  'updated_version',
  'quotes',
]);

export function summarize(turns: TurnResult[]): Summary {
  const runs = questionRuns(turns);
  const evaluated = runs.filter((r) => questionStatus(r) !== 'ERROR');
  const done = turns.filter((t) => t.error === null);

  const declined = done.filter((t) => t.answer?.outcome === 'declined');
  const shouldDecline = done.filter((t) => t.expect.outcome === 'declined');
  const correctDeclines = declined.filter((t) => t.expect.outcome === 'declined').length;
  const shouldCite = done.filter((t) => t.expect.mustCite.length > 0);
  const citedWell = shouldCite.filter((t) => !t.failures.some((f) => CITATION_CHECKS.has(f.check)));

  const stability = [...new Set(turns.map((t) => t.caseId))].map((caseId) => {
    const statuses = runs.filter((r) => r[0]?.caseId === caseId).map(questionStatus);
    const passed = statuses.filter((s) => s === 'PASS').length;
    return {
      caseId,
      runs: statuses.length,
      passed,
      errors: statuses.filter((s) => s === 'ERROR').length,
      flaky: passed > 0 && passed < statuses.length,
    };
  });

  return {
    evaluated: evaluated.length,
    errors: runs.length - evaluated.length,
    passRate: rate(evaluated.filter((r) => questionStatus(r) === 'PASS').length, evaluated.length),
    wrongAnswerRate: rate(evaluated.filter((r) => r.some(isWrongAnswer)).length, evaluated.length),
    declinePrecision: rate(correctDeclines, declined.length),
    declineRecall: rate(correctDeclines, shouldDecline.length),
    citationAccuracy: rate(citedWell.length, shouldCite.length),
    averageLatencyMs:
      done.length === 0 ? null : done.reduce((sum, t) => sum + t.latencyMs, 0) / done.length,
    stability,
  };
}
