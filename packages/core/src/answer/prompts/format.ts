/**
 * Helpers shared by the answer prompts. User text and article text go into the prompt inside XML-style
 * tags. Escaping `<` is enough to keep that text from opening or closing a tag; `>` stays as is,
 * because articles use it in menu paths (`**Admin** > **Usage**`) that the model must quote verbatim.
 */

export function escapeData(text: string): string {
  return text.replaceAll('<', '&lt;');
}

/** `2026-05-12`: the date format every prompt uses. */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
