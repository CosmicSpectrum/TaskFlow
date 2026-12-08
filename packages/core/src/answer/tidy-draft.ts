import { normalizeForQuoteCheck } from './quotes.ts';
import type { AnswerDraft } from './schemas.ts';

/** A quote the model wrapped in quote marks, as it copied them from a prompt that shows `"quote"`. */
const WRAPPED_QUOTE = /^\s*["“]([\s\S]*)["”]\s*$/;

/**
 * Repairs formatting slips in a model draft before it is checked (C22), so a correct answer is not
 * declined over them: a quote wrapped in quote marks is unwrapped, and a citation that repeats an
 * earlier one (same source, same quote after normalization) is merged into it, with the answer's [n]
 * markers renumbered. Never changes what a quote says or which source it names: the quote check and
 * the judge still run on the result. Markers out of range are left for `checkDraft` to report.
 */
export function tidyDraft(draft: AnswerDraft): AnswerDraft {
  const citations: AnswerDraft['citations'] = [];
  const renumber = new Map<number, number>();
  const firstByKey = new Map<string, number>();
  draft.citations.forEach((citation, i) => {
    const quote = WRAPPED_QUOTE.exec(citation.quote)?.[1] ?? citation.quote;
    const key = `${citation.source}:${normalizeForQuoteCheck(quote)}`;
    const existing = firstByKey.get(key);
    if (existing !== undefined) {
      renumber.set(i + 1, existing);
      return;
    }
    citations.push({ ...citation, quote });
    firstByKey.set(key, citations.length);
    renumber.set(i + 1, citations.length);
  });
  const answer = draft.answer
    .replace(/\[(\d+)\]/g, (marker, n: string) => {
      const to = renumber.get(Number(n));
      return to === undefined ? marker : `[${to}]`;
    })
    // "[2][2]" after merging reads as one marker.
    .replace(/(\[\d+\])(?:\1)+/g, '$1');
  return { ...draft, answer, citations };
}
