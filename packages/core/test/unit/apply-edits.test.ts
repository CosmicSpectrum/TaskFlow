import { loadSeedArticles } from '@kb/db';
import { describe, expect, it } from 'vitest';

import { applyEdits, findOccurrences, referencedChangeIds } from '../../src/changes/index.ts';

const kb024 = (await loadSeedArticles()).find((a) => a.id === 'kb-024')?.body ?? '';

describe('applyEdits (C3: find must match exactly once)', () => {
  it('applies edits by code and leaves everything else untouched', () => {
    const result = applyEdits(kb024, [
      {
        find: '**Standard:** 250 actions per month',
        replace: '**Standard:** 1,500 actions per month',
        reason: 'CHG-004 sets Standard to 1,500',
      },
      {
        find: '**Pro:** 25,000 actions per month',
        replace: '**Pro:** 50,000 actions per month',
        reason: 'CHG-001 raises Pro to 50,000',
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toContain('**Standard:** 1,500 actions per month');
    expect(result.body).toContain('**Pro:** 50,000 actions per month');
    expect(result.body).toContain('**Enterprise:** 250,000 actions per month');
    const before = kb024.split('\n');
    const after = result.body.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = before.filter((line, i) => line !== after[i]);
    expect(changed).toEqual([
      '- **Standard:** 250 actions per month',
      '- **Pro:** 25,000 actions per month',
    ]);
  });

  it('fails with "no match" when the find text is not in the base version', () => {
    const result = applyEdits(kb024, [
      { find: 'Standard: 300 actions per month', replace: 'x', reason: 'r' },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toMatchObject([{ index: 0, kind: 'no_match', matches: 0 }]);
    expect(result.message).toContain('no match');
  });

  it('fails with "2 matches" for "250", which also occurs in "250,000"', () => {
    const result = applyEdits(kb024, [{ find: '250', replace: '1,500', reason: 'r' }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toMatchObject([{ kind: 'multiple_matches', matches: 2 }]);
    expect(result.message).toContain('2 matches');
  });

  it('counts overlapping occurrences', () => {
    expect(findOccurrences('aaa', 'aa')).toEqual([0, 1]);
    expect(applyEdits('aaa', [{ find: 'aa', replace: 'b', reason: 'r' }]).ok).toBe(false);
  });

  it('rejects overlapping edits, including one nested in another', () => {
    const body = 'The quick brown fox jumps over the lazy dog.';
    const overlapping = applyEdits(body, [
      { find: 'quick brown', replace: 'slow', reason: 'a' },
      { find: 'brown fox', replace: 'cat', reason: 'b' },
    ]);
    expect(overlapping).toMatchObject({
      ok: false,
      errors: [{ index: 1, kind: 'overlap', overlapsWith: 0 }],
    });

    const nested = applyEdits(body, [
      { find: 'The quick brown fox jumps', replace: 'A', reason: 'a' },
      { find: 'quick', replace: 'B', reason: 'b' },
      { find: 'fox', replace: 'C', reason: 'c' },
      { find: 'lazy dog', replace: 'D', reason: 'd' },
    ]);
    expect(nested.ok).toBe(false);
    if (nested.ok) return;
    expect(nested.errors.map((e) => [e.index, e.kind])).toEqual([
      [1, 'overlap'],
      [2, 'overlap'],
    ]);
  });

  it('locates every edit in the original text, so order does not matter and replacements are not re-matched', () => {
    const body = 'alpha beta gamma';
    const result = applyEdits(body, [
      { find: 'gamma', replace: 'alpha', reason: 'a' },
      { find: 'alpha', replace: 'omega', reason: 'b' },
    ]);
    expect(result).toEqual({ ok: true, body: 'omega beta alpha' });
  });

  it('reports every failing edit and accepts an empty edit list', () => {
    const result = applyEdits(kb024, [
      { find: 'nope', replace: '', reason: 'a' },
      { find: '', replace: 'x', reason: 'b' },
      { find: 'Runs that fail', replace: 'Failed runs', reason: 'c' },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.kind)).toEqual(['no_match', 'empty_find']);
    expect(applyEdits(kb024, [])).toEqual({ ok: true, body: kb024 });
  });
});

describe('referencedChangeIds', () => {
  it('finds earlier change ids named in a release note', () => {
    expect(
      referencedChangeIds('Correction to the November 16 announcement (CHG-001): …', 'CHG-004'),
    ).toEqual(['CHG-001']);
    expect(referencedChangeIds('No reference here')).toEqual([]);
    expect(referencedChangeIds('CHG-002 and CHG-002, CHG-1234')).toEqual(['CHG-002', 'CHG-1234']);
  });
});
