/** The printed report and its JSON twin in `eval/results/`. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ChangeLog, RunResult, TurnResult } from './runner.ts';
import { CITATION_CHECKS, type Rate, type Summary, summarize, turnStatus } from './score.ts';
import { type Cost, type TaskUsage, estimateCost } from './usage.ts';

export const RESULTS_DIR = fileURLToPath(new URL('../results', import.meta.url));

export interface EvalReport {
  mode: 'real' | 'fake';
  startedAt: string;
  /** The date the change graph and the judge are told it is. */
  today: string;
  repeat: number;
  concurrency: number;
  models: Record<string, string>;
  summary: Summary;
  usage: TaskUsage[];
  /** The system under test and the judge are priced apart. */
  cost: { system: Cost; judge: Cost; total: Cost };
  changes: ChangeLog[];
  turns: TurnResult[];
}

export function buildReport(
  meta: Pick<EvalReport, 'mode' | 'startedAt' | 'today' | 'repeat' | 'concurrency' | 'models'>,
  result: RunResult,
  usage: TaskUsage[],
): EvalReport {
  return {
    ...meta,
    summary: summarize(result.turns),
    usage,
    cost: {
      system: estimateCost(usage.filter((u) => u.task !== 'judge')),
      judge: estimateCost(usage.filter((u) => u.task === 'judge')),
      total: estimateCost(usage),
    },
    changes: result.changes,
    turns: result.turns,
  };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function percent(rate: Rate): string {
  if (rate.value === null) return 'n/a';
  return `${(rate.value * 100).toFixed(1)}% (${rate.count}/${rate.of})`;
}

function actualCell({ answer }: TurnResult): string {
  if (!answer) return '-';
  return answer.declineReason ? `${answer.outcome} (${answer.declineReason})` : answer.outcome;
}

function citesCell(turn: TurnResult): string {
  if (!turn.answer) return '-';
  const bad = turn.failures.some((f) => CITATION_CHECKS.has(f.check));
  const ids = [...new Set(turn.answer.citations.map((c) => c.articleId))].join(',') || 'none';
  return bad ? `BAD ${ids}` : ids;
}

function factsCell(turn: TurnResult): string {
  if (!turn.judgement) return '-';
  const { facts, forbidden } = turn.judgement;
  const present = facts.filter((f) => f.verdict === 'present').length;
  const asserted = forbidden.filter((f) => f.asserted).length;
  return `${present}/${facts.length}${asserted > 0 ? ` +${asserted} forbidden` : ''}`;
}

function faithfulCell(turn: TurnResult): string {
  const unsupported = turn.judgement?.unsupportedClaims;
  if (!unsupported) return '-';
  if (unsupported.length > 0) return `no (${unsupported.length})`;
  const loose = turn.judgement?.looseCitations?.length ?? 0;
  return loose === 0 ? 'yes' : `loose (${loose})`;
}

function resultCell(turn: TurnResult): string {
  const status = turnStatus(turn);
  if (status !== 'FAIL') return status;
  return `FAIL: ${[...new Set(turn.failures.map((f) => f.check))].join(', ')}`;
}

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

function turnTable(report: EvalReport): string {
  const withRun = report.repeat > 1;
  const header = ['ID', 'Category', 'Expected', 'Actual', 'Citations', 'Facts', 'Faithful'];
  header.push('Latency', 'Result');
  const rows = report.turns.map((turn) => {
    const row = [
      turn.label,
      turn.category,
      turn.expect.outcome,
      actualCell(turn),
      citesCell(turn),
      factsCell(turn),
      faithfulCell(turn),
      turn.answer ? seconds(turn.latencyMs) : '-',
      resultCell(turn),
    ];
    return withRun ? [String(turn.run), ...row] : row;
  });
  return table(withRun ? ['Run', ...header] : header, rows);
}

function details(report: EvalReport): string[] {
  const lines: string[] = [];
  for (const turn of report.turns) {
    const name = report.repeat > 1 ? `${turn.label} (run ${turn.run})` : turn.label;
    if (turn.error !== null) lines.push(`${name}  ERROR (not judged) ${turn.error}`);
    for (const f of turn.failures) lines.push(`${name}  ${f.check}: ${f.detail}`);
    for (const claim of turn.judgement?.looseCitations ?? []) {
      lines.push(`${name}  loose citation (not a failure): ${claim}`);
    }
    for (const evidence of turn.judgement?.unverifiedEvidence ?? []) {
      const problem = evidence
        ? `judge evidence is not in the answer: "${evidence}"`
        : 'judge gave no evidence';
      lines.push(`${name}  check by hand: ${problem}`);
    }
  }
  return lines;
}

function changeLines(report: EvalReport): string[] {
  return report.changes.map((log) => {
    const processed = log.changes
      .map((c) => {
        const dropped = c.droppedDrafts.length > 0 ? `, ${c.droppedDrafts.length} dropped` : '';
        return `${c.changeId} ${c.status} (proposals: ${c.proposals}${dropped})`;
      })
      .join(', ');
    const accepted = log.accepted.map((p) => `${p.type} ${p.articleId ?? 'new'}`).join(', ');
    const failed = log.notAccepted
      .map((p) => `${p.type} ${p.articleId ?? 'new'} (${p.error})`)
      .join(', ');
    const run = report.repeat > 1 ? ` (run ${log.run})` : '';
    const line = `${log.caseId}${run}: ${processed}; accepted: ${accepted || 'nothing'}`;
    return failed ? `${line}; NOT accepted: ${failed}` : line;
  });
}

const count = (n: number) => n.toLocaleString('en-US');

const dollars = (cost: Cost) =>
  cost.usd === null ? `n/a (no price for ${cost.unpriced.join(', ')})` : `$${cost.usd.toFixed(4)}`;

const row = (name: string, value: string) => `${name.padEnd(20)}${value}`;

/** "1,200 in, 300 out + 900 thinking": thinking is billed as output, so it is priced as output. */
const tokens = (u: Pick<TaskUsage, 'inputTokens' | 'outputTokens' | 'thinkingTokens'>) =>
  `${count(u.inputTokens)} in, ${count(u.outputTokens)} out + ${count(u.thinkingTokens)} thinking`;

/** One total line, then one line per task. */
function tokenLines(title: string, usage: TaskUsage[], cost: Cost): string[] {
  const total = (key: 'inputTokens' | 'outputTokens' | 'thinkingTokens') =>
    usage.reduce((sum, u) => sum + u[key], 0);
  const totals = {
    inputTokens: total('inputTokens'),
    outputTokens: total('outputTokens'),
    thinkingTokens: total('thinkingTokens'),
  };
  return [
    row(title, `${tokens(totals)}, ${dollars(cost)}`),
    ...usage.map((u) => `  ${u.task} (${u.model}): ${count(u.calls)} calls, ${tokens(u)}`),
  ];
}

function summaryLines({ summary, usage, cost }: EvalReport): string[] {
  const system = usage.filter((u) => u.task !== 'judge');
  const judge = usage.filter((u) => u.task === 'judge');
  return [
    row('WRONG-ANSWER RATE', percent(summary.wrongAnswerRate)),
    row('Pass rate', percent(summary.passRate)),
    row('Decline precision', percent(summary.declinePrecision)),
    row('Decline recall', percent(summary.declineRecall)),
    row('Citation accuracy', percent(summary.citationAccuracy)),
    row('Citation precision', percent(summary.citationPrecision)),
    row(
      'Average latency',
      summary.averageLatencyMs === null ? 'n/a' : seconds(summary.averageLatencyMs),
    ),
    ...tokenLines('System tokens', system, cost.system),
    ...tokenLines('Judge tokens', judge, cost.judge),
    row('Estimated cost', `${dollars(cost.total)}; chat calls only, embeddings not counted`),
    row('System errors', `${summary.systemErrors} (counted as failures)`),
    row(
      'Eval errors',
      summary.evalErrors === 0
        ? '0'
        : `${summary.evalErrors} judge or harness; questions left out of the rates: ${summary.excluded}`,
    ),
  ];
}

export function formatReport(report: EvalReport): string {
  const sections: string[] = [
    report.mode === 'fake'
      ? 'FAKE MODE: scripted answers and a scripted judge. Not a result of the system.'
      : `Models: ${Object.entries(report.models)
          .map(([task, model]) => `${task}=${model}`)
          .join(', ')}`,
    turnTable(report),
  ];
  const add = (title: string, lines: string[]) => {
    if (lines.length > 0) sections.push([title, ...lines].join('\n'));
  };
  add('Failures and notes', details(report));
  add('Product changes applied', changeLines(report));
  if (report.repeat > 1) {
    add(
      'Stability',
      report.summary.stability.map((s) => {
        const excluded = s.excluded > 0 ? `, ${s.excluded} not judged` : '';
        return `${s.caseId}: passed ${s.passed}/${s.runs}${excluded}${s.flaky ? '  FLAKY' : ''}`;
      }),
    );
  }
  add('Summary', summaryLines(report));
  return sections.join('\n\n');
}

export async function writeJsonReport(report: EvalReport, dir = RESULTS_DIR): Promise<string> {
  await mkdir(dir, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, '-');
  const file = path.join(dir, `eval-${report.mode}-${stamp}.json`);
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}
