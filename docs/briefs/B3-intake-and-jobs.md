# B3: Intake, mock feed, queue and worker

Model: Sonnet · Read `docs/briefs/README.md` first.

## Goal
Make product changes arrive and get processed exactly once: the mock release-notes feed, the poller, manual intake, the pg-boss queue and the worker that runs every job.

## You own
- `apps/changelog-mock/**`, `apps/worker/**`, `packages/core/src/intake/**`, the pg-boss implementation in `packages/core/src/queue/**` (keep the existing interface)
- Tests for them, and the step files `packages/core/test/specs/change-intake.spec.ts` and `runtime.spec.ts`

## Build (D5, D8, C2, C14)
- **changelog-mock:** serves `data/taskflow-product-changes.csv` as `GET /changes?after=<cursor>`, releasing rows in **`published_at` order** (CHG-004 before CHG-003), one every `FEED_RELEASE_INTERVAL_SECONDS` after startup (0 = all at once). Shape from `FeedPageSchema` in `core/intake`.
- **Intake (`core/intake`):** `pollFeed` / `ingestFeedItems`: `INSERT … ON CONFLICT DO NOTHING` on `(source, external_id)`; only newly inserted rows get a `process-change` job, **in the same transaction** (`toPgBossDb(tx)`); `feed_cursors` updated as an optimization. Detect explicit change-id references (e.g. "CHG-001") with `referencedChangeIds` and set `supersedes_change_id`. `submitManualChange` (source `manual`, external id uuid, same job). Without a key: status `waiting_for_ai`, no job (C2); `enqueueWaitingChanges` queues them once when the worker starts with a key.
- **pg-boss implementation of `JobQueue`:** `start`, `stop`, `enqueue` (singleton keys, transactional executor), `work` (concurrency `WORKER_CONCURRENCY`, passes `attempt` / `isLastAttempt`), `schedule`. **Explicit retry policy per job** (retry limit, delay, backoff, what happens after the final failure), documented in `apps/worker/README.md`. `process-change` sets the change to `failed` with the error on its last attempt.
- **Worker:** registers handlers for `poll-feed` (scheduled, `FEED_POLL_CRON`), `process-change` (calls B4's `processChange`), `regenerate-proposal` (B4's `regenerateProposal`), `extract-lesson` (B4's `extractLesson`), `backfill-embeddings` (core `backfill`; a retryable error rethrows so pg-boss retries). Runs `backfill` and `enqueueWaitingChanges` at startup. Replace the keep-alive placeholder; keep the heartbeat healthcheck and graceful shutdown.
- B4's functions are stubs until B4 merges: wire them anyway; your tests use fakes.

## Acceptance
- `specs/change-intake.feature` and `specs/runtime.feature`: `@deterministic` scenarios passing (incl. "each change processed once" when polled twice, manual change gets the same job, waiting-for-AI and queued-once-when-a-key-appears).
- Integration test with real pg-boss: change row + job commit or roll back together.
- `docker compose up` with no `.env`: feed releases changes, worker stores them as `waiting_for_ai`, all services healthy.

## Not yours
What `processChange` does (B4), HTTP routes (B5), UI (B6).
