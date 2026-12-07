/**
 * KB services (owner: B1, `core/kb/`). Read models for the API and every versioned write (D6, D11).
 *
 * Every write follows one recipe (docs/data-model.md), in ONE transaction:
 * `lockArticleForWrite` (row lock + base-version check → `OutdatedError`, 409), then `publishVersion`
 * (append the version, move `articles.current_version_id`, replace the chunks with null embeddings,
 * enqueue `backfill-embeddings`). Writes never call the embedding API (C14).
 * `toOutdatedOnVersionConflict` turns a duplicate version number into `OutdatedError`, never a 500.
 *
 * Errors are `CoreError`s; the API maps them to the `@kb/shared` error codes.
 */
export { NotFoundError, NotPendingError, OutdatedError } from '../errors.ts';
export { InvalidReviewError } from './errors.ts';
export { lockArticleForWrite, toOutdatedOnVersionConflict } from './versioning.ts';

export {
  archiveArticle,
  editArticle,
  getArticle,
  getArticleVersion,
  listArticleVersions,
  listArticles,
  rollbackArticle,
} from './articles.ts';
export { getChange, listChanges } from './changes.ts';
export { getLessons } from './lessons.ts';
export { getProposal, listProposals } from './proposals.ts';
export {
  acceptProposal,
  markSupersededForChange,
  rejectProposal,
  requestRegenerate,
} from './review.ts';
