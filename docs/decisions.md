# Decision log

The decisions behind the code, by ID. Code comments cite these IDs. `D` = initial design,
`C` = changes made while building and measuring.

## Foundations

**D1. Stack.** pnpm monorepo, TypeScript strict, Vitest, ESLint, Prettier. Apps: `api`, `worker`,
`web`, `changelog-mock`. Packages: `shared` (API contracts), `db` (tables, migrations, seed), `core`
(AI and domain logic, shared by api, worker and eval).

- API: considered Express + zod-to-openapi, NestJS, tRPC → chose Fastify with a zod type provider
  and OpenAPI docs at `/api/docs`.
- Web: considered SWR, Chakra, monday's Vibe → chose React, Vite, TanStack Query, antd.

**D2. Storage.** Considered SQLite + sqlite-vec, Postgres + a separate vector DB, Prisma → chose
Postgres 17 + pgvector via Drizzle. Hybrid search is one SQL query.

**D5. Runtime and jobs.** Considered Kafka, BullMQ, cron with status flags → chose pg-boss (a
Postgres-backed queue) behind a small queue interface, in a separate worker process. A change and its
job are written in one transaction. `WORKER_CONCURRENCY` (default 2, C16) caps parallel AI jobs.

**C17. Dependency injection.** Considered AsyncLocalStorage → chose an explicit `CoreDeps` object
(`db`, `models`, `queue`, `config`, `logger`, `clock`) passed to every core function.

## AI design

**D3. Explicit graphs.** Considered a ReAct agent with search tools → chose two fixed LangGraph.js
graphs (answer, change) with bounded loops. Code owns control flow. Human review is a database queue,
not a paused graph.

**D4. A model per task.** Each task maps to a model in config. Mapping:
[`core/src/llm/README.md`](../packages/core/src/llm/README.md).

| Task                                                                  | Model                             |
| --------------------------------------------------------------------- | --------------------------------- |
| Embeddings                                                            | `gemini-embedding-001` (768 dims) |
| Answer, follow-up rewrite, re-verify of redrafts                      | `gemini-3.8-flash`                |
| Grade sources, verify first draft, screen articles, lesson compliance | `gemini-3.5-flash-lite`           |
| Normalize change, plan, draft, distill lessons                        | `gemini-4-hydrogen`               |
| Eval judge                                                            | `gemini-4-hydrogen`               |

**C11. Temperature.** Provider default, with optional per-model overrides (`MODEL_*_TEMPERATURE`).

**C20. Thinking level per task.** Set per task (`THINKING_LEVEL_<TASK>`): `minimal` for grade, verify,
screen and compliance, `low` for answer, rewrite, re-verify and normalize, provider default for plan,
draft, lesson and judge. Thinking tokens are recorded in every trace. Judge-style calls have a 20 s
timeout with one retry. Lessons apply only when their "When …" condition fits, and never against the
release note's facts.

**C18. Malformed model output.** Considered a shared retry wrapper → chose none. An unusable reply
fails the job (the queue retries it) or the one question.

## Answering

**D7. Answer graph.** Hybrid search (pgvector + full text, merged with Reciprocal Rank Fusion) → one
call grades the sources → at most one rewritten search → generate with a source and exact quote per
fact → verify (quote check in code, then an LLM judge) → answer, partial or decline. Declines come
from grading and verification, not a similarity cutoff. One chunk per article. Follow-ups: only the
rewrite step sees the last 3 turns, and history is kept on the server. Diagram:
[`core/src/answer/README.md`](../packages/core/src/answer/README.md).

**C9. Knowledge gaps.** "Not covered" and "couldn't verify" declines, and the missing part of partial
answers, are listed on the Knowledge gaps page. Off-topic and injection declines are not.

**C21. Verify context.** The verify judge gets the article title and the passage around each quote.
The answer prompt asks for a few sentences with conditions (plan, date, duration) and one citation per
fact. The eval judge gets the same context. A true claim cited to the wrong line is a loose citation,
reported as citation precision.

**C22. Trim and re-verify.** Considered declining on any rejected claim, and Flash as the judge for
every draft → chose: flash-lite judges the first draft, Flash (`reverify`) judges redrafts. A last
draft with rejected claims is trimmed (whole sentences or list items deleted, never rewritten),
verified again and shown as partial. `tidyDraft` fixes formatting slips before the checks. Prompt
examples are fictional.

## Product changes and proposals

**D8. Intake.** `changelog-mock` serves the CSV as a feed. A poller inserts new rows with
`ON CONFLICT DO NOTHING` and queues a job in the same transaction. Manual changes use the same table
and job. Release notes are data: structured output only, no tools.

**D9. Change graph.** Normalize → retrieve lessons → find candidates → screen each in parallel → plan
create / update / archive → draft → validate in code → save proposals. Diagram:
[`core/src/changes/README.md`](../packages/core/src/changes/README.md).

- Considered full rewrites with a computed diff → chose find/replace edits with a reason per edit.
- A correction (CHG-004 → CHG-001) supersedes the earlier change's pending proposals and is drafted
  against both notes.
- Prompts get today's date, so a future retirement becomes an update with a notice, not an archive.

**C3. Edit matching.** Each edit's "find" text must match exactly once. One retry with the error, then
the proposal is dropped with the reason recorded.

**D10. Learning loop.** A reject reason or an edit-and-accept becomes one general lesson
("When …, do …"). Lessons are embedded, retrieved per change and given to plan and draft. Proposals
record the lessons they were given.

- **C5.** A flash-lite compliance check per draft. One retry, then the proposal is saved with a
  warning.
- **C6.** Lessons are scoped by change type.
- **C8.** The reject reason is optional. Without one, no lesson is created.

## Versions and review

**D6. Append-only versions.** Considered mutable rows with an audit log, and three-way merges → chose
append-only versions with a current-version pointer. Rollback creates a new version. Accepting locks
the article row and compares versions.

- **C4.** "Outdated" is computed at read time, not stored.
- **C7.** A rejected proposal leaves the article unchanged.
- **C19.** Considered "regenerate against latest" → cut. An outdated proposal can only be rejected.

**D11, C1, C14. Embedding never blocks a write.** Considered embedding inline on accept → chose: a
write stores chunks without embeddings and queues an embedding job in the same transaction. Unembedded
chunks are found by keyword search.

- **C16.** Until a chunk is embedded, its keyword rank stands in for its vector rank in the fusion.

## Quality and delivery

**D12. Evaluation.** 15 questions, each with an expected outcome, required citations, required facts
and forbidden claims. Code checks outcome, citations and quotes. An LLM judge checks facts and
faithfulness. Headline metric: wrong-answer rate. q14 and q15 run real changes end to end. Details:
[`eval/README.md`](../eval/README.md).

**D13. Tests and CI.** Unit tests, graph-path tests with scripted fake models, integration tests on
real Postgres (Testcontainers), API tests via Fastify `inject()`, Gherkin specs run in Vitest
(`STRICT_SPECS=1` fails on unimplemented scenarios). CI: typecheck, lint, format, tests, build,
`docker compose build`, gitleaks, dependency audit. No model calls in CI.

**D14. Security.** No key in the repo, and the app boots without one. zod on every route,
parameterized SQL, sanitized Markdown, helmet, CORS to the web origin, rate limits on model-backed
routes, non-root containers, SHA-pinned Actions, Dependabot.

**D16. Observability.** Structured logs with request and change IDs, a per-step trace (output, latency,
tokens) on every question and proposal, `/health`. LangSmith through env vars.

**C13. UI updates.** Considered websockets → chose polling.

## Smaller decisions

- **C2.** Changes that arrive without an API key wait as "waiting for AI" and are processed once a key
  is set.
- **C12.** API additions from the design review: pending-proposal counts, version number and date on
  citations, a "changes processing" status.
