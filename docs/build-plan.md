# Build plan (Approved 2026-12-07)

How the work is split between builders, in what order, and how it lands in `main`.
Every builder reads [decisions.md](decisions.md) and [data-model.md](data-model.md) first, and must report the small decisions it made.

## Principle: contracts first, then parallel

Parallel builders only stay out of each other's way if the shared seams are fixed first:
API contracts (`packages/shared`), DB schema (`packages/db`), and the function interfaces of the domain/AI layer (`packages/core`).
Wave 0 builds those seams; Wave 1 fills them in parallel, each builder owning its own folders.

## New package: `packages/core` (approved)

The answer graph runs in `api`, the change graph runs in `worker`, and the eval runs both in-process.
So the domain and AI logic can't live inside an app. `packages/core` holds it, one folder per area:

```
packages/core/src/
  llm/        model factory per task (config → LangChain model), backoff, fake models for tests
  indexing/   chunker (+ design note), embedding, indexer, embedding backfill
  retrieval/  hybrid retriever (pgvector + full-text + RRF) as a LangChain BaseRetriever
  kb/         versioning services: manual edit, archive, rollback, accept/reject proposal, supersede
  answer/     answer graph (history window, rewrite, grade, generate, verify, gaps)
  changes/    change graph (normalize → lessons → candidates → screen → plan → draft → validate)
  lessons/    lesson extraction + retrieval + compliance check
  queue/      enqueue/handle interface + pg-boss implementation
```

Dependency direction: `web → shared` · `api, worker, eval → core → db, shared`.

## Waves

### Wave 0 — Specs + foundation (orchestrated from this session, executed by subagents to protect this session's context)

| Step | Output |
|---|---|
| 0a. Gherkin specs | `specs/*.feature`: acceptance criteria + demo script. **You approve before builders start.** |
| 0b. Repo scaffold | pnpm workspace, strict tsconfig, ESLint/Prettier, Vitest (+ `vitest-cucumber`), `.gitignore`, `.env.example`, `SECURITY.md`, Dependabot, CI workflow, pnpm supply-chain settings |
| 0c. `packages/shared` | All API request/response zod schemas |
| 0d. `packages/db` | Drizzle schema per data-model.md, migrations (incl. pgvector), client, idempotent seed from `data/` |
| 0e. `packages/core` skeleton | Folder layout, typed interfaces + stubs for every module, `llm/` model factory + fake models, `queue/` interface, `indexing/` + `retrieval/` implemented (everything else depends on them) |
| 0f. Runtime skeleton | Dockerfiles (multi-stage, non-root), `docker-compose.yml` (db, migrate, api, worker, web, changelog-mock), app entrypoints that boot |

Lands as **one baseline PR**, reviewed by Claude (code review + fixes); the user doesn't review Wave 0 line by line. Everything after this branches from it. Builder PRs (Wave 1+) are reviewed by Claude and the user together.

### Wave 1 — Parallel builders

| Builder | Owns | Builds | Key tests |
|---|---|---|---|
| **B1 KB services** | `core/kb/` | Manual edit with optimistic lock, archive, rollback, accept/edit-accept/reject in one transaction (embed before txn), supersede marking, `409 outdated` | Integration (Testcontainers): conflicts, rollback, archived never retrieved. Gherkin: versioning scenarios |
| **B2 Answer graph** | `core/answer/` | History window → rewrite → retrieve → grade → ≤1 retry → generate → verify (quote check + judge) → answer/decline/gap, persist `questions` with trace | Graph paths with fake models; quote normalization unit tests |
| **B3 Intake & jobs** | `apps/changelog-mock/`, `apps/worker/`, `core/queue/` impl | Mock feed in `published_at` order with drip release, pg-boss poller, change row + job in one txn, manual intake service, worker wiring (concurrency 2), embedding backfill job | Idempotency: same change twice → one job. Gherkin: "processed once". **Explicit pg-boss retry policy per job** (retry limit, delay, backoff, behaviour after the final failure), documented in the worker |
| **B4 Change graph & learning** | `core/changes/`, `core/lessons/` | Full change graph incl. correction detection + combined facts, date-aware drafting, find/replace edits + validation, compliance check, lesson extraction job (prompt with good/bad examples) | Graph paths with fake models; edit applier unit tests |
| **B5 API** | `apps/api/` | Fastify routes per `shared` contracts, OpenAPI docs, helmet, CORS, rate limits, error → status mapping, "LLM not configured" mode, `/health`, request-id logging | `inject()` route tests |

Parallel-safe because each owns separate folders and builds against Wave 0's interfaces.
Cross-builder calls go through those interfaces (e.g. B4 enqueues via `core/queue`, B5 calls `core/kb` and `core/answer`).

### Wave 1 (revised 2026-12-07): B6 and B7 join Wave 1

The Grok design package arrived early and the contracts are approved, so B6 (web) and B7 (eval) run in Wave 1 alongside B1–B5. B6 builds its data layer against `@kb/shared` and runs on Grok's mock data until B5 lands. B7 builds the harness with fake models; the 15 questions are drafted by Claude and approved by the user before B7 starts. Review split: the user reviews B1, B2 and B4 closely; for B3, B5, B6 and B7 Claude does the deep review and hands the user a summary plus 2–3 files worth reading. Wave 1 starts once the Wave 0 PR is merged.

### Wave 1 (parallel, you) — Grok designer brief (done)

I write the brief (screens, flows, data per screen, states, antd constraint); you run it with Grok. Its output feeds B6.

### (Former Wave 2, now part of Wave 1) — B6 and B7

| Builder | Owns | Builds |
|---|---|---|
| **B6 Web** | `apps/web/` | Screens from the Grok designs: library, article view (quote highlight) + editor, version history + rollback, review queue with per-edit reasons + outdated/superseded states + "Why?" panel, changes feed + manual input, chat with citations and follow-ups. TanStack Query hooks over `shared` contracts, `rehype-sanitize` |
| **B7 Eval** | `eval/` | Fresh-eval-DB runner, 15 questions (I draft from the data, you approve), code checks + LLM judge, printed table + summary (wrong-answer rate, cost) |

### Wave 2 (formerly Wave 3) — Integration and delivery (in this session)

`docker compose up` end to end, run the eval, fix what breaks, README (from decisions.md + open points), demo video script from the Gherkin specs, then polish.

**Spec coverage gate** (before Wave 3 ends): the Gherkin harness currently turns unimplemented `@deterministic` scenarios into `todo`, so CI stays green with gaps. Add a check that fails when any `@deterministic` scenario has no steps.

**Interview prep doc** (promised): code map, each core flow traced file by file, the ~10 most likely "change this live" requests with where each change goes, likely tough questions with short answers; then a rehearsal where the user makes 2–3 changes without Claude.
Must explicitly cover the user's known gaps (from the mid-build self-assessment):
- Embeddings and retrieval in depth, and the scale question (1,000 articles, 50 changes/week): retrieval, finding affected articles, cost, latency, reviewer workload.
- A one-sentence "why, in my own words" for every tool approved without prior knowledge: pg-boss, Drizzle, Testcontainers, LangGraph, pgvector/HNSW, RRF, vitest-cucumber.
- "How do you know it's good enough?": eval pass criteria and the cost of one eval run.
- Framing habit: start answers from the requirement, reach for bigger tools (Kafka, autonomous agents) only when a requirement justifies them.

**README section "My AI approach"** (decided 2026-12-07; refine in Wave 2), following monday.com's AI interview guide ("be open about how you approach solutions"; "don't submit work you can't explain"). Starting points: Claude as an architecture sparring partner; parallel AI builders working from specs the user approved; every decision recorded in `docs/decisions.md`, including where the user overruled the AI; the user reviewed the core code and wrote/reworked the prompts. Every claim in it must be true by submission time, so the user reworks the prompts during the B2/B4 reviews. The README links to `docs/decisions.md`.

**Pre-submission repo cleanup** (docs stay for now; decide at submission time):
- Review every file under `docs/` and `specs/` for what reviewers should see. **Keep `decisions.md`** (linked from the README's "My AI approach" and trade-offs sections), `data-model.md`, `specs/`. Decide on: `build-plan.md` (internal process), `design-brief-grok.md` (design process artifact).
- Remove or rewrite internal process notes (builder/wave references, review workflow) that don't help a reviewer, and make sure README links only to files that remain.
- Check git history for anything that shouldn't be public before flipping the repo to public (secrets scan already in CI).

## How builders run

- Each builder is a **separate session in its own git worktree and branch**, so you can open, watch and steer any of them.
- Each finishes with a PR into `main` that lists: what it built, tests, and **every small decision it made**.
- I review each PR; you approve merges.
- Suggested models: Opus for B2 and B4 (the agentic core), Sonnet for B1, B3, B5, B6, B7.

## Prerequisites before Wave 1

- **Docker**: Docker Desktop 29.10 + Compose v5.8 installed and verified (2026-12-07).
- **Gemini API key** in your local `.env` (never in chat or git). Only needed from the first real LLM run.
