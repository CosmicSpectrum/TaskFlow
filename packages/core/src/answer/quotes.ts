/**
 * Deterministic quote check (D7): a citation's quote must appear verbatim in the cited version, compared
 * after normalizing whitespace, Markdown symbols and case. Typographic quotes count as straight ones,
 * because models often "prettify" `'` into `’`, and `&lt;` / `&gt;` count as `<` / `>`, in case the
 * model copies the escaping of the prompt (`prompts/format.ts`).
 */

/** Markdown emphasis, code, heading and blockquote symbols: they change formatting, not meaning. */
const MARKDOWN_SYMBOLS = /[*_`#>~]/g;

export function normalizeForQuoteCheck(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(MARKDOWN_SYMBOLS, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** True when `quote` is non-empty and appears in `text` after normalization. */
export function quoteAppearsIn(quote: string, text: string): boolean {
  const needle = normalizeForQuoteCheck(quote);
  return needle !== '' && normalizeForQuoteCheck(text).includes(needle);
}

/** A block before the quote's block this short is a label for it (a heading or "**Free** ($0)"). */
const LABEL_MAX_CHARS = 100;

/**
 * The passage a quote sits in, for the verify judge (C21): the article block (split on blank lines)
 * that contains the quote, plus the block before it when that one is a short label such as a heading.
 * A quote alone often lacks what it is about ("Up to 2 seats and 3 boards." under the Free plan),
 * which made the judge reject correct claims. Falls back to the quote when no single block holds it.
 */
export function quoteContext(quote: string, content: string): string {
  const blocks = content
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '');
  const index = blocks.findIndex((block) => quoteAppearsIn(quote, block));
  if (index === -1) return quote;
  const label = blocks[index - 1];
  return label !== undefined && label.length <= LABEL_MAX_CHARS
    ? `${label}\n\n${blocks[index]}`
    : (blocks[index] as string);
}
