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
  /** Runs the eval could not judge. */
  excluded: number;
  /** Passed in some runs and failed in others. */
  flaky: boolean;
}

export interface Summary {
  /** Questions × runs counted in the rates, and those left out because the eval could not judge. */
  evaluated: number;
  excluded: number;
  /** Answers the system failed to produce. They are failures and stay in the rates. */
  systemErrors: number;
  /** Answers the judge or the harness failed on. */
  evalErrors: number;
  passRate: Rate;
  wrongAnswerRate: Rate;
  /** Of the declines the system made, how many were expected. */
  declinePrecision: Rate;
  /** Of the expected declines, how many the system made. */
  declineRecall: Rate;
  /** Answers that should cite: required citations present, quotes verbatim, versions current. */
  citationAccuracy: Rate;
  /** Judged answers with no loose citation (a claim its quote's passage states but the quote doesn't, C21). */
  citationPrecision: Rate;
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

/** A known failure decides the question even if another of its turns could not be judged. */
function questionStatus(turns: TurnResult[]): Status {
  const statuses = turns.map(turnStatus);
  if (statuses.includes('FAIL')) return 'FAIL';
  return statuses.includes('ERROR') ? 'ERROR' : 'PASS';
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
  const answered = done.filter((t) => t.answer !== null);

  const declined = done.filter((t) => t.answer?.outcome === 'declined');
  const shouldDecline = done.filter((t) => t.expect.outcome === 'declined');
  const correctDeclines = declined.filter((t) => t.expect.outcome === 'declined').length;
  const shouldCite = done.filter((t) => t.expect.mustCite.length > 0);
  const citedWell = shouldCite.filter(
    (t) => t.answer !== null && !t.failures.some((f) => CITATION_CHECKS.has(f.check)),
  );
  const judgedAnswers = done.filter((t) => (t.judgement?.looseCitations ?? null) !== null);

  const stability = [...new Set(turns.map((t) => t.caseId))].map((caseId) => {
    const statuses = runs.filter((r) => r[0]?.caseId === caseId).map(questionStatus);
    const passed = statuses.filter((s) => s === 'PASS').length;
    return {
      caseId,
      runs: statuses.length,
      passed,
      excluded: statuses.filter((s) => s === 'ERROR').length,
      flaky: passed > 0 && statuses.includes('FAIL'),
    };
  });

  return {
    evaluated: evaluated.length,
    excluded: runs.length - evaluated.length,
    systemErrors: turns.filter((t) => t.failures.some((f) => f.check === 'system_error')).length,
    evalErrors: turns.filter((t) => t.error !== null).length,
    passRate: rate(evaluated.filter((r) => questionStatus(r) === 'PASS').length, evaluated.length),
    wrongAnswerRate: rate(evaluated.filter((r) => r.some(isWrongAnswer)).length, evaluated.length),
    declinePrecision: rate(correctDeclines, declined.length),
    declineRecall: rate(correctDeclines, shouldDecline.length),
    citationAccuracy: rate(citedWell.length, shouldCite.length),
    citationPrecision: rate(
      judgedAnswers.filter((t) => (t.judgement?.looseCitations ?? []).length === 0).length,
      judgedAnswers.length,
    ),
    averageLatencyMs:
      answered.length === 0
        ? null
        : answered.reduce((sum, t) => sum + t.latencyMs, 0) / answered.length,
    stability,
  };
}
