import { Embeddings } from '@langchain/core/embeddings';
import { EMBEDDING_DIMENSIONS } from '@kb/shared';

const STOP_WORDS = new Set(
  'a an and are as at be by can do does for from has have how i in is it its my of on or our the their this to was we what when where which who will with you your'.split(
    ' ',
  ),
);

/** FNV-1a 32-bit hash. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function terms(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .normalize('NFKD')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return words
    .filter((w) => !STOP_WORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/**
 * Deterministic 768-dim embedding by feature hashing of word terms (stop words dropped, naive plural
 * stripping), L2-normalized. Same text → same vector; texts sharing words → higher cosine similarity.
 */
export function hashEmbedding(text: string, dimensions = EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const found = terms(text);
  if (found.length === 0) {
    vector[0] = 1;
    return vector;
  }
  for (const term of found) {
    const hash = fnv1a(term);
    const index = hash % dimensions;
    vector[index] = (vector[index] ?? 0) + ((hash >>> 31) & 1 ? 1 : -1);
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return norm === 0 ? vector.map((_, i) => (i === 0 ? 1 : 0)) : vector.map((x) => x / norm);
}

/**
 * Fake embeddings for tests: `hashEmbedding` per text, no network. Set `failing = true` to simulate
 * the embedding service being down (every call throws). `calls` records every embedded batch.
 */
export class HashEmbeddings extends Embeddings {
  failing = false;
  readonly calls: string[][] = [];
  readonly dimensions: number;

  constructor(options: { dimensions?: number } = {}) {
    super({ maxRetries: 0 });
    this.dimensions = options.dimensions ?? EMBEDDING_DIMENSIONS;
  }

  embedDocuments(documents: string[]): Promise<number[][]> {
    this.calls.push([...documents]);
    if (this.failing)
      return Promise.reject(new Error('HashEmbeddings: embedding service is failing'));
    return Promise.resolve(documents.map((d) => hashEmbedding(d, this.dimensions)));
  }

  embedQuery(document: string): Promise<number[]> {
    this.calls.push([document]);
    if (this.failing)
      return Promise.reject(new Error('HashEmbeddings: embedding service is failing'));
    return Promise.resolve(hashEmbedding(document, this.dimensions));
  }

  /** Number of texts embedded so far. */
  get embeddedCount(): number {
    return this.calls.reduce((sum, batch) => sum + batch.length, 0);
  }
}
