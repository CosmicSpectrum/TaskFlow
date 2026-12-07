# Worker

Runs every background job (D5). The queue is pg-boss, stored in the `pgboss` schema of the application
database and used through the `JobQueue` interface of `@kb/core`.

At start-up it registers the handlers, schedules the feed poll (`FEED_POLL_CRON`), queues one
embedding backfill and queues every change that was waiting for AI (C2).

## Jobs and retry policy

Defined in [`packages/core/src/queue/policies.ts`](../../packages/core/src/queue/policies.ts).

| Job                   | Runs                              | Retries | Delay between attempts       | Time limit per attempt | After the final failure                                                           |
| --------------------- | --------------------------------- | ------- | ---------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `poll-feed`           | `intake.pollFeed`                 | 0       | none: the next poll retries  | 60 s                   | Nothing is lost: the cursor did not move, so the next poll reads the same items.  |
| `process-change`      | `changes.processChange` (B4)      | 3       | from 30 s, doubling (jitter) | 15 min                 | The change becomes `failed` with the error; the job is copied to `dead-letter`.   |
| `regenerate-proposal` | `changes.regenerateProposal` (B4) | 3       | from 30 s, doubling (jitter) | 15 min                 | `dead-letter`. The old proposal stays pending; the reviewer can ask again.        |
| `extract-lesson`      | `lessons.extractLesson` (B4)      | 3       | from 30 s, doubling (jitter) | 15 min                 | `dead-letter`. No lesson; the feedback stays on the proposal.                     |
| `backfill-embeddings` | `indexing.backfill`               | 5       | from 30 s, doubling, ≤10 min | 15 min                 | `dead-letter`. Chunks stay keyword-searchable; the next write or restart retries. |

Delays are capped at 10 minutes. These retries sit on top of the per-call retries of the model client.

## Duplicates and concurrency

- A singleton key per change / proposal keeps one queued or running job of each.
- `backfill-embeddings` keeps one **waiting** job, even while one runs: content written during a run
  is not missed.
- `process-change`, `regenerate-proposal` and `extract-lesson` each run `WORKER_CONCURRENCY` jobs in
  parallel (default 2); `poll-feed` and `backfill-embeddings` run one at a time.
- Each product change is stored once (`UNIQUE(source, external_id)`), and its job is inserted in the
  same transaction as the row.

## Without an API key

Changes are stored as `waiting_for_ai`. The AI jobs are not consumed, so anything already queued waits
for a restart with a key. Polling and chunking still run.

## Shutdown and limits

On `SIGTERM` the worker waits up to 8 s for running jobs, then fails the unfinished ones so they are
retried. A job whose process dies mid-run is retried after its time limit. In both cases, if it was
the last attempt, the change stays `processing` because no handler is left to mark it `failed`.

## Health

The container is healthy while `/tmp/kb-worker-heartbeat` is rewritten (every 10 s).
