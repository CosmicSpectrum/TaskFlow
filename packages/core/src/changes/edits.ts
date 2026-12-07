import type { ProposalEdit } from '@kb/shared';

/**
 * Applies targeted find/replace edits by code (D9; the LLM never rewrites a whole article).
 *
 * Rule (C3): every edit's `find` must occur EXACTLY ONCE in the base body (overlapping occurrences
 * count, so "aa" in "aaa" is 2 matches), and no two edits may touch overlapping text. All edits are
 * located in the ORIGINAL body, then applied together, so their order does not matter and one edit's
 * replacement can never be matched by another edit. Matching is exact (case, whitespace, Markdown).
 *
 * Used by the change graph's validation step (retry once with the error message, C3) and by
 * `acceptProposal` to produce the new body.
 */

export type EditErrorKind = 'empty_find' | 'no_match' | 'multiple_matches' | 'overlap';

export interface EditError {
  /** 0-based index of the edit in the input array. */
  index: number;
  kind: EditErrorKind;
  find: string;
  /** Occurrences of `find` in the body (for `no_match` / `multiple_matches`). */
  matches?: number;
  /** For `overlap`: the other edit's index. */
  overlapsWith?: number;
  /** Human- and LLM-readable message, e.g. `Edit 2: "250" has 2 matches …`. */
  message: string;
}

export type ApplyEditsResult =
  { ok: true; body: string } | { ok: false; errors: EditError[]; message: string };

/** Start offsets of every (possibly overlapping) occurrence of `needle` in `haystack`. */
export function findOccurrences(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  if (needle === '') return positions;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    positions.push(at);
  }
  return positions;
}

function quoteForMessage(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ');
  return JSON.stringify(oneLine.length > 80 ? `${oneLine.slice(0, 77)}...` : oneLine);
}

/**
 * Applies `edits` to `body`. Returns the new body, or every validation error (not just the first) with
 * a combined message suitable for the drafting retry prompt.
 */
export function applyEdits(body: string, edits: readonly ProposalEdit[]): ApplyEditsResult {
  const errors: EditError[] = [];
  const located: { index: number; start: number; end: number; replace: string }[] = [];

  edits.forEach((edit, index) => {
    const label = `Edit ${index + 1}`;
    if (edit.find === '') {
      errors.push({
        index,
        kind: 'empty_find',
        find: edit.find,
        message: `${label}: find text is empty`,
      });
      return;
    }
    const occurrences = findOccurrences(body, edit.find);
    const [start] = occurrences;
    if (start === undefined) {
      errors.push({
        index,
        kind: 'no_match',
        find: edit.find,
        matches: 0,
        message: `${label}: find text ${quoteForMessage(edit.find)} has no match in the base version; copy the text exactly as it appears`,
      });
      return;
    }
    if (occurrences.length > 1) {
      errors.push({
        index,
        kind: 'multiple_matches',
        find: edit.find,
        matches: occurrences.length,
        message: `${label}: find text ${quoteForMessage(edit.find)} has ${occurrences.length} matches in the base version; include more surrounding text so it matches exactly once`,
      });
      return;
    }
    located.push({ index, start, end: start + edit.find.length, replace: edit.replace });
  });

  const byStart = [...located].sort((a, b) => a.start - b.start);
  let furthest: (typeof located)[number] | undefined; // earlier edit reaching furthest right
  for (const current of byStart) {
    if (furthest && current.start < furthest.end) {
      const [first, second] =
        furthest.index < current.index ? [furthest, current] : [current, furthest];
      errors.push({
        index: second.index,
        kind: 'overlap',
        find: edits[second.index]?.find ?? '',
        overlapsWith: first.index,
        message: `Edit ${second.index + 1} overlaps edit ${first.index + 1}; merge them into one edit`,
      });
    }
    if (!furthest || current.end > furthest.end) furthest = current;
  }

  if (errors.length > 0) {
    errors.sort((a, b) => a.index - b.index);
    return { ok: false, errors, message: errors.map((e) => e.message).join('\n') };
  }

  let result = body;
  for (const edit of byStart.reverse()) {
    result = result.slice(0, edit.start) + edit.replace + result.slice(edit.end);
  }
  return { ok: true, body: result };
}
