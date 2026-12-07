import { articleVersions } from '@kb/db';
import { inArray } from '@kb/db/orm';

import type { CoreDeps } from '../deps.ts';
import { quoteAppearsIn } from './quotes.ts';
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
 * Verification part (a), deterministic (D7): every citation points at one of the sources the model
 * was given and its quote appears in that version; the answer's [n] markers exist; answered and
 * partial drafts cite something; a partial draft names its missing part. Returns the problems as
 * feedback lines for the regeneration (empty = passed).
 */
export function checkDraft(
  draft: AnswerDraft,
  sources: readonly Source[],
  versionTexts: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  if (draft.citations.length === 0) problems.push('The answer has no citations.');

  draft.citations.forEach((citation, i) => {
    const n = i + 1;
    const source = sources.find(
      (s) => s.articleId === citation.articleId && s.versionId === citation.versionId,
    );
    if (!source) {
      problems.push(
        `Citation [${n}] cites ${citation.articleId} version ${citation.versionId}, which is not one of the sources.`,
      );
      return;
    }
    if (!quoteAppearsIn(citation.quote, versionTexts.get(source.versionId) ?? '')) {
      problems.push(
        `Citation [${n}]: the quote "${citation.quote}" does not appear word for word in ${source.articleId}.`,
      );
    }
  });

  for (const match of draft.answer.matchAll(/\[(\d+)\]/g)) {
    const n = Number(match[1]);
    if (n < 1 || n > draft.citations.length) {
      problems.push(
        `The answer refers to [${n}], but there are ${draft.citations.length} citations.`,
      );
    }
  }

  if (draft.status === 'partial' && !draft.missingPart?.trim()) {
    problems.push('The status is "partial" but "missingPart" is empty.');
  }
  return problems;
}
