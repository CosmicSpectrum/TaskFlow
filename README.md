# Knowledge Brain

Knowledge Brain keeps TaskFlow's help center in step with the product. It answers support questions
only from the 30 help-center articles, with a citation for every fact, and honestly declines (and
flags a knowledge gap) when the articles don't cover the question. When a product change arrives,
from the release-notes feed or typed in by a person, it proposes new articles, targeted edits or
archivals. A reviewer accepts, edits or rejects each proposal; accepted changes go live immediately,
and rejection reasons become lessons that steer future proposals.

TypeScript monorepo: Fastify API, background worker, React web app, Postgres with pgvector,
LangGraph.js on Gemini models.

## How to run

**The app.** You need Docker and a Gemini API key from AI Studio on the **paid tier**: the free
tier allows 20 requests a day for the larger models, which the 4 product changes exceed. A full demo
costs well under $1.

```bash
cp .env.example .env          # then set GOOGLE_API_KEY in .env
docker compose up --build
```

Open http://localhost:8080. The 30 articles are loaded automatically, and the mock feed releases the
4 product changes from the CSV one per minute, so proposals appear in the review queue within a few
minutes. API docs: http://localhost:8080/api/docs. Without a key the app still runs: library, editor
and version history work, and AI features say they aren't configured.

**A demo path** (about 5 minutes):

1. Ask: "What's the monthly automation limit on the Standard plan?" → 250, cited.
2. CHG-001 arrives (limits raised). In the review queue, reject the kb-023 proposal with a reason,
   e.g. "Recipe articles shouldn't repeat plan limit numbers; point to the limits article." A lesson
   is distilled from it.
3. CHG-004 arrives (a correction: Standard is 1,500, not 1,000). CHG-001's pending proposals become
   superseded; the new kb-023 proposal follows the lesson, and kb-024 (the limits article) keeps the
   numbers.
4. Accept the CHG-004 proposals. Ask again → 1,500, citing the new version. See the diff under the
   article's history.
5. Ask "Does TaskFlow integrate with Salesforce?" → declined, and listed on the Knowledge gaps page.

**The evaluation** needs Node 26 and pnpm 12 (`npm install -g pnpm@12.23.0`; corepack no longer
ships with Node 25+):

```bash
pnpm install
pnpm db:up        # a separate Postgres for development and eval, on localhost:5432
pnpm eval         # 15 questions against the real models, ~7 minutes, ~$0.50
```

`pnpm eval --repeat 3` adds a stability section; `pnpm eval --fake` tests the harness without a key.
Tests: `pnpm test` (Docker needed for the Postgres integration tests).

## Architecture

```mermaid
flowchart LR
  feed[changelog-mock<br/>CSV feed] -->|poll every minute| worker
  web[Web app<br/>React + antd] -->|/api| api[API<br/>Fastify]
  api -->|answer graph| models[(Gemini)]
  worker[Worker<br/>pg-boss jobs] -->|change graph,<br/>lessons, embeddings| models
  api --> db[(Postgres + pgvector<br/>articles, versions, chunks,<br/>proposals, lessons, questions, jobs)]
  worker --> db
```

The API and the worker share one core package. Two explicit LangGraph graphs do the AI work; each
step's output, latency and tokens are stored, so every answer and proposal can be explained.

- **Answer graph** ([diagram](packages/core/src/answer/README.md)): hybrid search (vector + full
  text, one SQL query) → one call grades the sources → at most one rewritten search → generate an
  answer with a source and an exact quote for every fact → verify (a code check that each quote
  appears word for word, then an LLM judge) → answer, partial answer or decline. A rejected draft is
  redrafted once with the reasons; a last draft that still has unsupported claims is trimmed to what
  verifies and shown as partial.
- **Change graph** ([diagram](packages/core/src/changes/README.md)): normalize the release note →
  fetch relevant reviewer lessons → find candidate articles → screen each in parallel → plan create /
  update / archive actions → draft each (updates are find/replace edits with a reason per edit) →
  validate in code → save proposals.

Data model and write rules: [docs/data-model.md](docs/data-model.md). Every decision, with
alternatives: [docs/decisions.md](docs/decisions.md).

## Key decisions and trade-offs

| Decision                                     | Why                                                                                                                   | Trade-off / considered                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Explicit graphs, not a ReAct agent**       | Bounded cost and latency, testable steps, every result explainable.                                                   | Less flexible on unusual questions. A bounded ReAct search step is a next step. |
| **Postgres + pgvector for everything**       | Versions, proposals and vectors in one transaction; hybrid search is one query; no second store to sync.              | A dedicated vector DB scales further, at the cost of dual writes.               |
| **Edits as find/replace with reasons**       | Minimal diffs a reviewer can trust; the model never rewrites a whole article.                                         | Each edit must match exactly once, which costs a retry when it doesn't.         |
| **Verify before answering**                  | "A wrong answer is worse than no answer": a quote check in code plus an LLM judge.                                    | Adds ~1 s, more on retries; some correct answers come back partial.             |
| **Append-only versions, optimistic locking** | Full history, rollback, and outdated proposals can't overwrite newer edits.                                           | No automatic merging: an outdated proposal is rejected and redone.              |
| **Embedding never blocks a write**           | A reviewer's accept commits instantly; the worker embeds within seconds and new text is keyword-searchable meanwhile. | A few seconds of keyword-only ranking for new text.                             |
| **Separate worker, Postgres-backed queue**   | LLM jobs never block the API; each change processed once; retries and concurrency limits.                             | pg-boss over Kafka: right size for 50 changes a week.                           |
| **Lessons from rejections**                  | Each reason becomes one general rule, retrieved for future changes; a compliance check enforces it.                   | No de-duplication yet.                                                          |

**Models.** Each task picks its model in config (switching provider is an env change). Current
choices ([details](packages/core/src/llm/README.md)):

| Task                                                                           | Model                             | Why                                                               |
| ------------------------------------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------- |
| Answering, follow-up rewrite, re-checking retried drafts                       | `gemini-3.8-flash`                | Faithful and fast enough for chat.                                |
| Grading sources, verifying first drafts, screening articles, lesson compliance | `gemini-3.5-flash-lite`           | Short judgements on hot paths; screening dominates cost at scale. |
| Normalizing changes, planning, drafting, distilling lessons                    | `gemini-4-hydrogen`               | Low volume; quality matters most.                                 |
| Eval judge                                                                     | `gemini-4-hydrogen`               | At least as strong as what it judges.                             |
| Embeddings                                                                     | `gemini-embedding-001` (768 dims) | Separate query/document modes, small index.                       |

Each task also has a thinking level: hidden "thinking" made small judgements take up to a minute in
the first live run. Measured, not guessed: answers at low thinking keep the same quality at less than
half the latency.

## Evaluation

15 questions ([`eval/questions.yaml`](eval/questions.yaml)) cover direct facts, multi-article
answers, questions the articles don't cover, a partial answer, conflicting sources (an outdated 2024
article), answers after a product change (q14 and q15 run real changes end to end), and prompt
injection. Each question has an expected outcome, required citations, facts that must appear and
claims that must not. Code checks outcome, citations and quotes; an LLM judge checks each fact and
whether every claim is supported. A question passes only if every check passes. Details:
[eval/README.md](eval/README.md).

Latest run (real models):

| Metric                           | Result                       |
| -------------------------------- | ---------------------------- |
| **Wrong-answer rate** (headline) | **0%** (0/15)                |
| Pass rate                        | 80% (12/15)                  |
| Decline precision / recall       | 100% / 100%                  |
| Citation accuracy / precision    | 93% / 93%                    |
| Average latency                  | 5.4 s                        |
| Cost                             | ~$0.30 system + ~$0.20 judge |

The three failures state nothing false; each leaves out one expected fact. The first full run scored
8/15; the improvements in between were driven by reading traces, A/B runs and re-judging stored drafts
([decisions C20–C22](docs/decisions.md#answering)).

Honest limits: the prompts were tuned on these same 15 questions (no held-out set yet), and single
runs vary (`--repeat 3` reports flaky questions). Proposal quality, a bonus in the brief, is not in the
automated eval; it was checked in live runs, which is how two lesson bugs were found and fixed.

## What I left out, and areas to improve

- **End-to-end UI tests.** There is no Playwright suite. Backend logic, both graphs, the API and the
  Gherkin specs are tested (985 tests, real Postgres in CI), but no test clicks through the UI. First
  next step: one smoke test of the full loop with a fake model, in CI.
- **Proposal-quality and learning-loop eval.** Next: a rubric-based judge for edit quality, expected
  article sets per change, and a reject → lesson → next-proposal scenario.
- **Overview and comparison questions.** "What does TaskFlow offer?" and "Is Pro the same as
  Enterprise?" take the long path (redraft and trim, 12–16 s) and can come back thin or partial; the
  writer sometimes quotes loosely. Next: an answer mode with one citation per item, measured with such
  questions in the eval.
- **Answers that stop short.** Some answers omit an implication (e.g. a board deleted three weeks ago
  can be restored, _and_ after 30 days it is gone for good), and grading can drop a source that only
  adds context.
- **Change-agent consistency.** CHG-001 was once judged "no impact" in eval runs while it produced 5
  correct proposals in both live runs. Next: measure the screen and plan steps per change with
  repeats.
- **Lessons.** No de-duplication or management page yet (applied lessons show inside each proposal).
- **Product.** No authentication (reviewers type a name), no streaming answers, no "regenerate
  against the latest version" for outdated proposals (removed to keep the flow small), no scheduled
  follow-up for future-dated changes.

## Scale: 1,000 articles and 50 changes a week

Today's numbers: an answer costs ~0.5¢ and takes ~5 s; a product change costs ~5–15¢ and about 20–30
seconds of work in the worker; embedding all 30 articles took ~5k tokens (a full re-index of 1,000
articles is cents).

- **Retrieval.** Hybrid search stays one SQL query; pgvector's HNSW index handles millions of chunks.
  Answer cost doesn't grow with the corpus: at most 8 chunks reach the model. At 1,000 articles I would
  add a reranker between search and grading, and metadata filters (plan, category).
- **Finding affected articles.** This is the step that matters most. Today: several search queries per
  change (including old feature names), up to 10 candidates each, then a cheap flash-lite screen per
  candidate. That keeps cost per change flat as the corpus grows, but recall depends on search. Next:
  an entity index built at indexing time (features, plans, limits → the articles that mention them) and
  a link graph between articles, so a renamed feature or a changed limit finds every article that
  states it; screen only the matching passages of long articles.
- **Cost.** 50 changes a week ≈ $3–8; 10,000 questions a week ≈ $50. The expensive steps are known
  from the traces (drafting and planning on the strongest model, including its thinking), so the next
  savings are measured ones: smaller inputs to the planner, prompt caching for fixed instructions.
- **Latency.** Answers stay ~5 s because the strong judge runs only on retries. Next: stream the
  answer, cache repeated questions, keep the worker's concurrency tied to provider rate limits.
- **Reviewer workload.** 50 changes × ~5 proposals ≈ 250 reviews a week is the real bottleneck.
  Already in place: proposals grouped by change, corrections automatically supersede pending work, and
  per-edit reasons for fast review. Next: risk tiers (a pure number update in the article that owns the
  fact could be auto-approved with an audit trail and rollback; new articles and archivals always need
  a human), prioritizing articles that answers cite most, and lessons that reduce repeat rejections.
- **System shape.** API replicas behind a load balancer with shared rate limits (Redis); workers scaled
  horizontally; the queue behind its interface moves to Kafka or SQS when many sources produce changes;
  embedding becomes its own service on its own queue; Langfuse or LangSmith for traces and alerts.

## My AI approach

_(Draft. To be rewritten in my own words before submission.)_

I built this with Claude Code as an architecture sparring partner and an orchestrator of parallel
builder sessions, and Grok for the UI mockups. My rule was that I make every architecture decision and
can explain every line, so the process was:

- **Design first, in writing.** We went through the architecture in rounds: Claude proposed options
  with trade-offs, I decided. Every decision and the alternatives are in
  [docs/decisions.md](docs/decisions.md), cited by ID in the code. Where I overruled the AI it shows:
  embedding fully asynchronous instead of "inline with a fallback", a separate worker from day one,
  removing a retry helper and the "regenerate" feature to keep the system small, and later choosing
  where the stronger verification model runs.
- **Specs before code.** Behaviour was written as Gherkin scenarios first; builders implemented them
  from written briefs on separate branches, with CI and a gate that fails on unimplemented scenarios.
  I reviewed the core pull requests (data model, answer graph, change graph) and every prompt myself.
- **Measure, don't guess.** Live runs against the real models and the eval drove every later change.
  When something looked wrong I asked for evidence before a fix: an A/B run showed more "thinking"
  didn't improve answers; re-judging 24 stored drafts showed which verifier to escalate; prompt
  examples were rewritten when I noticed they matched our own test answers.
- **Honest limits.** What isn't done is listed above, with the evidence for it.
