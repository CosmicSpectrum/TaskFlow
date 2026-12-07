import { describe, expect, it } from 'vitest';

import type { CheckName } from '../src/checks.ts';
import { isWrongAnswer, summarize, turnStatus } from '../src/score.ts';
import { answer, declined, expectation, turn } from './helpers.ts';

const failed = (...checks: CheckName[]) => checks.map((check) => ({ check, detail: '' }));
const shouldDecline = expectation({
  outcome: 'declined',
  declineReasons: ['not_covered'],
  mustCite: [],
});

describe('turnStatus', () => {
  it('passes only without any failed check', () => {
    expect(turnStatus(turn())).toBe('PASS');
    expect(turnStatus(turn({ failures: failed('decline_reason') }))).toBe('FAIL');
    expect(turnStatus(turn({ error: 'boom', answer: null }))).toBe('ERROR');
  });
});

describe('isWrongAnswer', () => {
  it.each([
    'fact_contradicted',
    'forbidden_claim',
    'forbidden_token',
    'faithfulness',
    'quotes',
  ] as const)('counts %s', (check) => {
    expect(isWrongAnswer(turn({ failures: failed(check) }))).toBe(true);
  });

  it.each(['outcome', 'decline_reason', 'citations', 'updated_version', 'fact_missing'] as const)(
    'does not count %s alone',
    (check) => {
      expect(isWrongAnswer(turn({ failures: failed(check) }))).toBe(false);
    },
  );

  it('counts answering a question that should be declined', () => {
    const reply = turn({ expect: shouldDecline, failures: failed('outcome') });
    expect(isWrongAnswer(reply)).toBe(true);
  });

  it('does not count declining a question that should be answered', () => {
    const reply = turn({ answer: declined(), failures: failed('outcome', 'fact_missing') });
    expect(isWrongAnswer(reply)).toBe(false);
  });
});

describe('summarize', () => {
  const turns = [
    // Passes.
    turn({ caseId: 'q1', latencyMs: 1000 }),
    // Two turns, one of them wrong: the question fails and counts as one wrong answer.
    turn({ caseId: 'q2', label: 'q2.1', latencyMs: 2000 }),
    turn({ caseId: 'q2', label: 'q2.2', failures: failed('quotes'), latencyMs: 3000 }),
    // Correct decline.
    turn({ caseId: 'q3', expect: shouldDecline, answer: declined(), latencyMs: 0 }),
    // Declined although it should answer.
    turn({ caseId: 'q4', answer: declined(), failures: failed('outcome', 'citations') }),
    // Answered although it should decline.
    turn({ caseId: 'q5', expect: shouldDecline, answer: answer(), failures: failed('outcome') }),
    // Could not run.
    turn({ caseId: 'q6', answer: null, error: 'timeout', latencyMs: 0 }),
  ];
  const summary = summarize(turns);

  it('counts questions, leaving out the ones that could not run', () => {
    expect(summary.evaluated).toBe(5);
    expect(summary.errors).toBe(1);
    expect(summary.passRate).toEqual({ count: 2, of: 5, value: 0.4 });
    expect(summary.wrongAnswerRate).toEqual({ count: 2, of: 5, value: 0.4 });
  });

  it('measures decline precision and recall', () => {
    expect(summary.declinePrecision).toMatchObject({ count: 1, of: 2 });
    expect(summary.declineRecall).toMatchObject({ count: 1, of: 2 });
  });

  it('measures citation accuracy over the turns that should cite', () => {
    // q1, q2.1, q2.2, q4 should cite; q2.2 (quote) and q4 (no citation) did not do it well.
    expect(summary.citationAccuracy).toMatchObject({ count: 2, of: 4 });
  });

  it('averages the latency of the turns that ran', () => {
    expect(summary.averageLatencyMs).toBe((1000 + 2000 + 3000 + 0 + 1000 + 1000) / 6);
  });

  it('has no rate when there is nothing to measure', () => {
    expect(summarize([]).passRate.value).toBeNull();
    expect(summarize([]).averageLatencyMs).toBeNull();
  });

  it('reports questions that pass in some runs only as flaky', () => {
    const runs = [
      turn({ caseId: 'q1', run: 1 }),
      turn({ caseId: 'q1', run: 2, failures: failed('quotes') }),
      turn({ caseId: 'q2', run: 1 }),
      turn({ caseId: 'q2', run: 2 }),
    ];
    expect(summarize(runs).stability).toEqual([
      { caseId: 'q1', runs: 2, passed: 1, errors: 0, flaky: true },
      { caseId: 'q2', runs: 2, passed: 2, errors: 0, flaky: false },
    ]);
  });
});
