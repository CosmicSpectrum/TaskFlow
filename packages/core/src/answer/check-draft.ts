import { articleVersions } from '@kb/db';
import { inArray } from '@kb/db/orm';

import type { CoreDeps } from '../deps.ts';
import { normalizeForQuoteCheck, quoteAppearsIn } from './quotes.ts';
import type { AnswerDraft } from './schemas.ts';
import type { Source } from './sources.ts';

/** Title and body of each version, keyed by version id: what a quote is checked against. */
export async function loadVersionTexts(
  deps: Pick<CoreDeps, 'db'>,
  versionIds: readonly string[],
): Promise<Map<string, string>> {
  if (versionIds.length === 0) return new Map();
  const rows = await deps.db
    .select({
      id: articleVersions.id,
      title: articleVersions.title,
      bodyMd: articleVersions.bodyMd,
    })
    .from(articleVersions)
    .where(inArray(articleVersions.id, [...versionIds]));
  return new Map(rows.map((row) => [row.id, `${row.title}\n\n${row.bodyMd}`]));
}

/**
 * Verification part (a), deterministic (D7). Checks that every citation names one of the numbered
 * sources and its quote appears in that version, that no citation repeats another, that the answer's
 * [n] markers and its citations match one to one, that answered and partial drafts cite something, and
 * that a partial draft names its missing part. Returns the problems as feedback lines for the
 * regeneration (empty = passed).
 */
export function checkDraft(
  draft: AnswerDraft,
  sources: readonly Source[],
  versionTexts: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  if (draft.citations.length === 0) problems.push('The answer has no citations.');

  const seen = new Map<string, number>();
  draft.citations.forEach((citation, i) => {
    const n = i + 1;
    const source = sources[citation.source - 1];
    if (!source) {
      problems.push(
        `Citation [${n}] names source ${citation.source}, but there are ${sources.length} sources.`,
      );
      return;
    }
    if (!quoteAppearsIn(citation.quote, versionTexts.get(source.versionId) ?? '')) {
      problems.push(
        `Citation [${n}]: the quote "${citation.quote}" does not appear word for word in source ${citation.source} (${source.articleId}).`,
      );
    }
    const key = `${citation.source}:${normalizeForQuoteCheck(citation.quote)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, n);
    else problems.push(`Citation [${n}] repeats citation [${first}].`);
  });

  const markers = new Set([...draft.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  for (const n of markers) {
    if (n < 1 || n > draft.citations.length) {
      problems.push(
        `The answer refers to [${n}], but there are ${draft.citations.length} citations.`,
      );
    }
  }
  draft.citations.forEach((_, i) => {
    if (!markers.has(i + 1)) problems.push(`Citation [${i + 1}] is not referred to in the answer.`);
  });

  if (draft.status === 'partial' && !draft.missingPart?.trim()) {
    problems.push('The status is "partial" but "missingPart" is empty.');
  }
  return problems;
}
