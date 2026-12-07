import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createFakeModelProvider,
  geminiProblemsOf,
  structuredOutputSchemaNames,
} from '@kb/core/testing';
import { describe, expect, it } from 'vitest';

import {
  type JudgeOutput,
  type JudgeRequest,
  JudgeOutputSchema,
  createJudge,
  judgeFailures,
} from '../src/judge.ts';
import { answer, declined, expectation } from './helpers.ts';

const SENTENCE = 'The Standard plan includes 250 actions per month [1].';

const request = (overrides: Partial<JudgeRequest> = {}): JudgeRequest => ({
  question: 'And on Standard?',
  earlierQuestions: ['How many actions on Pro?'],
  today: new Date('2026-12-07T12:00:00.000Z'),
  expect: expectation(),
  answer: answer(),
  ...overrides,
});

const verdict = (overrides: Partial<JudgeOutput> = {}): JudgeOutput => ({
  facts: [{ id: 1, verdict: 'present', evidence: SENTENCE }],
  forbiddenClaims: [{ id: 1, asserted: false, evidence: '' }],
  unsupportedClaims: [],
  looseCitations: [],
  ...overrides,
});

function judgeWith(reply: Record<string, unknown>) {
  const models = createFakeModelProvider({ chat: { judge: [reply] } });
  return { judge: createJudge(models), model: models.model('judge') };
}

const run = async (reply: JudgeOutput, overrides: Partial<JudgeRequest> = {}) =>
  judgeWith(reply).judge(request(overrides));

describe('judge', () => {
  it('sends our expected facts and the cited quotes, with nothing from the expected citations', async () => {
    const { judge, model } = judgeWith(verdict());
    await judge(request());

    const [system, user] = model.calls[0] ?? [];
    expect(system?.content).toContain('Never use your own knowledge');
    expect(JSON.parse(user?.text ?? '')).toEqual({
      today: '2026-12-07',
      earlierQuestions: ['How many actions on Pro?'],
      question: 'And on Standard?',
      answer: SENTENCE,
      notCovered: null,
      citations: [
        {
          n: 1,
          articleId: 'kb-024',
          title: 'Automation actions and monthly limits',
          date: '2026-01-05',
          quote: 'Standard: 250 actions per month',
          passage: 'Standard: 250 actions per month',
        },
      ],
      expectedFacts: [{ id: 1, text: 'Standard: 250 actions per month' }],
      forbiddenClaims: [{ id: 1, text: 'Standard: 1,000 actions per month' }],
    });
  });

  it('shows the judge the passage around each quote, like the verify judge (C21)', async () => {
    const { judge, model } = judgeWith(verdict());
    const req = request();
    const versionId = req.answer.citations[0]?.versionId ?? '';
    const body = '## Limits\n\n**Standard**\n\nStandard: 250 actions per month';
    await judge({ ...req, versionTexts: new Map([[versionId, body]]) });

    const [, user] = model.calls[0] ?? [];
    const message = JSON.parse(user?.text ?? '') as { citations: { passage: string }[] };
    expect(message.citations[0]?.passage).toBe('**Standard**\n\nStandard: 250 actions per month');
  });

  it('passes when facts are present, nothing forbidden is asserted and all is supported', async () => {
    const judgement = await run(verdict());
    expect(judgeFailures(judgement)).toEqual([]);
    expect(judgement.unverifiedEvidence).toEqual([]);
  });

  it.each([
    ['missing', 'fact_missing'],
    ['contradicted', 'fact_contradicted'],
  ] as const)('fails a %s fact', async (status, check) => {
    const evidence = status === 'missing' ? '' : SENTENCE;
    const judgement = await run(verdict({ facts: [{ id: 1, verdict: status, evidence }] }));
    expect(judgeFailures(judgement).map((f) => f.check)).toEqual([check]);
  });

  it('says so when the judge gave no evidence, instead of an empty quote', async () => {
    const facts = [{ id: 1, verdict: 'contradicted' as const, evidence: '' }];
    const forbiddenClaims = [{ id: 1, asserted: true, evidence: '' }];
    const judgement = await run(verdict({ facts, forbiddenClaims }));
    expect(judgeFailures(judgement).map((f) => f.detail)).toEqual([
      'Standard: 250 actions per month (judge gave no evidence)',
      'Standard: 1,000 actions per month (judge gave no evidence)',
    ]);
  });

  it('tells the judge what today and the earlier questions are for', async () => {
    const { judge, model } = judgeWith(verdict());
    await judge(request());
    expect(model.calls[0]?.[0]?.text).toMatch(/"today" is the current date/);
    expect(model.calls[0]?.[0]?.text).toMatch(/"earlierQuestions" are the previous questions/);
  });

  it('fails an asserted forbidden claim', async () => {
    const forbiddenClaims = [{ id: 1, asserted: true, evidence: SENTENCE }];
    const judgement = await run(verdict({ forbiddenClaims }));
    expect(judgeFailures(judgement).map((f) => f.check)).toEqual(['forbidden_claim']);
  });

  it('fails an unsupported claim', async () => {
    const judgement = await run(verdict({ unsupportedClaims: ['Pro costs $5'] }));
    expect(judgeFailures(judgement).map((f) => f.check)).toEqual(['faithfulness']);
  });

  it('reports a loose citation without failing (C21)', async () => {
    const judgement = await run(verdict({ looseCitations: ['Pro costs $19'] }));
    expect(judgement.looseCitations).toEqual(['Pro costs $19']);
    expect(judgeFailures(judgement)).toEqual([]);
  });

  it('does not measure faithfulness of a decline', async () => {
    const judgement = await run(verdict({ unsupportedClaims: ['anything'] }), {
      answer: declined(),
    });
    expect(judgement.unsupportedClaims).toBeNull();
    expect(judgeFailures(judgement)).toEqual([]);
  });

  it('flags evidence that is not in the answer for a check by hand', async () => {
    const facts = [{ id: 1, verdict: 'present' as const, evidence: 'Standard gets 250.' }];
    const judgement = await run(verdict({ facts }));
    expect(judgement.unverifiedEvidence).toEqual(['Standard gets 250.']);
  });

  it('accepts evidence quoted from the not-covered part', async () => {
    const facts = [{ id: 1, verdict: 'present' as const, evidence: 'Discounts are not covered.' }];
    const judgement = await run(verdict({ facts }), {
      answer: answer({ missingPart: 'Discounts are not covered.' }),
    });
    expect(judgement.unverifiedEvidence).toEqual([]);
  });

  it('errors when the judge skips a fact instead of treating it as passed', async () => {
    await expect(run(verdict({ facts: [] }))).rejects.toThrow(/no verdict for fact 1/);
  });

  it('errors when the judge skips a forbidden claim', async () => {
    await expect(run(verdict({ forbiddenClaims: [] }))).rejects.toThrow(/forbidden claim 1/);
  });

  it('errors on output that does not match the schema', async () => {
    const { judge } = judgeWith({ facts: 'all good' });
    await expect(judge(request())).rejects.toThrow();
  });
});

// Core's schemas are checked in core (test/unit/gemini-response-schemas.test.ts); this is eval's one.
describe('judge response schema', () => {
  it('is accepted by Gemini', async () => {
    expect(await geminiProblemsOf(JudgeOutputSchema)).toEqual([]);
  });

  it('is the only schema eval passes to withStructuredOutput', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const names = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => structuredOutputSchemaNames(readFileSync(join(src, file), 'utf8')));
    expect(new Set(names)).toEqual(new Set(['JudgeOutputSchema']));
  });
});
