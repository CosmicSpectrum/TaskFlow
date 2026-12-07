import { EMBEDDING_DIMENSIONS } from '@kb/shared';

import type { Logger } from '../deps.ts';
import type { EmbeddingPurpose } from './provider.ts';

/** A usable embedding: exactly EMBEDDING_DIMENSIONS finite numbers. */
export function isValidEmbedding(vector: unknown): vector is number[] {
  return (
    Array.isArray(vector) &&
    vector.length === EMBEDDING_DIMENSIONS &&
    vector.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

/**
 * One embedding or `null` per input text, from what the provider returned. Callers carry on without
 * the `null` ones (C1: stored with a NULL embedding, or keyword-only search).
 *
 * `@langchain/google-genai` does not throw when a batch request fails: it returns empty vectors and
 * drops the error. So this is where such failures become visible, as a warning with the counts.
 */
export function validEmbeddingsOrNull(
  logger: Logger,
  purpose: EmbeddingPurpose,
  texts: number,
  vectors: readonly unknown[],
): (number[] | null)[] {
  const result = Array.from({ length: texts }, (_, i) => {
    const vector = vectors[i];
    return isValidEmbedding(vector) ? vector : null;
  });
  const invalid = result.filter((vector) => vector === null).length;
  if (invalid > 0) {
    logger.warn(
      { purpose, invalid, total: texts },
      'embedding provider returned empty or invalid vectors; continuing without them',
    );
  }
  return result;
}
