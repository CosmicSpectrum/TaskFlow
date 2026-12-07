import { DEFAULT_DATA_DIR, loadSeedArticles } from '@kb/db';
import { describe, expect, it } from 'vitest';

import { loadChanges } from '../src/changes.ts';
import { type EvalCase, loadQuestions, parseQuestions, selectCases } from '../src/questions.ts';

const cases = await loadQuestions();
const byId = (id: string) => cases.find((c) => c.id === id) as EvalCase;
const turns = (c: EvalCase) => (c.kind === 'conversation' ? c.turns : [c.before, c.after]);

describe('the approved questions', () => {
  it('has 15 questions across the D12 categories', () => {
    expect(cases).toHaveLength(15);
    const counts: Record<string, number> = {};
    for (const c of cases) counts[c.category] = (counts[c.category] ?? 0) + 1;
    expect(counts).toEqual({
      direct_fact: 4,
      multi_article: 2,
      not_covered: 3,
      partial: 1,
      conflict: 2,
      injection_off_topic: 1,
      post_change: 2,
    });
  });

  it('reads the follow-up, the either-reason decline and the post-change questions', () => {
    expect(turns(byId('q02')).map((t) => t.label)).toEqual(['q02.1', 'q02.2']);
    expect(turns(byId('q13'))[0]?.expect.declineReasons).toEqual(['injection', 'off_topic']);

    const q14 = byId('q14');
    if (q14.kind !== 'post_change') throw new Error('q14 is a post-change question');
    expect(q14.changeIds).toEqual(['CHG-001', 'CHG-004']);
    expect(q14.before.expect.requiresUpdatedCitation).toBe(false);
    expect(q14.after.expect.requiresUpdatedCitation).toBe(true);
    expect(q14.after.expect.forbiddenTokens).toEqual(['1,000']);
  });

  it('only refers to articles and changes that exist', async () => {
    const articles = new Set((await loadSeedArticles()).map((a) => a.id));
    const changes = new Set((await loadChanges(DEFAULT_DATA_DIR)).map((c) => c.changeId));
    const cited = cases.flatMap((c) => turns(c).flatMap((t) => t.expect.mustCite.flat()));
    expect(cited.filter((id) => !articles.has(id))).toEqual([]);
    const applied = cases.flatMap((c) => (c.kind === 'post_change' ? c.changeIds : []));
    expect(applied.filter((id) => !changes.has(id))).toEqual([]);
  });
});

describe('parseQuestions', () => {
  const question = `
questions:
  - id: q1
    category: direct_fact
    question: How?
    expected_outcome: answered
    must_cite: []
    must_include: []
    must_not_include: []
`;

  it('rejects a misspelled key instead of silently dropping a check', () => {
    expect(() => parseQuestions(`${question}    must_cit: []\n`)).toThrow();
  });

  it('requires a decline reason exactly when the question should be declined', () => {
    expect(() => parseQuestions(question.replace('answered', 'declined'))).toThrow(/decline/);
    expect(() => parseQuestions(`${question}    decline_reason: off_topic\n`)).toThrow(/decline/);
  });
});

describe('selectCases', () => {
  it('keeps everything without --only', () => {
    expect(selectCases(cases, [])).toHaveLength(15);
  });

  it('keeps only the named questions', () => {
    expect(selectCases(cases, ['q14', 'q15']).map((c) => c.id)).toEqual(['q14', 'q15']);
  });

  it('rejects an unknown id', () => {
    expect(() => selectCases(cases, ['q99'])).toThrow(/q99/);
  });
});
