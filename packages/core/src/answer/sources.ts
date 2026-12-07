import type { ChunkHit } from '../retrieval/hybrid.ts';

/** A retrieved chunk of a current, active article version, as the graph passes it around. */
export interface Source {
  chunkId: string;
  articleId: string;
  versionId: string;
  versionNo: number;
  title: string;
  url: string | null;
  /** When the version was created: the article's "last updated" date. */
  updatedAt: Date;
  content: string;
}

export function toSource(hit: ChunkHit): Source {
  return {
    chunkId: hit.chunkId,
    articleId: hit.articleId,
    versionId: hit.versionId,
    versionNo: hit.versionNo,
    title: hit.title,
    url: hit.url,
    updatedAt: hit.updatedAt,
    content: hit.content,
  };
}

/**
 * Newest first (D7), so the model sees the latest facts first and can prefer them on a conflict.
 * The sort is stable: sources updated on the same day keep their retrieval order.
 */
export function newestFirst<T extends Source>(sources: readonly T[]): T[] {
  return [...sources].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

/** A source the grader found relevant, with the part of the question it answers. */
export interface RelevantSource extends Source {
  relevantTo: string | null;
}
