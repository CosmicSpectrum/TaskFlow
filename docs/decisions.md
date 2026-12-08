# Decision log

What we decided, why, and what we considered instead. IDs (`D7`, `C22`) are cited in code comments,
so every decision keeps its ID even when it was later revised. `D` = initial design, `C` =
clarifications and changes made while building and measuring (2026-12-07/08). The README summarizes
the most important ones.

## Foundations

**D1. Stack.** pnpm monorepo, TypeScript strict, Vitest, ESLint, Prettier. Apps: `api` (Fastify),
`worker`, `web` (React), `changelog-mock`. Packages: `shared` (zod API contracts, no DB code),
`db` (Drizzle tables, migrations, seed), `core` (the AI and domain logic shared by api, worker and
eval). Dependency direction: `web → shared`; `api, worker, eval → core → db, shared`.

- **API: Fastify + zod type provider + OpenAPI.** One schema per route drives validation, types and
  docs (`/api/docs`), so docs can't drift. Considered Express + zod-to-openapi (two definitions that
  can drift), NestJS (heavy), tRPC (harder to curl and demo).
- **Web: React, Vite, TanStack Query, antd.** Query's key-based invalidation refreshes queue,
  article and history after one accept. antd ships the data-heavy components (tables, timeline,
  drawers). Considered SWR, Chakra, monday's Vibe.

**D2. Storage: Postgres 17 + pgvector, via Drizzle.** Versions, proposals and feedback need
transactions and row locks (that's how outdated proposals are detected). Vectors and full-text search
live in the same database, so hybrid search is one SQL query and there is no second store to keep in
sync. HNSW scales well past 1,000 articles. Considered SQLite + sqlite-vec (weak concurrency between
api and worker), Postgres + a separate vector DB (dual-write consistency), Prisma (weak pgvector
support).

**D5. Runtime and jobs.** `docker compose up` starts `db`, a one-shot `migrate` (migrations + seed),
`api`, `worker`, `web` (nginx serving the build and proxying `/api`) and `changelog-mock`. Background
work runs on **pg-boss** (a Postgres-backed queue): a change row and its job are written in the same
transaction, with retries, dead-letter and safe concurrent workers. The worker is a separate process
so LLM jobs never block the API, and its concurrency (`WORKER_CONCURRENCY`, default 2, C16) doubles as
an LLM rate limiter. The queue sits behind a small interface so Kafka or SQS can replace it. Considered
Kafka (overkill at 50 changes a week; see the README's scale section), BullMQ (needs Redis), cron +
status flags (hand-rolled locking).

**C17. Explicit dependency injection.** Every core function takes a `CoreDeps` object (`db`, `models`,
`queue`, `config`, `logger`, `clock`). The same code runs in API requests, worker jobs and the eval,
and tests swap in fake models and a fixed clock without mocking imports. Considered AsyncLocalStorage
as implicit context (fewer parameters, but dependencies disappear from signatures).

## AI design

**D3. Two explicit graphs, not free agents.** LangChain.js for models, structured output and
embeddings; LangGraph.js for the **answer graph** and the **change graph**. Each is a fixed sequence of
steps with bounded loops; the model judges and writes, code owns control flow and every action. Every
step's output, latency and tokens are stored on the question or proposal, so each result is
explainable. Human review lives in the database as a queue, not as a paused graph. A fixed graph also
has a known worst-case number of calls, which matters when development runs on a personal budget.
Considered a ReAct agent with search tools (unbounded cost, harder to test and explain).

**D4. A model per task.** Every task maps to a model in config, so changing a model or provider is an
env change. Current mapping and reasons: [`core/src/llm/README.md`](../packages/core/src/llm/README.md).
The free tier (20 requests a day for the Flash and Hydrogen models) is too small for the change
pipeline and the eval, so development used the paid tier: about $0.50 per eval run.

| Task | Model | Why |
| --- | --- | --- |
| Embeddings | `gemini-embedding-001` (768 dims) | Separate query and document modes; small index. |
| Answer, rewrite follow-up, re-verify retries | `gemini-3.8-flash` | Faithful to sources, fast enough for chat. |
| Grade sources, verify first draft, screen articles, lesson compliance | `gemini-3.5-flash-lite` | Short judgements on hot paths; screening dominates cost at scale. |
| Normalize change, plan, draft edits and new articles, distill lessons | `gemini-4-hydrogen` | Low volume, quality matters most. |
| Eval judge | `gemini-4-hydrogen` | A judge should be at least as strong as what it judges. |

**C11. Temperature: provider default.** Google recommends the default for Gemini 3+; consistency comes
from structured output, verification steps, exact-match edits and the eval's `--repeat`. Optional
per-model overrides exist (`MODEL_*_TEMPERATURE`).

**C20. Thinking level per task.** Gemini bills hidden "thinking" as output and thinks by default; in
the first live run that made tiny judgements take 4–63 s. Each task has a thinking level
(`THINKING_LEVEL_<TASK>`): `minimal` for short judgements, `low` for answer, rewrite, re-verify and
normalize, the provider default for plan, draft, lesson and judge. Thinking tokens are recorded in
every trace (the LangChain adapter drops them; we derive them from the total). Also: a 20 s timeout
with one retry on judge-style calls. Measured: answers at `low` keep the same quality at less than half
the latency (an A/B with default thinking fixed none of the failing questions and averaged 17.4 s
against 7.1 s).

**C18. No retry helper for malformed output.** Structured calls use Gemini's response schema plus
LangChain's retry for API errors. A rare unusable reply fails the job (pg-boss retries it) or the one
question. Considered a shared retry wrapper: more code to explain for a rare failure.

## Answering

**D7. Retrieve, grade, generate, verify.** Hybrid search (pgvector cosine + Postgres full text,
merged with Reciprocal Rank Fusion in one query) → one LLM call grades all candidates → at most one
rewritten search → generate an answer whose every fact carries a citation (source + exact quote) →
verify → answer, partial answer, or decline. Declines come from grading and verification, not from a
similarity cutoff. Sources reach the model newest first with their dates; when they disagree it
follows the newer one and says so. Articles are 95–173 words, so each is one chunk
([chunking note](../packages/core/src/indexing/README.md)). Diagram and routes:
[`core/src/answer/README.md`](../packages/core/src/answer/README.md).

- **Verification** has two parts: a deterministic check (each quote appears word for word in the
  cited version; markers and citations match) and an LLM judge (every claim is supported by its
  quotes). A failed draft is redrafted once with the specific feedback.
- **Follow-ups**: only a first rewrite step sees the conversation (last 3 turns, earlier answers
  truncated to 600 characters, 1,500 history tokens at most); every later step sees one standalone
  question, so cost doesn't grow with the conversation. The server owns history: client-sent history
  would be an injection vector.

**C9. Knowledge gaps.** Declines for "not covered" or "couldn't verify", and the missing part of
partial answers, are listed on the Knowledge gaps page. Off-topic and injection declines are logged but
are not gaps.

**C21. Verification sees context; follow-ups use the answer model.** (1) The verify judge saw only the
quoted line ("Up to 2 seats and 3 boards."), not what it was about, and rejected correct claims. Each
citation now carries the article title and the passage around the quote, and the judge is told that
parts of the question the answer leaves out are not claims. (2) Flash-lite returned follow-ups like
"And if they were on Standard?" unchanged; on Flash the rewrite works. (3) The answer prompt asks for
"a few sentences" including the conditions the agent needs (how long, which plan, which date) and one
citation per fact.

**C22. Trim instead of declining; the retry gets the stronger judge.** Broad and comparison questions
("what does TaskFlow offer?", "is Pro the same as Enterprise?") were declined over one or two bad
claims among many good ones.

- When the **last** draft still has claims the judge rejects, a `trim` step deletes the sentences or
  list items holding them (it never rewrites: a rewritten sentence can say something new) and the rest
  is verified again. If it passes it is shown as **partial**, with a code-written note that some
  details were left out.
- The redraft's feedback says how to fix a rejected claim: quote it or leave it out, one bullet per
  item.
- **Which judge where, measured:** Flash re-judged the 24 first drafts flash-lite had rejected in the
  app and agreed on 23, so first-draft rejections are reliable. Flash-lite (`verify`) keeps judging
  first drafts at ~0.6 s; Flash (`reverify`) judges only redrafts and trimmed drafts, where flash-lite
  had rejected correct multi-quote and conflict claims. Flash on every answer was measured too (same
  pass rate, 7.0 s average instead of 5.4 s) and rejected.
- `tidyDraft` (code) repairs formatting slips before the checks: quotes wrapped in quote marks,
  duplicate citations. It never changes what a quote says.
- Prompt examples are fictional ("Gold plan", "kb-123"): earlier examples were the expected answers of
  eval questions.

## Product changes and proposals

**D8. Intake.** `changelog-mock` serves the CSV as a feed, releasing one change per interval. A
scheduled poller inserts new rows with `ON CONFLICT DO NOTHING` and queues a job in the same
transaction: the unique constraint guarantees each change is processed once; the cursor is only an
optimization. Manual changes (free text) go through the same table and job. Release notes are treated
as data: structured output only, no side-effect tools, nothing goes live without approval.

**D9. Change graph.** Normalize the change → retrieve candidate articles → screen each candidate in
parallel → plan create / update / archive actions → draft each → validate in code → save proposals.
Diagram: [`core/src/changes/README.md`](../packages/core/src/changes/README.md).

- **Updates are find/replace edits with a reason per edit**, applied by code. The model never rewrites
  a whole article, so diffs stay minimal and each hunk explains itself. Considered full rewrites plus
  a computed diff (noisy diffs, silent unrelated changes).
- **C3.** Each edit's "find" text must match exactly once; one retry with the error, then the
  proposal is dropped and the reason recorded.
- **Corrections supersede.** CHG-004 corrects CHG-001: the earlier change's pending proposals become
  `superseded` and the correction is drafted against both notes, so still-valid facts aren't lost. A
  regex finds change IDs; the model confirms the hint.
- **Dates matter.** Prompts get today's date, so a future retirement (Classic Gantt, January 15, 2027)
  becomes an update with a notice rather than an early archive.

**D10. Learning loop.** A reject reason (optional, C8) or an edit-and-accept becomes one general
lesson ("When …, do …") with a change-type scope (C6). Lessons are embedded, retrieved by similarity
for each new change and handed to plan and draft. A flash-lite compliance check asks whether a draft
breaks an applied lesson; one retry, then the proposal is saved with a warning (C5). Proposals record
the lessons they were given.

- **C20 (lessons).** In the first live run a lesson about not repeating limits in recipe articles was
  applied to kb-024, the limits article itself, so the new limits appeared nowhere. Drafting now
  applies a rule only when its "When …" condition clearly fits, and never against the release note's
  facts.

## Versions and review

**D6. Append-only versions.** Every write (edit, accepted proposal, archive, rollback) adds a version
and moves the article's current pointer; rollback creates a new version copied from an old one.
Proposals store their base version; accepting locks the article row and compares, so a proposal drafted
against an older version is **outdated** (computed at read time, C4) and can't be accepted. Never a
silent merge. Considered mutable rows plus an audit log, and automatic three-way merges (hide changes
from the reviewer).

**D11, C1, C14. Embedding never blocks a write.** A write stores chunks with empty embeddings and
queues an embedding job in the same transaction; the worker fills them within seconds. New content is
keyword-searchable on commit. **C16:** until then, a chunk uses its keyword rank as its vector rank in
the fusion, so an accepted change is answerable immediately. Considered embedding inline on accept (a
second path for one job, and an external call inside a human's write).

**C19. No "regenerate against latest".** The brief asks to show that a proposal is outdated; the
reviewer rejects it and edits manually, or a later change proposes again. Cut to keep the review flow
small.

## Quality and delivery

**D12. Evaluation.** 15 questions across direct facts, multi-article, not covered, partial,
conflicting sources, answers after a product change, and prompt injection. Each has an expected
outcome, required citations, facts that must appear and claims that must not. Three layers: code checks
(outcome, citations, quotes verbatim), an LLM judge per fact and for faithfulness, and scoring where
the headline metric is the wrong-answer rate. q14 and q15 run real changes end to end on fresh
databases. Details: [`eval/README.md`](../eval/README.md).

- **C21 (eval).** The judge sees the same passage context as the system's verifier. A true claim cited
  to the wrong line of the right passage is a **loose citation**: reported as citation precision, not
  counted as a wrong answer. Two expectations that asked more than the brief requires were relaxed; no
  safety expectation was.
- **Known limits.** Prompts were tuned on the same 15 questions (no held-out set); single runs vary,
  so `--repeat 3` reports flaky questions. Proposal quality and the learning loop are not in the eval
  (the brief lists proposal quality as a bonus); they were checked in live runs.

**D13. Tests and CI.** Unit tests, graph-path tests with scripted fake models, integration tests on
real Postgres (Testcontainers), API tests via Fastify `inject()`, and Gherkin specs (`specs/*.feature`)
run inside Vitest; `STRICT_SPECS=1` fails on any unimplemented scenario. CI: frozen install,
typecheck, lint, format, tests, build, `docker compose build`, gitleaks, dependency audit. No model
calls or secrets in CI. No end-to-end UI tests (see the README).

**D14. Security.** No key in the repo; reviewers bring their own and the app boots without one (AI
features report "not configured"). zod on every route, parameterized SQL, sanitized Markdown, helmet,
CORS to the web origin, rate limits on model-backed routes (ask 10/min, changes 5/min), non-root
containers, Postgres not published to the host, SHA-pinned Actions, Dependabot, lockfile installs.

**D16. Observability.** Structured logs with request and change IDs, a per-step trace (output,
latency, tokens incl. thinking) on every question and proposal, `/health`. LangSmith works through env
vars; a full observability stack belongs to the scale path.

**C13, C15. UI.** The web app polls the API (no websockets needed at this scale). It follows the
design's layout and states without polish: no dark theme, custom animations or keyboard shortcuts.

## Smaller clarifications (cited in code)

- **C2.** Changes arriving without an API key are stored as "waiting for AI" and processed when a key
  is present.
- **C7.** A rejected proposal leaves the article unchanged.
- **C10.** Archive is exercised with a manual change against kb-009 (stale 2024 article); no CSV
  change leads to an archive.
- **C12.** API additions from the design review: pending-proposal counts, version number and date on
  citations, a "changes processing" status.

## Scale notes

Feed the README's scale section.

- Answer context is bounded (k = 8 chunks, ≤ 512 tokens each) regardless of article count.
- Recall first, precision second: wide candidate pools filtered by cheap LLM grading and screening; a
  reranker at scale. HNSW `ef_search` must be at least the candidate pool size.
- Screening reads whole articles today; with longer articles it should read only the passages that
  matched the change.
- Queue behind an interface (pg-boss → Kafka/SQS); rate limits per instance today (Redis when there
  are several); embedding as its own service consuming an "embed" queue; model migrations via a second
  vector column backfilled in the background.
- Learning loop at volume needs lesson de-duplication before near-duplicates crowd the top-k.

## Deliberate open points

| Point | Why it's open | Next step |
| --- | --- | --- |
| End-to-end UI tests (Playwright) | Tests focus on backend logic and graph paths. | Smoke test of the full loop with a fake model, in CI. |
| Proposal-quality and learning-loop eval | Bonus in the brief; checked in live runs. | Rubric-based judge for edit quality; per-change expected article sets; reject → lesson → next proposal scenario. |
| Overview and comparison questions | They take the long path (redraft + trim, 12–16 s) and can come back thin; the writer sometimes invents "quotes". | An answer mode with per-item citations, measured with such questions added to the eval. |
| Grade drops context sources | q05: the limits article was retrieved but graded not relevant. | Let grading keep sources that add needed context. |
| Change-agent consistency | CHG-001 was judged "no impact" in 2 of 3 eval runs (5 proposals in both live runs). | Measure screen and plan per change with `--repeat`; tune their thinking levels. |
| Lesson de-duplication and management | Top-k is small; applied lessons show inside each proposal. | Merge near-duplicates; a page to view, edit and disable lessons. |
| Lesson scope per action | Every draft of a change sees all its lessons. | Let the plan step assign lessons per article; a code check that each new fact appears in some proposal. |
| Streaming answers | Answers take ~5 s; the UI shows progress steps. | Stream the answer for perceived latency. |
| Authentication | Not required; reviewers type a name. | SSO and reviewer roles. |
| Scheduled follow-ups | Future-dated changes are handled by date-aware drafting. | Schedule the archive proposal for the effective date. |
