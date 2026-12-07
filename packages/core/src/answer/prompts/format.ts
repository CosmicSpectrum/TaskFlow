/**
 * Helpers shared by the answer prompts. User text and article text go into the prompt inside XML-style
 * tags; escaping `<` and `>` keeps that text from closing a tag and posing as instructions.
 */

export function escapeData(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** `2026-05-12`: the date format every prompt uses. */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
