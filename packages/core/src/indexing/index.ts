import { type DbExecutor, articleChunks, articleVersions, articles } from '@kb/db';
import { and, asc, count, eq, gt, isNull, notExists, sql } from '@kb/db/orm';
import type { VersionStatus } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { validEmbeddingsOrNull } from '../llm/embeddings.ts';
import { isRetryableLlmError } from '../llm/retry.ts';
import { type ChunkerOptions, chunkEmbeddingText, splitArticleBody } from './chunker.ts';

export {
  CHUNK_MAX_TOKENS,
  CHUNK_OVERLAP_TOKENS,
  type ChunkerOptions,
  chunkEmbeddingText,
  splitArticleBody,
} from './chunker.ts';

/** The version content the chunker needs. */
export interface VersionToIndex {
  title: string;
  bodyMd: string;
  status: VersionStatus;
}

/**
 * A chunk ready to be embedded and stored. It carries no article or version id: the version may not
 * exist yet when chunks are prepared, so `replaceChunks` attaches both.
 */
export interface PreparedChunk {
  ordinal: number;
  title: string;
  /** Always null since D7 was revised (no heading-aware splitting); the column stays for later. */
  heading: string | null;
  content: string;
  /** What gets embedded: title + blank line + content (`chunkEmbeddingText`). Not stored. */
  embeddingText: string;
}

/** A prepared chunk with its embedding, or `null` when it could not be embedded (C1). */
export interface EmbeddedChunk extends PreparedChunk {
  embedding: number[] | null;
}

/**
 * Splits a version into chunks (D7 revised: one chunk per article unless it exceeds the token cap).
 * Pure: no I/O, no model calls. Archived versions get no chunks (they must never be cited).
 */
export async function prepareChunks(
  version: VersionToIndex,
  options: ChunkerOptions = {},
): Promise<PreparedChunk[]> {
  if (version.status !== 'active') return [];
  const pieces = await splitArticleBody(version.bodyMd, options);
  return pieces.map((content, ordinal) => ({
    ordinal,
    title: version.title,
    heading: null,
    content,
    embeddingText: chunkEmbeddingText(version.title, content),
  }));
}

/**
 * Embeds chunk texts (document task type). Call it OUTSIDE any transaction. Never throws (C1):
 * without an API key, or when the provider fails, every embedding is `null`; a vector of the wrong
 * size is also turned into `null`. The worker's backfill fills them in later.
 */
export async function embedChunks(
  deps: Pick<CoreDeps, 'models' | 'logger'>,
  chunks: readonly PreparedChunk[],
): Promise<EmbeddedChunk[]> {
  const texts = chunks.map((c) => c.embeddingText);
  let vectors: (number[] | null)[] = texts.map(() => null);
  if (deps.models.configured) {
    try {
      vectors = await embedDocuments(deps, texts);
    } catch (error) {
      deps.logger.warn(
        { err: error, total: texts.length },
        'embedding failed; chunks are stored without embeddings and backfilled later',
      );
    }
  }
  return chunks.map((chunk, i) => ({ ...chunk, embedding: vectors[i] ?? null }));
}

/**
 * Document embeddings for `texts`, `null` per empty or wrong-sized vector. Throws the provider's
 * error when the call still fails after the call-level retries (`llm/retry.ts`).
 */
async function embedDocuments(
  deps: Pick<CoreDeps, 'models' | 'logger'>,
  texts: readonly string[],
): Promise<(number[] | null)[]> {
  if (texts.length === 0) return [];
  const vectors = await deps.models.embeddings('document').embedDocuments([...texts]);
  return validEmbeddingsOrNull(deps.logger, 'document', texts.length, vectors);
}

/**
 * Thrown by `backfill` when embedding fails with a retryable error (rate limit, 5xx, network) even
 * after the call-level retries. The job fails, so the queue retries it with backoff; chunks embedded
 * before the failure stay embedded. `cause` is the provider's error.
 */
export class EmbeddingUnavailableError extends Error {
  constructor(cause: unknown) {
    super('embedding provider unavailable; the backfill will be retried', { cause });
    this.name = 'EmbeddingUnavailableError';
  }
}

/**
 * Replaces an article's chunks with `chunks`, stored as chunks of `versionId`. For use INSIDE the
 * transaction that moves `articles.current_version_id` (accept, edit, rollback, archive), so retrieval
 * switches to the new version atomically. Pass `[]` for an archived version: its chunks are just
 * deleted. Chunks may be `PreparedChunk`s (embedding NULL) or `EmbeddedChunk`s.
 */
export async function replaceChunks(
  tx: DbExecutor,
  articleId: string,
  versionId: string,
  chunks: readonly (PreparedChunk | EmbeddedChunk)[],
): Promise<void> {
  await tx.delete(articleChunks).where(eq(articleChunks.articleId, articleId));
  if (chunks.length === 0) return;
  await tx.insert(articleChunks).values(
    chunks.map((chunk) => ({
      articleId,
      versionId,
      ordinal: chunk.ordinal,
      title: chunk.title,
      heading: chunk.heading,
      content: chunk.content,
      embedding: 'embedding' in chunk ? chunk.embedding : null,
    })),
  );
}

/** Number of current chunks waiting for an embedding (`SystemStatus.embeddingsPending`). */
export async function countPendingEmbeddings(db: DbExecutor): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(articleChunks)
    .where(isNull(articleChunks.embedding));
  return row?.n ?? 0;
}

export interface BackfillOptions {
  /** Chunks embedded per provider call (Gemini allows up to 100 per batch request). */
  batchSize?: number;
  chunker?: ChunkerOptions;
}

export interface BackfillResult {
  /** Stale chunks removed (non-current or archived versions). */
  chunksDeleted: number;
  /** Chunks created for current active versions that had none. */
  chunksCreated: number;
  /** Chunks that received an embedding in this run. */
  embedded: number;
  /** Chunks whose embedding failed in this run (left NULL, still keyword-searchable). */
  failed: number;
  /** True when no key is configured, so embedding was skipped. */
  embeddingSkipped: boolean;
  /** Chunks still without an embedding after this run. */
  pending: number;
}

/** Default embedding batch size for the backfill. */
export const BACKFILL_BATCH_SIZE = 50;

/**
 * Idempotent, self-healing index backfill (worker job `backfill-embeddings`, also run at worker start):
 *
 * 1. Deletes chunks that don't belong to an article's current, active version (invariant:
 *    `article_chunks` only holds current versions of active articles).
 * 2. Creates chunks (embedding NULL) for every current active version that has none: the seed creates
 *    no chunks. Needs no LLM.
 * 3. If a key is configured, embeds every chunk with a NULL embedding in batches, each batch saved
 *    as soon as it is embedded. When a batch fails after the call-level retries:
 *    - retryable error (rate limit, 5xx, network): throws `EmbeddingUnavailableError`, so the job is
 *      retried with backoff and continues where this run stopped;
 *    - fatal error (bad key, wrong model, other 4xx): logs it at error level and stops without
 *      throwing (retrying cannot help); the chunks stay NULL and are counted as pending.
 *    A batch whose vectors are all invalid also stops the run (logged as a warning).
 *
 * Safe to run concurrently with writes: step 2 locks the article row and re-checks its current
 * version, and step 3 only fills embeddings that are still NULL.
 */
export async function backfill(
  deps: Pick<CoreDeps, 'db' | 'models' | 'logger'>,
  options: BackfillOptions = {},
): Promise<BackfillResult> {
  const { db, logger } = deps;
  const batchSize = options.batchSize ?? BACKFILL_BATCH_SIZE;

  // 1. Stale chunks.
  const deleted = await db.execute(sql`
    DELETE FROM ${articleChunks} c
    USING ${articles} a, ${articleVersions} v
    WHERE c.article_id = a.id
      AND v.id = a.current_version_id
      AND (c.version_id <> a.current_version_id OR v.status <> 'active')
  `);
  const chunksDeleted = deleted.rowCount ?? 0;

  // 2. Missing chunks.
  const missing = await db
    .select({
      articleId: articles.id,
      versionId: articleVersions.id,
      title: articleVersions.title,
      bodyMd: articleVersions.bodyMd,
      status: articleVersions.status,
    })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(
      and(
        eq(articleVersions.status, 'active'),
        notExists(
          db
            .select({ one: sql`1` })
            .from(articleChunks)
            .where(eq(articleChunks.versionId, articleVersions.id)),
        ),
      ),
    )
    .orderBy(asc(articles.id));

  let chunksCreated = 0;
  for (const version of missing) {
    const chunks = await prepareChunks(version, options.chunker);
    chunksCreated += await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ currentVersionId: articles.currentVersionId })
        .from(articles)
        .where(eq(articles.id, version.articleId))
        .for('update');
      if (locked?.currentVersionId !== version.versionId) return 0; // moved on meanwhile
      const existing = await tx
        .select({ n: count() })
        .from(articleChunks)
        .where(eq(articleChunks.versionId, version.versionId));
      if ((existing[0]?.n ?? 0) > 0) return 0; // created concurrently
      await replaceChunks(tx, version.articleId, version.versionId, chunks);
      return chunks.length;
    });
  }

  // 3. Missing embeddings.
  let embedded = 0;
  let failed = 0;
  const embeddingSkipped = !deps.models.configured;
  if (!embeddingSkipped) {
    let lastId: string | undefined;
    for (;;) {
      const batch = await db
        .select({
          id: articleChunks.id,
          title: articleChunks.title,
          content: articleChunks.content,
        })
        .from(articleChunks)
        .where(
          and(
            isNull(articleChunks.embedding),
            lastId === undefined ? undefined : gt(articleChunks.id, lastId),
          ),
        )
        .orderBy(asc(articleChunks.id))
        .limit(batchSize);
      if (batch.length === 0) break;
      lastId = batch[batch.length - 1]?.id;

      let vectors: (number[] | null)[];
      try {
        vectors = await embedDocuments(
          deps,
          batch.map((c) => chunkEmbeddingText(c.title, c.content)),
        );
      } catch (error) {
        if (isRetryableLlmError(error)) throw new EmbeddingUnavailableError(error);
        logger.error(
          { err: error, batch: batch.length },
          'embedding backfill stopped: the provider rejected the request (check the API key and model); chunks stay keyword-only',
        );
        failed += batch.length;
        break;
      }
      let batchEmbedded = 0;
      for (const [i, chunk] of batch.entries()) {
        const vector = vectors[i];
        if (!vector) continue;
        const updated = await db
          .update(articleChunks)
          .set({ embedding: vector })
          .where(and(eq(articleChunks.id, chunk.id), isNull(articleChunks.embedding)));
        batchEmbedded += updated.rowCount ?? 0;
      }
      embedded += batchEmbedded;
      failed += batch.length - batchEmbedded;
      if (batchEmbedded === 0) {
        logger.warn({ batch: batch.length }, 'embedding backfill stopped: a whole batch failed');
        break;
      }
    }
  }

  const pending = await countPendingEmbeddings(db);
  const result: BackfillResult = {
    chunksDeleted,
    chunksCreated,
    embedded,
    failed,
    embeddingSkipped,
    pending,
  };
  logger.info({ ...result }, 'index backfill finished');
  return result;
}
