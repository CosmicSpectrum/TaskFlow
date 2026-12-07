/** The printed report and its JSON twin in `eval/results/`. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ChangeLog, RunResult, TurnResult } from './runner.ts';
import { CITATION_CHECKS, type Rate, type Summary, summarize, turnStatus } from './score.ts';
import { type Cost, type ModelUsage, estimateCost } from './usage.ts';

export const RESULTS_DIR = fileURLToPath(new URL('../results', import.meta.url));

export interface EvalReport {
  mode: 'real' | 'fake';
  startedAt: string;
  /** The date the system and the judge are told it is. */
  today: string;
  repeat: number;
  concurrency: number;
  models: Record<string, string>;
  summary: Summary;
  usage: ModelUsage[];
  cost: Cost;
  changes: ChangeLog[];
  turns: TurnResult[];
}

export function buildReport(
  meta: Pick<EvalReport, 'mode' | 'startedAt' | 'today' | 'repeat' | 'concurrency' | 'models'>,
  result: RunResult,
  usage: ModelUsage[],
): EvalReport {
  return {
    ...meta,
    summary: summarize(result.turns),
    usage,
    cost: estimateCost(usage),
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
  return unsupported.length === 0 ? 'yes' : `no (${unsupported.length})`;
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
    if (turn.error !== null) lines.push(`${name}  ERROR: ${turn.error}`);
    for (const f of turn.failures) lines.push(`${name}  ${f.check}: ${f.detail}`);
    for (const evidence of turn.judgement?.unverifiedEvidence ?? []) {
      lines.push(`${name}  check by hand: judge evidence is not in the answer: "${evidence}"`);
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
    const run = report.repeat > 1 ? ` (run ${log.run})` : '';
    return `${log.caseId}${run}: ${processed}; accepted: ${accepted || 'nothing'}`;
  });
}

function summaryLines({ summary, usage, cost }: EvalReport): string[] {
  const row = (name: string, value: string) => `${name.padEnd(20)}${value}`;
  const total = (key: 'inputTokens' | 'outputTokens') =>
    usage.reduce((sum, u) => sum + u[key], 0).toLocaleString('en-US');
  return [
    row('WRONG-ANSWER RATE', percent(summary.wrongAnswerRate)),
    row('Pass rate', percent(summary.passRate)),
    row('Decline precision', percent(summary.declinePrecision)),
    row('Decline recall', percent(summary.declineRecall)),
    row('Citation accuracy', percent(summary.citationAccuracy)),
    row(
      'Average latency',
      summary.averageLatencyMs === null ? 'n/a' : seconds(summary.averageLatencyMs),
    ),
    row('Tokens', `${total('inputTokens')} in, ${total('outputTokens')} out`),
    ...usage.map((u) =>
      row(`  ${u.model}`, `${u.calls} calls, ${u.inputTokens} in, ${u.outputTokens} out`),
    ),
    row(
      'Estimated cost',
      cost.usd === null
        ? `n/a (no price for ${cost.unpriced.join(', ')})`
        : `$${cost.usd.toFixed(4)} (chat calls only, embeddings not counted)`,
    ),
    row('Errors', summary.errors === 0 ? '0' : `${summary.errors} (not counted in the rates)`),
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
        const errors = s.errors > 0 ? `, ${s.errors} errors` : '';
        return `${s.caseId}: passed ${s.passed}/${s.runs}${errors}${s.flaky ? '  FLAKY' : ''}`;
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
