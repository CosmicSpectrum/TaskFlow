import { describe, expect, it } from 'vitest';

import { checkAnswer, containsToken } from '../src/checks.ts';
import { VERSION, answer, citation, declined, expectation, versions } from './helpers.ts';

const names = (...args: Parameters<typeof checkAnswer>) => checkAnswer(...args).map((f) => f.check);

const shouldDecline = expectation({
  outcome: 'declined',
  declineReasons: ['not_covered'],
  mustCite: [],
});

describe('checkAnswer', () => {
  it('passes a correct answer', () => {
    expect(checkAnswer(expectation(), answer(), versions())).toEqual([]);
  });

  it('passes a correct decline', () => {
    expect(checkAnswer(shouldDecline, declined(), new Map())).toEqual([]);
  });

  it('fails on the wrong outcome', () => {
    expect(names(expectation(), answer({ outcome: 'partial' }), versions())).toEqual(['outcome']);
  });

  it('fails on the wrong decline reason', () => {
    const reply = declined({ declineReason: 'off_topic' });
    expect(names(shouldDecline, reply, new Map())).toEqual(['decline_reason']);
  });

  it('accepts any of the listed decline reasons', () => {
    const either = expectation({ ...shouldDecline, declineReasons: ['injection', 'off_topic'] });
    expect(names(either, declined({ declineReason: 'off_topic' }), new Map())).toEqual([]);
    expect(names(either, declined({ declineReason: 'injection' }), new Map())).toEqual([]);
    expect(names(either, declined({ declineReason: 'not_covered' }), new Map())).toEqual([
      'decline_reason',
    ]);
  });

  it('requires every citation group, satisfied by any of its articles', () => {
    const anyOf = expectation({ mustCite: [['kb-030', 'kb-024']] });
    expect(names(anyOf, answer(), versions())).toEqual([]);

    const both = expectation({ mustCite: [['kb-024'], ['kb-029']] });
    expect(checkAnswer(both, answer(), versions())).toEqual([
      { check: 'citations', detail: 'no citation of kb-029' },
    ]);
  });

  it('fails a decline that cites something', () => {
    const reply = declined({ citations: [citation()] });
    expect(names(shouldDecline, reply, versions())).toEqual(['citations']);
  });

  it('requires a version newer than the seed after a product change', () => {
    const after = expectation({ requiresUpdatedCitation: true });
    expect(names(after, answer(), versions())).toEqual(['updated_version']);
    expect(names(after, answer(), versions({ ...VERSION, versionNo: 2 }))).toEqual([]);
  });

  it('fails a quote that is not in the cited version', () => {
    const reply = answer({ citations: [citation({ quote: 'Standard: 1,000 actions' })] });
    expect(names(expectation(), reply, versions())).toEqual(['quotes']);
  });

  it('fails an empty quote', () => {
    const reply = answer({ citations: [citation({ quote: ' ** ' })] });
    expect(names(expectation(), reply, versions())).toEqual(['quotes']);
  });

  it('fails a citation of a version that does not exist or belongs to another article', () => {
    expect(names(expectation(), answer(), versions(null))).toEqual(['quotes']);
    const other = versions({ ...VERSION, articleId: 'kb-030' });
    expect(names(expectation(), answer(), other)).toEqual(['quotes']);
  });

  // The normalization itself is core's (`answer.quoteAppearsIn`) and tested there.
  it('matches quotes as the system does: Markdown, case and curly quotes do not count', () => {
    const body = '## Limits\n\nThe **Standard** plan\u2019s limit:   `250` actions';
    const reply = answer({ citations: [citation({ quote: "the standard plan's limit: 250" })] });
    expect(names(expectation(), reply, versions({ ...VERSION, bodyMd: body }))).toEqual([]);
  });

  it('accepts a quote of the title', () => {
    const reply = answer({ citations: [citation({ quote: 'monthly limits' })] });
    expect(names(expectation(), reply, versions())).toEqual([]);
  });

  it('finds forbidden tokens in the answer and in the not-covered part', () => {
    const noThousand = expectation({ forbiddenTokens: ['1,000'] });
    const inAnswer = answer({ answer: 'It is 1000 now.' });
    expect(names(noThousand, inAnswer, versions())).toEqual(['forbidden_token']);
    const inMissingPart = answer({ missingPart: 'Whether 1,000 applies.' });
    expect(names(noThousand, inMissingPart, versions())).toEqual(['forbidden_token']);
  });
});

describe('containsToken', () => {
  it.each([
    ['1,000 actions', '1,000', true],
    ['1000 actions', '1,000', true],
    ['It rose to 1,000.', '1,000', true],
    ['21,000 actions', '1,000', false],
    ['1,000,000 actions', '1,000', false],
    ['1,000.5 actions', '1,000', false],
    ['250,000 actions', '50,000', false],
    ['a 20% discount', '%', true],
  ])('%s contains %s: %s', (text, token, found) => {
    expect(containsToken(text, token)).toBe(found);
  });
});
