/**
 * KB services (owner: B1, `core/kb/`). Read models for the API and every versioned write (D6, D11).
 *
 * Rules every write follows (docs/data-model.md, "Write recipe"; `publishVersionFixture` in
 * `@kb/core/testing` is a working example):
 * - Chunks: `prepareChunks` (pure, no I/O). Writes NEVER call the embedding API (C14): chunks are
 *   stored with null embeddings and the worker embeds them asynchronously. Archived versions get no
 *   chunks.
 * - In ONE transaction: `lockArticleForWrite(tx, articleId, baseVersionId)` (row lock + optimistic
 *   check → `OutdatedError`, 409) returns the next version number; insert the version (append-only),
 *   move `articles.current_version_id`, then `replaceChunks(tx, …)`, so the new version is
 *   keyword-searchable the moment it commits, and enqueue `backfill-embeddings` in the same
 *   transaction (`{ executor: toPgBossDb(tx), singletonKey }`) so the vector leg catches up in seconds.
 * - Wrap the transaction in `catch (error) { throw await toOutdatedOnVersionConflict(…) }`: a
 *   UNIQUE(article_id, version_no) violation is reported as `OutdatedError` too, never a 500.
 * - Errors: `NotFoundError`, `OutdatedError`, `NotPendingError` from `../errors.ts` (mapped to the
 *   `@kb/shared` error codes by the API).
 */
import type { DbExecutor } from '@kb/db';
import type {
  AcceptProposalRequest,
  ArchiveArticleRequest,
  ArticleDetail,
  ArticleListResponse,
  ArticleVersion,
  ArticleVersionsResponse,
  ChangeListResponse,
  Lesson,
  ListArticlesQuery,
  ListChangesQuery,
  ListProposalsQuery,
  ProductChange,
  Proposal,
  ProposalListResponse,
  RegenerateProposalRequest,
  RegenerateProposalResponse,
  RejectProposalRequest,
  RollbackArticleRequest,
  UpdateArticleRequest,
} from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotImplementedError } from '../errors.ts';

export { NotFoundError, NotPendingError, OutdatedError } from '../errors.ts';
export { lockArticleForWrite, toOutdatedOnVersionConflict } from './versioning.ts';

const OWNER = 'B1 (core/kb)' as const;

// --- Read models ---------------------------------------------------------------------------------

/**
 * GET /api/articles. Current version of every article (active and archived), filtered by `category`
 * and `status` (the current version's), `q` = keyword search over title + body (full-text, works
 * without an LLM key), paginated, ordered by id. `pendingProposals` = count of the article's proposals
 * with status `pending`, derived at read time (C12).
 * Specs: runtime.feature "The library loads the seeded articles".
 */
export function listArticles(
  _deps: CoreDeps,
  _query: ListArticlesQuery,
): Promise<ArticleListResponse> {
  throw new NotImplementedError('kb.listArticles', OWNER);
}

/** GET /api/articles/:id (incl. `pendingProposals`, as in `listArticles`). Throws `NotFoundError('article')`. */
export function getArticle(_deps: CoreDeps, _articleId: string): Promise<ArticleDetail> {
  throw new NotImplementedError('kb.getArticle', OWNER);
}

/**
 * GET /api/articles/:id/versions — newest first, without bodies. Throws `NotFoundError('article')`.
 * Specs: review-and-versioning.feature history assertions, runtime.feature "Editing, history and
 * rollback work without a key".
 */
export function listArticleVersions(
  _deps: CoreDeps,
  _articleId: string,
): Promise<ArticleVersionsResponse> {
  throw new NotImplementedError('kb.listArticleVersions', OWNER);
}

/** GET /api/articles/:id/versions/:versionId. Throws `NotFoundError('version')` if not of that article. */
export function getArticleVersion(
  _deps: CoreDeps,
  _articleId: string,
  _versionId: string,
): Promise<ArticleVersion> {
  throw new NotImplementedError('kb.getArticleVersion', OWNER);
}

/**
 * GET /api/proposals — newest first, without `trace`. Each proposal includes its change ref, target
 * article, base and current version refs, base content (for diffs), applied lessons, warnings, and
 * `isOutdated` computed at read time (C4): `status = pending && baseVersionId ≠ current_version_id`.
 * Specs: review-and-versioning.feature "A proposal drafted against an older version is shown as
 * outdated".
 */
export function listProposals(
  _deps: CoreDeps,
  _query: ListProposalsQuery,
): Promise<ProposalListResponse> {
  throw new NotImplementedError('kb.listProposals', OWNER);
}

/** GET /api/proposals/:id — like `listProposals` items, plus `trace`. Throws `NotFoundError('proposal')`. */
export function getProposal(_deps: CoreDeps, _proposalId: string): Promise<Proposal> {
  throw new NotImplementedError('kb.getProposal', OWNER);
}

/**
 * GET /api/changes — newest `publishedAt` first, filtered by status, each with `supersedes` ref and
 * `proposalCounts` per status. Specs: change-intake.feature (status shown on the Changes page),
 * runtime.feature "Product changes are kept and wait for AI".
 */
export function listChanges(
  _deps: CoreDeps,
  _query: ListChangesQuery,
): Promise<ChangeListResponse> {
  throw new NotImplementedError('kb.listChanges', OWNER);
}

/** GET /api/changes/:id. Throws `NotFoundError('change')`. */
export function getChange(_deps: CoreDeps, _changeId: string): Promise<ProductChange> {
  throw new NotImplementedError('kb.getChange', OWNER);
}

/** Lessons by id (with their sources), in the order of `ids`; unknown ids are skipped. */
export function getLessons(_deps: CoreDeps, _ids: readonly string[]): Promise<Lesson[]> {
  throw new NotImplementedError('kb.getLessons', OWNER);
}

// --- Writes --------------------------------------------------------------------------------------

/**
 * PUT /api/articles/:id — manual edit: new version (source `manual`, author, note), optimistic lock on
 * `baseVersionId`. Keeps the current version's status (an archived article stays archived and gets no
 * chunks; restoring an archived article is a rollback).
 * Throws `NotFoundError`, `OutdatedError`.
 * Specs: review-and-versioning.feature "Two editors can't overwrite each other", "A manual edit made
 * after drafting also makes a proposal outdated"; runtime.feature "Editing, history and rollback work
 * without a key", "A manual edit is keyword-searchable straight away without a key".
 */
export function editArticle(
  _deps: CoreDeps,
  _articleId: string,
  _request: UpdateArticleRequest,
): Promise<ArticleDetail> {
  throw new NotImplementedError('kb.editArticle', OWNER);
}

/**
 * POST /api/articles/:id/archive — new version with status `archived` (content copied), chunks
 * removed so it can never be cited (D6). Throws `NotFoundError`, `OutdatedError`.
 * Specs: review-and-versioning.feature "Archived articles stay in history but can never be cited".
 */
export function archiveArticle(
  _deps: CoreDeps,
  _articleId: string,
  _request: ArchiveArticleRequest,
): Promise<ArticleDetail> {
  throw new NotImplementedError('kb.archiveArticle', OWNER);
}

/**
 * POST /api/articles/:id/rollback — new version copied from `toVersionId` (source `rollback`,
 * `rolledBackFromVersionId` set; status copied too, so rolling back an archive restores the article).
 * Throws `NotFoundError` (article, or version not of this article), `OutdatedError`.
 * Specs: review-and-versioning.feature "Rollback creates a new version copied from an older one",
 * "Rolling back an archive restores the article"; runtime.feature "Editing, history and rollback work
 * without a key".
 */
export function rollbackArticle(
  _deps: CoreDeps,
  _articleId: string,
  _request: RollbackArticleRequest,
): Promise<ArticleDetail> {
  throw new NotImplementedError('kb.rollbackArticle', OWNER);
}

/**
 * POST /api/proposals/:id/accept (D11). In ONE transaction (no embedding call, C14): lock
 * the proposal row (`FOR UPDATE`) and check it is pending (`NotPendingError`); `lockArticleForWrite`
 * on the base version (`OutdatedError`), or for `create` insert a new article with id
 * `nextArticleId(tx)` from `@kb/db`; insert the version (source `proposal`, `proposal_id`, author =
 * reviewer), replace chunks, enqueue `backfill-embeddings`, mark the proposal accepted (`resulting_version_id`, reviewer, reviewedAt,
 * `reviewer_edited` when `request.edited` is given). Publishes `proposed` as stored (or the
 * reviewer's `edited` content): `edits` were already applied to build `proposed` at draft time and are
 * never re-applied. After commit: edit-and-accept enqueues
 * `extract-lesson` with kind `edited` (C8). Returns the updated proposal.
 * Specs: review-and-versioning.feature "Accepting a proposal publishes a new version immediately",
 * "Each proposal type is applied as a new version", "Edit-and-accept publishes the reviewer's
 * wording", "Only pending proposals can be reviewed", "Accepting an outdated proposal is refused
 * instead of overwriting", "An accepted proposal goes live even when embedding fails";
 * learning-loop.feature "Rejections with a reason and edits queue lesson extraction, nothing else does".
 */
export function acceptProposal(
  _deps: CoreDeps,
  _proposalId: string,
  _request: AcceptProposalRequest,
): Promise<Proposal> {
  throw new NotImplementedError('kb.acceptProposal', OWNER);
}

/**
 * POST /api/proposals/:id/reject — status `rejected`, reviewer, optional reason; the article is left
 * as is (C7). With a reason, enqueue `extract-lesson` (kind `rejected`); without, nothing (C8).
 * Throws `NotFoundError`, `NotPendingError`.
 * Specs: review-and-versioning.feature "Rejecting records the reviewer's reason and leaves the article
 * unchanged", "A reason is optional when rejecting"; learning-loop.feature (queue outline).
 */
export function rejectProposal(
  _deps: CoreDeps,
  _proposalId: string,
  _request: RejectProposalRequest,
): Promise<Proposal> {
  throw new NotImplementedError('kb.rejectProposal', OWNER);
}

/**
 * POST /api/proposals/:id/regenerate (C4) — checks the proposal exists and is pending
 * (`NotPendingError`), requires an LLM (`LlmNotConfiguredError`), enqueues `regenerate-proposal`
 * (singleton per proposal) and returns `{ proposalId, queued: true }`. The worker's
 * `changes.regenerateProposal` creates the new proposal and supersedes this one.
 * Specs: review-and-versioning.feature "Regenerating replaces an outdated proposal with a new one".
 */
export function requestRegenerate(
  _deps: CoreDeps,
  _proposalId: string,
  _request: RegenerateProposalRequest,
): Promise<RegenerateProposalResponse> {
  throw new NotImplementedError('kb.requestRegenerate', OWNER);
}

/**
 * Marks every PENDING proposal of `changeId` as `superseded` (a correcting change arrived, D9);
 * accepted and rejected ones stay. Runs on the given executor so the change graph can call it inside
 * its own transaction. Returns how many proposals were superseded.
 * Specs: proposals.feature "Only pending proposals are superseded by a correction".
 */
export function markSupersededForChange(_executor: DbExecutor, _changeId: string): Promise<number> {
  throw new NotImplementedError('kb.markSupersededForChange', OWNER);
}
