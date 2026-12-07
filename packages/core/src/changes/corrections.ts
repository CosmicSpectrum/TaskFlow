/** Feed change ids look like `CHG-001`. */
const CHANGE_ID_PATTERN = /\bCHG-\d{3,}\b/g;

/**
 * Change ids named in a text, in order of first appearance, without duplicates (D9: deterministic
 * correction detection, e.g. CHG-004 "Correction to the November 16 announcement (CHG-001)").
 * `exclude` drops the change's own id.
 */
export function referencedChangeIds(text: string, exclude?: string): string[] {
  const ids = [...text.matchAll(CHANGE_ID_PATTERN)].map((m) => m[0]);
  return [...new Set(ids)].filter((id) => id !== exclude);
}
