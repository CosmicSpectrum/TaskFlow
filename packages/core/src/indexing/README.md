# core/indexing — chunking design note

Deliverable of D7 (revised after seeing the data).

## Strategy

1. **One chunk per article.** The 30 seed articles are 95–173 words (≤ ~1,100 characters, ~270
   tokens) and have no headings, so splitting them would only cut answers away from their context.
   Each article's whole body is one chunk.
2. **Split only above a cap.** If a body exceeds `CHUNK_MAX_TOKENS` (estimated at ~4 characters per
   token), it is split:
   - The body is cut into **blocks**: fenced code blocks (` ``` ` / `~~~`) and tables (lines with
     `|` that start with a pipe or are followed by a `---|---` delimiter row) are **atomic**, never split
     even when larger than the cap. Everything else is prose, split into paragraphs on blank lines.
   - A prose block larger than the cap is split by LangChain's `RecursiveCharacterTextSplitter` with
     Markdown separators (headings → paragraphs → lines → words), chunk size = cap, overlap =
     `CHUNK_OVERLAP_TOKENS`.
   - Blocks are then **packed greedily** back up to the cap, so small paragraphs travel together. When a
     chunk is full, the next one starts with the previous chunk's last paragraph if it is small (≤ the
     overlap budget): a small paragraph-level overlap.
3. **Title prefix.** The embedded text is `title + "\n\n" + content`, so every chunk of a long article
   still says what it is about. The title is not stored inside `content`: the `tsv` column already
   indexes the title (weight A) separately from the content (weight B).
4. **Only current, active versions have chunks.** Every write replaces the article's chunks in the same
   transaction that moves `current_version_id` (`replaceChunks`), so chunks never drift from the text.
   Archived versions get none (`prepareChunks` returns `[]`), so they can never be cited.

## The cap: 512 tokens (overlap 64)

- ~2× the largest seed article, so every seed article stays a single chunk with room for growth.
- Small enough that one vector still represents one topic: a single embedding of a long, multi-topic
  article blurs its parts and retrieves poorly.
- Keeps the answer graph's cost bounded: grading sees all candidates in one call, so 8 chunks × 512
  tokens ≈ 4k tokens of sources at most, inside the ~10k worst-case input budget per question (D7).
- Far below `gemini-embedding-001`'s 2,048-token input limit, so nothing is silently truncated.

Both values are constants (`CHUNK_MAX_TOKENS`, `CHUNK_OVERLAP_TOKENS`) and can be overridden per call
(`ChunkerOptions`); they are not env variables because changing them requires re-chunking (run the
backfill after deleting the chunks).

## Fallbacks

| Situation                                | What happens                                                        |
| ---------------------------------------- | ------------------------------------------------------------------- |
| Body under the cap (all current data)    | One chunk.                                                          |
| No headings, one giant paragraph         | Recursive splitter: lines → words, with overlap.                    |
| Code block or table larger than the cap  | Kept whole as its own chunk (atomic beats the cap).                 |
| Unclosed code fence                      | Everything after it is one code block (never split inside).         |
| Empty body                               | No chunks.                                                          |
| No API key / embedding failure (C1)      | Chunks stored with `embedding = NULL`: keyword-searchable at once.  |
| Backfill: retryable (429, 5xx, network)  | Throws `EmbeddingUnavailableError`: the job retries with backoff.   |
| Backfill: fatal (bad key, other 4xx)     | Logged at error level, no throw; chunks stay `NULL` (pending).      |
| Wrong-sized or empty vector from the API | Treated as a failure: `NULL`, backfilled later; logged with counts. |

## Functions

- `prepareChunks({ title, bodyMd, status })` — pure: content → chunks (no I/O, no model). Chunks carry
  no ids, so they can be prepared before the new version row exists.
- `embedChunks(deps, chunks)` — used by the test fixtures (production writes never embed inline,
  C14); never throws, `null` embeddings on failure.
- `replaceChunks(tx, articleId, versionId, chunks)` — inside the publishing transaction, once the
  version is inserted; stores the chunks under that article and version.
- `backfill(deps)` — idempotent and self-healing: removes chunks of non-current/archived versions,
  creates chunks for current active versions that have none (the seed creates none; no LLM needed), then
  embeds NULL embeddings in batches when a key is configured, saving each batch as it goes. A batch that
  still fails after the call-level retries (`llm/retry.ts`) either throws `EmbeddingUnavailableError`
  (retryable: the job is retried and resumes, earlier batches stay embedded) or, for a fatal error
  (`isRetryableLlmError` false), is logged at error level and stops the run without throwing: the
  chunks stay keyword-searchable and `/api/status` keeps counting them as pending.
- `countPendingEmbeddings(db)` — for `GET /api/status`.
