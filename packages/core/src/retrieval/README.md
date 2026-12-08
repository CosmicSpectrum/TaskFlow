# core/retrieval — hybrid search

One parameterized SQL query (`hybridSearchSql`) per search:

1. **Vector leg** — `embedding <=> :query` (pgvector cosine distance, HNSW index), top N candidates.
   Skipped when the query has no embedding. An HNSW scan returns at most `hnsw.ef_search` rows
   (default 40), so the query runs in a transaction that sets it to N for that query only
   (`set_config('hnsw.ef_search', N, true)`, the parameterized form of `SET LOCAL`; capped at 1000).
2. **Keyword leg** — `websearch_to_tsquery('english', :text)` on the generated `tsv` column (GIN index),
   ranked by `ts_rank_cd`, top N candidates. The parsed query's plain terms are OR-ed instead of
   AND-ed, so a natural-language question matches articles containing only some of its terms;
   negations stay AND-ed (`pro -standard limits` → `('pro' | 'limit') & !'standard'`). Cover-density
   ranking still puts articles with more (and closer) terms first.
3. **Reciprocal Rank Fusion** — `score = Σ 1 / (60 + rank)` over the two legs; a chunk found by both
   wins. Ties are broken by chunk id, so results are deterministic.
   **Unembedded chunks (C16):** in hybrid mode, a keyword hit whose embedding is still NULL (written
   seconds ago, not yet backfilled by the worker) counts its keyword rank as its vector rank too.
   Otherwise a just-published version scores at most `1 / 61` and ranks below every chunk both legs
   found, so the answer graph's top 8 could miss it right after an accept. This is a deliberate
   approximation (new content is assumed to rank about as well by meaning as by keywords; grading and
   verification still guard answers). The hit reports the substituted rank as `vectorRank` with
   `vectorRankFromKeyword: true`, so traces show where it came from.
4. A final join keeps only chunks whose version is the article's current version and `active`
   (guaranteed by the indexing invariant; the join makes it hold even if the invariant breaks).

Entry points:

- `searchChunks(deps, query, { k })` → chunks for the answer graph (called directly), also wrapped
  as the LangChain `HybridRetriever` for interop (`BaseRetriever`; Documents carry `articleId`, `versionId`, `versionNo`, `chunkId`,
  `title`, `url`, `updatedAt`, `score`, `retrievalMode`).
- `searchArticles(deps, queries[], { k })` → articles for the change graph's candidate step: one hybrid
  query per search query, articles ranked per query by their best chunk, then fused across queries with
  RRF again. Query embeddings are computed in one batch.

**Degradation (C1).** Without a key, or when embedding the query fails, the vector leg is dropped and
results come from full-text search only (`mode: 'keyword'`). Chunks whose embedding is still NULL are
always reachable through the keyword leg (and, in hybrid mode, compete with their keyword rank as above).

**Why not LangChain's `PGVectorStore`** (D7): it owns its own table and writes through its own
connection, so a new version's chunks could not be swapped inside the same transaction that publishes
the version (accepted proposals must be live on commit with nothing half-applied, D2/D11), and it
cannot express vector + full-text + RRF as one query over our schema.
