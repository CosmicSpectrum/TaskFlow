/**
 * Approximate token count: ~4 characters per token, Google's documented rule of thumb for Gemini
 * models. Used for budgets (chunk size cap, chat history window), never for billing. Exact counts
 * come from the provider's `usage_metadata` and are recorded in traces.
 */
export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
