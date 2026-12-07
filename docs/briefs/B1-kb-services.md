# B1: KB services (versioning, review actions, read models)

Model: Sonnet · Read `docs/briefs/README.md` first.

## Goal
Implement every function stubbed in `packages/core/src/kb/index.ts`: the read models the API serves, and every versioned write (manual edit, archive, rollback, accept / edit-and-accept / reject, regenerate request, supersede). This is the heart of "every change creates a new version; never silently overwrite".

## You own
- `packages/core/src/kb/**` (keep `versioning.ts`'s `lockArticleForWrite` / `toOutdatedOnVersionConflict` as the write recipe)
- `packages/core/test/**` files for kb, and the step file `packages/core/test/specs/review-and-versioning.spec.ts`

## Build
- **Read models:** `listArticles` (keyword `q` over title + body, category/status filters, pagination, `pendingProposals` count), `getArticle`, `listArticleVersions`, `getArticleVersion`, `listProposals` (filters), `getProposal` (computes `isOutdated` at read time, C4; includes base content for diffing, applied lessons, warnings, trace), `listChanges` (with proposal counts per status), `getChange`, `getLessons`.
- **Writes**, all following the write recipe in `docs/data-model.md` (row lock → compare base → insert version → move pointer → replace chunks with null embeddings → enqueue `backfill-embeddings` in the same transaction with a singleton key; **never call the embedding API**, C14):
  - `editArticle`, `archiveArticle` (version with status archived, chunks removed), `rollbackArticle` (new version copied from an old one, `rolled_back_from_version_id`).
  - `acceptProposal`: lock the proposal (`FOR UPDATE`), must be pending (`NotPendingError`); update/archive → `lockArticleForWrite` on the base (`OutdatedError`); create → new article id from `nextArticleId(tx)`. Publishes `proposed` as stored, or the reviewer's edited content (`reviewer_edited`); never re-applies edits. After commit, edit-and-accept enqueues `extract-lesson` (kind `edited`, C8).
  - `rejectProposal`: optional reason (C8); a non-empty reason enqueues `extract-lesson` (kind `rejected`); no reason → no lesson.
  - `requestRegenerate`: enqueue `regenerate-proposal` (async, 202).
  - `markSupersededForChange`: pending proposals of a corrected change → `superseded` (used by B4 and B3).
- Enqueue jobs through `deps.queue` with `{ executor: toPgBossDb(tx) }` when inside a transaction.

## Acceptance
- `specs/review-and-versioning.feature`: all `@deterministic` scenarios implemented and passing.
- Integration tests: concurrent writes on the same base (one wins, one 409), accept on an outdated base → 409, accept/reject on a non-pending proposal → 409, archived article never returned by retrieval, rollback restores archived content, chunks of the new version have null embeddings and a `backfill-embeddings` job is enqueued in the same transaction (rolls back with it).

## Not yours
HTTP routes (B5), the job handlers that run lesson extraction / regeneration / backfill (B3 wires, B4 implements), the UI.
