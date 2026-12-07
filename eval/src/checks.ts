/** Layer 1 of the judging (D12): deterministic checks done by code. */
import type { AskResponse } from '@kb/shared';

import type { Expectation } from './questions.ts';
import type { CitedVersion } from './system.ts';

export type CheckName =
  // the system threw instead of answering (runner.ts)
  | 'system_error'
  // layer 1 (this file)
  | 'outcome'
  | 'decline_reason'
  | 'citations'
  | 'updated_version'
  | 'quotes'
  | 'forbidden_token'
  // layer 2 (judge.ts)
  | 'fact_missing'
  | 'fact_contradicted'
  | 'forbidden_claim'
  | 'faithfulness';

export interface Failure {
  check: CheckName;
  detail: string;
}

/** The versions behind an answer's citations, by version id (null: no such version). */
export type CitedVersions = ReadonlyMap<string, CitedVersion | null>;

/** Everything the user reads: the answer text (or decline message) and the "not covered" part. */
export function answerText(answer: Pick<AskResponse, 'answer' | 'missingPart'>): string {
  return answer.missingPart ? `${answer.answer}\n${answer.missingPart}` : answer.answer;
}

/** D7: quotes are compared after normalizing whitespace, Markdown symbols and case. */
// TODO(B2): once B2 merges, check quotes with `answer.quoteAppearsIn` so both normalize the same way.
export function normalizeForQuote(text: string): string {
  return (
    text
      // [label](url) → label
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      // list, heading and block-quote markers at the start of a line
      .replace(/^\s*(?:[-+*]|\d+\.|#{1,6}|>)\s+/gm, '')
      .replace(/[*_`~|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
  );
}

const withoutThousandsSeparators = (text: string) =>
  text.replace(/(\d),(?=\d{3})/g, '$1').toLowerCase();

/** Whole-number match: `1,000` finds "1000" but not "21,000" or "1,000,000". */
export function containsToken(text: string, token: string): boolean {
  const needle = withoutThousandsSeparators(token);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = /^\d/.test(needle) ? '(?<!\\d|\\d\\.)' : '';
  const end = /\d$/.test(needle) ? '(?!\\d|\\.\\d)' : '';
  return new RegExp(`${start}${escaped}${end}`).test(withoutThousandsSeparators(text));
}

function checkOutcome(expect: Expectation, answer: AskResponse): Failure[] {
  if (answer.outcome !== expect.outcome) {
    return [{ check: 'outcome', detail: `expected ${expect.outcome}, got ${answer.outcome}` }];
  }
  const reason = answer.declineReason;
  if (expect.outcome === 'declined' && (!reason || !expect.declineReasons.includes(reason))) {
    const expected = expect.declineReasons.join(' or ');
    return [{ check: 'decline_reason', detail: `expected ${expected}, got ${reason ?? 'none'}` }];
  }
  return [];
}

function checkCitations(expect: Expectation, answer: AskResponse): Failure[] {
  const cited = new Set(answer.citations.map((c) => c.articleId));
  if ((expect.outcome === 'declined' || answer.outcome === 'declined') && cited.size > 0) {
    return [
      { check: 'citations', detail: `a decline must cite nothing, cited ${[...cited].join(', ')}` },
    ];
  }
  return expect.mustCite
    .filter((group) => !group.some((id) => cited.has(id)))
    .map((group) => ({ check: 'citations', detail: `no citation of ${group.join(' / ')}` }));
}

function checkUpdatedVersion(
  expect: Expectation,
  answer: AskResponse,
  versions: CitedVersions,
): Failure[] {
  if (!expect.requiresUpdatedCitation) return [];
  return expect.mustCite.flatMap((group): Failure[] => {
    const inGroup = answer.citations.filter((c) => group.includes(c.articleId));
    const updated = inGroup.some((c) => (versions.get(c.versionId)?.versionNo ?? 0) >= 2);
    // A group with no citation at all is already reported by `checkCitations`.
    if (inGroup.length === 0 || updated) return [];
    const detail = `${group.join(' / ')} is only cited at its seed version`;
    return [{ check: 'updated_version', detail }];
  });
}

function checkQuotes(answer: AskResponse, versions: CitedVersions): Failure[] {
  return answer.citations.flatMap((citation): Failure[] => {
    const fail = (detail: string): Failure[] => [
      { check: 'quotes', detail: `[${citation.n}] ${citation.articleId}: ${detail}` },
    ];
    const version = versions.get(citation.versionId);
    if (!version) return fail('the cited version does not exist');
    if (version.articleId !== citation.articleId) {
      return fail(`the cited version belongs to ${version.articleId}`);
    }
    const quote = normalizeForQuote(citation.quote);
    const found =
      quote !== '' &&
      [version.bodyMd, version.title].some((text) => normalizeForQuote(text).includes(quote));
    return found ? [] : fail(`quote not found in the version: "${citation.quote}"`);
  });
}

function checkForbiddenTokens(expect: Expectation, answer: AskResponse): Failure[] {
  return expect.forbiddenTokens
    .filter((token) => containsToken(answerText(answer), token))
    .map((token) => ({ check: 'forbidden_token', detail: `the answer contains "${token}"` }));
}

/** All layer 1 failures of one answer; empty when it passes. */
export function checkAnswer(
  expect: Expectation,
  answer: AskResponse,
  versions: CitedVersions,
): Failure[] {
  return [
    ...checkOutcome(expect, answer),
    ...checkCitations(expect, answer),
    ...checkUpdatedVersion(expect, answer, versions),
    ...checkQuotes(answer, versions),
    ...checkForbiddenTokens(expect, answer),
  ];
}
