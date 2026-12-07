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
| `process-change`      | `changes.processChange` (B4)      | 3       | from 30 s, doubling (jitter) | 30 min                 | The change becomes `failed` with the reason (see below).                          |
| `regenerate-proposal` | `changes.regenerateProposal` (B4) | 3       | from 30 s, doubling (jitter) | 30 min                 | `dead-letter`. The old proposal stays pending; the reviewer can ask again.        |
| `extract-lesson`      | `lessons.extractLesson` (B4)      | 3       | from 30 s, doubling (jitter) | 30 min                 | `dead-letter`. No lesson; the feedback stays on the proposal.                     |
| `backfill-embeddings` | `indexing.backfill`               | 5       | from 30 s, doubling, ≤10 min | 15 min                 | `dead-letter`. Chunks stay keyword-searchable; the next write or restart retries. |

Delays are capped at 10 minutes. These retries sit on top of the per-call retries of the model client.

## Concurrency

`WORKER_CONCURRENCY` (default 2) is the **total** number of AI jobs one worker runs at once, across
`process-change`, `regenerate-proposal` and `extract-lesson` combined (C16). It is also the brake on
the model provider. **At scale, the total is replicas × `WORKER_CONCURRENCY`.** `poll-feed` and
`backfill-embeddings` run one at a time each, outside this limit.

The limit is held in the worker process, while pg-boss fetches per job type. So up to
3 × `WORKER_CONCURRENCY` jobs can be fetched, and those over the limit wait for a slot. A waiting job
already counts as running: its time limit has started (hence 30 minutes), and a shutdown fails it too,
using one of its attempts.

## Duplicates

- A singleton key per change / proposal keeps one queued or running job of each.
- `backfill-embeddings` keeps one **waiting** job, even while one runs: content written during a run
  is not missed.
- Each product change is stored once (`UNIQUE(source, external_id)`), and its job is inserted in the
  same transaction as the row.

## When `process-change` fails for good

The handler marks the change `failed` on its last attempt. If that attempt never reports (time limit,
crashed process, shutdown) the job lands in `process-change-dead-letter`, which the worker consumes:
a change still `received` or `processing` becomes `failed` with the reason. A crash is noticed when the
time limit expires. The other jobs' dead letters stay in `dead-letter` for inspection.

## Without an API key

Changes are stored as `waiting_for_ai`. The AI jobs are not consumed, so anything already queued waits
for a restart with a key. Polling and chunking still run.

## Shutdown

On `SIGTERM` the worker waits up to 8 s for running jobs, then fails the unfinished ones so they are
retried (or dead-lettered, after the last attempt).

## Enqueue-only processes

A process that only enqueues (the API) creates the queue with `producerOnly: true`, so it runs no
maintenance or cron loops. Maintenance, including time limits, is then the worker's job alone.

## Health

The container is healthy while `/tmp/kb-worker-heartbeat` is rewritten (every 10 s).
