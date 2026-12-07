import type { CallbackManagerForRetrieverRun } from '@langchain/core/callbacks/manager';
import { Document } from '@langchain/core/documents';
import { BaseRetriever, type BaseRetrieverInput } from '@langchain/core/retrievers';

import type { CoreDeps } from '../deps.ts';
import { DEFAULT_CHUNK_K, type RetrievalMode, searchChunks } from './hybrid.ts';

/** Metadata of every Document returned by `HybridRetriever`. */
export interface ChunkDocumentMetadata extends Record<string, unknown> {
  articleId: string;
  versionId: string;
  versionNo: number;
  chunkId: string;
  title: string;
  url: string | null;
  /** ISO timestamp of the version (Documents stay JSON-serializable). */
  updatedAt: string;
  /** RRF score, higher is better. */
  score: number;
  retrievalMode: RetrievalMode;
}

export interface HybridRetrieverInput extends BaseRetrieverInput {
  deps: Pick<CoreDeps, 'db' | 'models' | 'logger'>;
  /** Chunks per query (default 8). */
  k?: number;
}

/**
 * `searchChunks` as a LangChain retriever (D7), for the answer graph's retrieve step.
 *
 * We deliberately do not use LangChain's `PGVectorStore`: it owns its own table and writes, so a new
 * version's chunks could not be replaced inside the same transaction that publishes the version
 * (D2/D11: an accepted proposal is live on commit, nothing half-applied), and it cannot express the
 * single hybrid (vector + full-text + RRF) query over our `article_chunks` table.
 */
export class HybridRetriever extends BaseRetriever<ChunkDocumentMetadata> {
  lc_namespace = ['kb', 'retrieval'];

  static override lc_name() {
    return 'HybridRetriever';
  }

  readonly #deps: HybridRetrieverInput['deps'];
  readonly #k: number;

  constructor(fields: HybridRetrieverInput) {
    super(fields);
    this.#deps = fields.deps;
    this.#k = fields.k ?? DEFAULT_CHUNK_K;
  }

  override async _getRelevantDocuments(
    query: string,
    _runManager?: CallbackManagerForRetrieverRun,
  ): Promise<Document<ChunkDocumentMetadata>[]> {
    const { mode, hits } = await searchChunks(this.#deps, query, { k: this.#k });
    return hits.map(
      (hit) =>
        new Document<ChunkDocumentMetadata>({
          id: hit.chunkId,
          pageContent: hit.content,
          metadata: {
            articleId: hit.articleId,
            versionId: hit.versionId,
            versionNo: hit.versionNo,
            chunkId: hit.chunkId,
            title: hit.title,
            url: hit.url,
            updatedAt: hit.updatedAt.toISOString(),
            score: hit.score,
            retrievalMode: mode,
          },
        }),
    );
  }
}
