import { type DbExecutor, articleChunks, articleVersions, articles } from '@kb/db';
import { type SQL, sql } from '@kb/db/orm';
import type { CoreDeps } from '../deps.ts';
import { validEmbeddingsOrNull } from '../llm/embeddings.ts';

/**
 * Hybrid retrieval (D7): pgvector cosine distance + Postgres full-text search, fused with Reciprocal
 * Rank Fusion in ONE parameterized SQL query. Design note: `./README.md`.
 */

/** RRF constant: score = Σ 1 / (RRF_K + rank) over the vector and keyword rankings. */
export const RRF_K = 60;
/** Default number of chunks returned to the answer graph. */
export const DEFAULT_CHUNK_K = 8;
/** Default number of articles returned to the change graph. */
export const DEFAULT_ARTICLE_K = 10;
/**
 * pgvector's upper bound for `hnsw.ef_search`. An HNSW index scan returns at most ef_search rows
 * (default 40), so each search raises it to its candidate count, capped here.
 */
export const MAX_EF_SEARCH = 1000;

/** Candidates taken from each leg before fusion: a wide pool for `k` results. */
const candidatePool = (k: number): number => Math.max(5 * k, 50);

/** `hybrid`: vector + keyword. `keyword`: the query could not be embedded (no key, failure; C1). */
export type RetrievalMode = 'hybrid' | 'keyword';

/** One retrieved chunk of a current, active article version. */
export interface ChunkHit {
  chunkId: string;
  articleId: string;
  versionId: string;
  versionNo: number;
  title: string;
  url: string | null;
  /** The version's `created_at`: when this content was last updated (seed: the original date). */
  updatedAt: Date;
  content: string;
  /** RRF score (higher is better). */
  score: number;
  /**
   * 1-based rank in the vector leg, null when not found there (or keyword mode). For a chunk whose
   * embedding is still NULL this is its keyword rank, substituted (C16); see `vectorRankFromKeyword`.
   */
  vectorRank: number | null;
  /** 1-based rank in the keyword leg, null when not found there. */
  keywordRank: number | null;
  /**
   * True when `vectorRank` is not a real vector-leg rank but the keyword rank of a not-yet-embedded
   * chunk, counted in hybrid mode until the worker backfills its embedding (C16).
   */
  vectorRankFromKeyword: boolean;
}

export interface ChunkSearchResult {
  mode: RetrievalMode;
  hits: ChunkHit[];
}

export interface SearchChunksOptions {
  /** Chunks to return (default 8). */
  k?: number;
  /** Candidates taken from each leg before fusion (default max(5k, 50); vector leg ≤ 1000). */
  candidates?: number;
  /**
   * Precomputed query embedding. `undefined`: embed `query` now. `null`: keyword only.
   */
  queryEmbedding?: number[] | null;
}

type SearchDeps = Pick<CoreDeps, 'db' | 'models' | 'logger'>;

/**
 * Query embeddings (RETRIEVAL_QUERY task type), `null` per query that cannot be embedded (no key,
 * provider failure, bad vector). Never throws: retrieval degrades to keyword-only instead.
 */
export async function embedQueries(
  deps: Pick<CoreDeps, 'models' | 'logger'>,
  queries: readonly string[],
): Promise<(number[] | null)[]> {
  if (queries.length === 0) return [];
  if (!deps.models.configured) return queries.map(() => null);
  try {
    const embeddings = deps.models.embeddings('query');
    const vectors =
      queries.length === 1 && queries[0] !== undefined
        ? [await embeddings.embedQuery(queries[0])]
        : await embeddings.embedDocuments([...queries]);
    return validEmbeddingsOrNull(deps.logger, 'query', queries.length, vectors);
  } catch (error) {
    deps.logger.warn(
      { err: error, total: queries.length },
      'query embedding failed; falling back to keyword search',
    );
    return queries.map(() => null);
  }
}

interface HitRow extends Record<string, unknown> {
  chunk_id: string;
  article_id: string;
  version_id: string;
  version_no: number;
  title: string;
  url: string | null;
  updated_at: Date | string;
  content: string;
  score: number;
  vector_rank: number | null;
  keyword_rank: number | null;
  vector_rank_from_keyword: boolean;
}

/**
 * The single hybrid query. Each leg ranks on `article_chunks` alone with ORDER BY … LIMIT, the shape
 * the HNSW and GIN indexes serve; the final join keeps only chunks of current, active versions
 * (always true by the indexing invariant; the join makes it a guarantee).
 *
 * Keyword leg: `websearch_to_tsquery('english', q)` parses the text (stemming, stop words, quoted
 * phrases, `-term` negation) into terms joined by AND. The plain terms are OR-ed instead, so a
 * natural-language question still matches articles that contain only some of them, while negated
 * terms stay AND-ed: `pro -standard limits` → `('pro' | 'limit') & !'standard'`. `ts_rank_cd` (cover
 * density) ranks articles that contain more of the terms, closer together, higher.
 *
 * Unembedded chunks (C16): in hybrid mode a keyword hit whose embedding is still NULL also gets its
 * keyword rank as its vector rank, so a just-published version is not outranked by every chunk both
 * legs found during the seconds before the worker backfills its embedding.
 */
export function hybridSearchSql(params: {
  query: string;
  embedding: number[] | null;
  k: number;
  candidates: number;
}): SQL {
  const { query, embedding, k, candidates } = params;
  const rrfK = sql.raw(String(RRF_K));

  const keywordCte = sql`
    q AS (
      SELECT concat_ws(' & ',
               '(' || string_agg(term, ' | ') FILTER (WHERE term NOT LIKE '!%') || ')',
               string_agg(term, ' & ') FILTER (WHERE term LIKE '!%')
             )::tsquery AS query
      FROM regexp_split_to_table(websearch_to_tsquery('english', ${query}::text)::text, ' & ') AS term
      WHERE term <> ''
    ),
    keyword_hits AS (
      SELECT s.id, s.unembedded, row_number() OVER (ORDER BY s.rank_cd DESC, s.id) AS rank
      FROM (
        SELECT c.id, ts_rank_cd(c.tsv, q.query) AS rank_cd, c.embedding IS NULL AS unembedded
        FROM ${articleChunks} AS c, q
        WHERE c.tsv @@ q.query
        ORDER BY rank_cd DESC, c.id
        LIMIT ${candidates}::int
      ) AS s
    )`;

  const vectorCte = embedding
    ? sql`,
    vector_hits AS (
      SELECT s.id, row_number() OVER (ORDER BY s.distance, s.id) AS rank
      FROM (
        SELECT c.id, c.embedding <=> ${JSON.stringify(embedding)}::vector AS distance
        FROM ${articleChunks} AS c
        WHERE c.embedding IS NOT NULL
        ORDER BY distance, c.id
        LIMIT ${candidates}::int
      ) AS s
    )`
    : sql``;

  const vectorBranch = embedding
    ? sql`
      UNION ALL
      SELECT id, 1.0 / (${rrfK} + rank) AS rrf, rank AS vector_rank, NULL::bigint AS keyword_rank
      FROM vector_hits
      UNION ALL
      -- C16: not embedded yet (seconds until backfill), so its keyword rank stands in for its vector
      -- rank: assumes new content ranks about as well by meaning as by keywords.
      SELECT id, 1.0 / (${rrfK} + rank) AS rrf, rank AS vector_rank, NULL::bigint AS keyword_rank
      FROM keyword_hits
      WHERE unembedded`
    : sql``;

  return sql`
    WITH ${keywordCte}${vectorCte},
    fused AS (
      SELECT id,
             sum(rrf)::float8 AS score,
             min(vector_rank)::int AS vector_rank,
             min(keyword_rank)::int AS keyword_rank
      FROM (
        SELECT id, 1.0 / (${rrfK} + rank) AS rrf, NULL::bigint AS vector_rank, rank AS keyword_rank
        FROM keyword_hits${vectorBranch}
      ) AS u
      GROUP BY id
    )
    SELECT c.id AS chunk_id,
           c.article_id,
           c.version_id,
           v.version_no,
           c.title,
           v.url,
           v.created_at AS updated_at,
           c.content,
           f.score,
           f.vector_rank,
           f.keyword_rank,
           (f.vector_rank IS NOT NULL AND c.embedding IS NULL) AS vector_rank_from_keyword
    FROM fused AS f
    JOIN ${articleChunks} AS c ON c.id = f.id
    JOIN ${articles} AS a ON a.id = c.article_id AND a.current_version_id = c.version_id
    JOIN ${articleVersions} AS v ON v.id = c.version_id AND v.status = 'active'
    ORDER BY f.score DESC, c.id
    LIMIT ${k}::int`;
}

/**
 * Runs the hybrid query in its own transaction, so `SET LOCAL hnsw.ef_search` (via `set_config(…,
 * true)`) applies to this query only: without it the vector leg silently stops at 40 candidates.
 */
async function runHybrid(
  db: DbExecutor,
  params: Parameters<typeof hybridSearchSql>[0],
): Promise<ChunkHit[]> {
  if (!Number.isSafeInteger(params.candidates) || params.candidates < 1) {
    throw new RangeError(`candidates must be a positive integer, got ${params.candidates}`);
  }
  const efSearch = Math.min(params.candidates, MAX_EF_SEARCH);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('hnsw.ef_search', ${String(efSearch)}, true)`);
    return tx.execute<HitRow>(hybridSearchSql(params));
  });
  return result.rows.map((row) => ({
    chunkId: row.chunk_id,
    articleId: row.article_id,
    versionId: row.version_id,
    versionNo: Number(row.version_no),
    title: row.title,
    url: row.url,
    updatedAt: new Date(row.updated_at),
    content: row.content,
    score: Number(row.score),
    vectorRank: row.vector_rank === null ? null : Number(row.vector_rank),
    keywordRank: row.keyword_rank === null ? null : Number(row.keyword_rank),
    vectorRankFromKeyword: row.vector_rank_from_keyword,
  }));
}

/**
 * Hybrid chunk search for the answer graph. Returns at most `k` chunks of current, active article
 * versions, best first. Degrades to keyword-only (mode `keyword`) when the query cannot be embedded;
 * chunks without an embedding are still found by the keyword leg (C1).
 */
export async function searchChunks(
  deps: SearchDeps,
  query: string,
  options: SearchChunksOptions = {},
): Promise<ChunkSearchResult> {
  const k = options.k ?? DEFAULT_CHUNK_K;
  const candidates = options.candidates ?? candidatePool(k);
  const text = query.trim();
  if (text === '') return { mode: 'keyword', hits: [] };
  const embedding =
    options.queryEmbedding === undefined
      ? ((await embedQueries(deps, [text]))[0] ?? null)
      : options.queryEmbedding;
  const hits = await runHybrid(deps.db, { query: text, embedding, k, candidates });
  return { mode: embedding ? 'hybrid' : 'keyword', hits };
}

/** One article found by `searchArticles`. */
export interface ArticleHit {
  articleId: string;
  versionId: string;
  versionNo: number;
  title: string;
  url: string | null;
  updatedAt: Date;
  /** Article-level RRF score across queries (higher is better). */
  score: number;
  /** The queries that found this article. */
  matchedQueries: string[];
  /** The best-scoring chunk of this article over all queries. */
  bestChunk: { chunkId: string; content: string; score: number };
}

export interface ArticleSearchResult {
  mode: RetrievalMode;
  hits: ArticleHit[];
}

export interface SearchArticlesOptions {
  /** Articles to return (default 10). */
  k?: number;
  /** Chunks fetched per query before aggregating (default max(3k, 20)). */
  chunksPerQuery?: number;
}

/**
 * Article-level search for the change graph's candidate step (D9): runs the hybrid query once per
 * query (e.g. the change title, each affected feature, old names), ranks articles per query by their
 * best chunk, then fuses the per-query article rankings with RRF again. Query embeddings are computed
 * in one batch. Degrades to keyword-only like `searchChunks`.
 */
export async function searchArticles(
  deps: SearchDeps,
  queries: readonly string[],
  options: SearchArticlesOptions = {},
): Promise<ArticleSearchResult> {
  const k = options.k ?? DEFAULT_ARTICLE_K;
  const chunksPerQuery = options.chunksPerQuery ?? Math.max(3 * k, 20);
  const unique = [...new Set(queries.map((q) => q.trim()).filter((q) => q !== ''))];
  if (unique.length === 0) return { mode: 'keyword', hits: [] };

  const embeddings = await embedQueries(deps, unique);
  const byArticle = new Map<string, ArticleHit>();

  for (const [i, query] of unique.entries()) {
    const embedding = embeddings[i] ?? null;
    const hits = await runHybrid(deps.db, {
      query,
      embedding,
      k: chunksPerQuery,
      candidates: candidatePool(chunksPerQuery),
    });
    let rank = 0;
    const seen = new Set<string>();
    for (const hit of hits) {
      if (seen.has(hit.articleId)) continue; // rank articles by their best chunk for this query
      seen.add(hit.articleId);
      rank += 1;
      const contribution = 1 / (RRF_K + rank);
      const existing = byArticle.get(hit.articleId);
      if (existing) {
        existing.score += contribution;
        existing.matchedQueries.push(query);
        if (hit.score > existing.bestChunk.score) {
          existing.bestChunk = { chunkId: hit.chunkId, content: hit.content, score: hit.score };
        }
      } else {
        byArticle.set(hit.articleId, {
          articleId: hit.articleId,
          versionId: hit.versionId,
          versionNo: hit.versionNo,
          title: hit.title,
          url: hit.url,
          updatedAt: hit.updatedAt,
          score: contribution,
          matchedQueries: [query],
          bestChunk: { chunkId: hit.chunkId, content: hit.content, score: hit.score },
        });
      }
    }
  }

  const hits = [...byArticle.values()]
    .sort((a, b) => b.score - a.score || a.articleId.localeCompare(b.articleId))
    .slice(0, k);
  return { mode: embeddings.some((e) => e !== null) ? 'hybrid' : 'keyword', hits };
}
