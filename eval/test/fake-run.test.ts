/** `--fake` end to end: the real runner, checks, judge, scoring and report on scripted answers. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadSeedArticles } from '@kb/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createFakeJudgeModels, createFakeSystem } from '../src/fake.ts';
import { createJudge } from '../src/judge.ts';
import { loadQuestions } from '../src/questions.ts';
import { type EvalReport, buildReport, formatReport, writeJsonReport } from '../src/report.ts';
import { runEval } from '../src/runner.ts';
import { turnStatus } from '../src/score.ts';
import { meterModels } from '../src/usage.ts';

let report: EvalReport;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kb-eval-'));
  const cases = await loadQuestions();
  const meter = meterModels(createFakeJudgeModels());
  const result = await runEval({
    cases,
    system: createFakeSystem(cases, await loadSeedArticles()),
    judge: createJudge(meter.models),
    today: () => new Date('2026-12-07T12:00:00.000Z'),
    repeat: 2,
  });
  report = buildReport(
    {
      mode: 'fake',
      startedAt: '2026-12-07T12:00:00.000Z',
      today: '2026-12-07',
      repeat: 2,
      concurrency: 1,
      models: { judge: 'fake-judge' },
    },
    result,
    meter.usage(),
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('fake run', () => {
  it('passes everything except the three questions broken on purpose', () => {
    const failing = report.turns.filter((t) => turnStatus(t) !== 'PASS').map((t) => t.label);
    expect(failing).toEqual(['q03', 'q07', 'q12', 'q03', 'q07', 'q12']);
    expect(report.summary).toMatchObject({ evalErrors: 0, systemErrors: 0, excluded: 0 });
    expect(report.summary.passRate).toMatchObject({ count: 24, of: 30 });
    expect(report.summary.wrongAnswerRate).toMatchObject({ count: 6, of: 30 });
  });

  it('prints the table, the failed checks, stability and the headline metric', () => {
    const text = formatReport(report);
    expect(text).toContain('FAKE MODE');
    expect(text).toContain('FAIL: fact_missing, forbidden_claim');
    expect(text).toContain('q12 (run 2)  quotes:');
    expect(text).toContain('q14 (run 1): CHG-001 proposed');
    expect(text).toContain('q03: passed 0/2');
    expect(text).toContain('WRONG-ANSWER RATE   20.0% (6/30)');
    expect(text).toContain('System tokens       0 in, 0 out + 0 thinking, $0.0000');
    expect(text).toMatch(
      /Judge tokens +[\d,]+ in, [\d,]+ out \+ 0 thinking, n\/a \(no price for fake-judge\)/,
    );
    expect(text).toMatch(/judge \(fake-judge\): 36 calls, \d+,\d{3} in/);
  });

  it('lists proposals that could not be accepted', () => {
    const [log] = report.changes;
    if (!log) throw new Error('q14 applied changes');
    const notAccepted = [
      { proposalId: 'p', type: 'update' as const, articleId: 'kb-030', error: 'outdated' },
    ];
    const text = formatReport({ ...report, changes: [{ ...log, notAccepted }] });
    expect(text).toContain('NOT accepted: update kb-030 (outdated)');
  });

  it('writes the same results as JSON', async () => {
    const file = await writeJsonReport(report, dir);
    const saved = JSON.parse(await readFile(file, 'utf8')) as EvalReport;
    expect(path.basename(file)).toBe('eval-fake-2026-12-07T12-00-00-000Z.json');
    expect(saved.summary).toEqual(report.summary);
    expect(saved.turns).toHaveLength(36);
  });
});
