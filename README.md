# Knowledge Brain

Knowledge Brain keeps TaskFlow's help center in step with the product. It answers support questions
only from the 30 help-center articles, with a citation for every fact, and declines (and
flags a knowledge gap) when the articles don't cover the question. When a product change arrives,
from the release-notes feed or typed in by a person, it proposes new articles, targeted edits or
archivals. A reviewer accepts, edits or rejects each proposal. Accepted changes go live immediately,
and rejection reasons become lessons that steer future proposals.

TypeScript monorepo: Fastify API, background worker, React web app, Postgres with pgvector,
LangGraph.js on Gemini models.

## How to run

**The app.** You need Docker and a Gemini API key from AI Studio, on an account with billing. A free key isn't enough: its daily request limit runs out while the 4 feed changes are processed on startup. For testing I added prepaid credits, around $10 in total.

```bash
cp .env.example .env          # then set GOOGLE_API_KEY in .env
docker compose up --build
```

Open http://localhost:8080. The 30 articles are loaded automatically, and the mock feed releases the 4 product changes from the CSV one per minute, so proposals appear in the review queue within a few minutes. To see the whole loop, ask "What's the monthly automation limit on the Standard plan?" (250, cited), reject any proposal with a reason (it becomes a lesson), accept the CHG-004 correction's proposals, and ask again (1,500, citing the new article version). API docs: http://localhost:8080/api/docs. Without a key the app still runs: library, editor and version history work, and AI features say they aren't configured and will not run.

**The evaluation** needs Node 26 and pnpm 12:

```bash
pnpm install
pnpm db:up        # a separate Postgres for development and eval, on localhost:5432
pnpm eval         # 15 questions against the real models, ~7 minutes, ~$0.50
```

`pnpm eval --repeat 3` adds a stability section, and `pnpm eval --fake` tests the harness without a key.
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

The API and the worker share one core package. Two explicit LangGraph graphs do the AI work. Each
step's output, latency and tokens are stored, so every answer and proposal can be explained.

- **Answer graph** ([diagram](packages/core/src/answer/README.md)): hybrid search (vector + full
  text, one SQL query) → one call grades the sources → at most one rewritten search → generate an
  answer with a source and an exact quote for every fact → verify (a code check that each quote
  appears word for word, then an LLM judge) → answer, partial answer or decline. A rejected draft is
  redrafted once with the reasons. A last draft that still has unsupported claims is trimmed to what
  verifies and shown as partial.
- **Change graph** ([diagram](packages/core/src/changes/README.md)): normalize the release note →
  fetch relevant reviewer lessons → find candidate articles → screen each in parallel → plan create /
  update / archive actions → draft each (updates are find/replace edits with a reason per edit) →
  validate in code → save proposals.
- **Learning loop**: a reviewer's feedback becomes a rule the next proposals follow.

```mermaid
flowchart LR
  reject[Reject with a reason,<br/>or edit then accept] --> lesson[Worker distills one rule:<br/>When ..., do ...]
  lesson --> store[(Lessons, embedded,<br/>scoped by change type)]
  change[Next product change] --> fetch[Fetch similar lessons]
  store --> fetch
  fetch --> draft[Plan and draft<br/>with the lessons]
  draft --> check{Compliance check}
  check -->|breaks a lesson| draft
  check -->|passes, or a warning<br/>after one retry| queue[Review queue]
```

Example from a live run: a recipe article's edit was rejected because recipes shouldn't repeat plan
limits. The lesson was "When a plan limit changes and a recipe or other secondary article mentions a
limit number, replace the number with a link to the dedicated limits article." On the next change,
the recipe proposal linked to the limits article, and the limits article itself kept the numbers.

Data model and write rules: [docs/data-model.md](docs/data-model.md). Every decision, with
alternatives: [docs/decisions.md](docs/decisions.md).

## Key decisions and trade-offs

| Decision                                     | Why                                                                                                                    | Trade-off / considered                                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Explicit graphs, not a ReAct agent**       | Bounded cost and latency, testable steps, every result explainable.                                                    | Less flexible on unusual questions. See the graph + ReAct hybrid in areas to improve. |
| **Postgres + pgvector for everything**       | Versions, proposals and vectors in one transaction. Hybrid search is one query, with no second store to sync.          | A dedicated vector DB scales further, at the cost of dual writes.                     |
| **Edits as find/replace with reasons**       | Minimal diffs a reviewer can trust. The model never rewrites a whole article.                                          | Each edit must match exactly once, which costs a retry when it doesn't.               |
| **Verify before answering**                  | "A wrong answer is worse than no answer": a quote check in code plus an LLM judge.                                     | Adds ~1 s, more on retries. Some correct answers come back partial.                   |
| **Append-only versions, optimistic locking** | Full history, rollback, and outdated proposals can't overwrite newer edits.                                            | No automatic merging: an outdated proposal is rejected and redone.                    |
| **Embedding never blocks a write**           | A reviewer's accept commits instantly. The worker embeds within seconds, and new text is keyword-searchable meanwhile. | A few seconds of keyword-only ranking for new text.                                   |
| **Separate worker, Postgres-backed queue**   | LLM jobs never block the API. Each change is processed once, with retries and concurrency limits.                      | pg-boss over Kafka: right size for 50 changes a week.                                 |
| **Lessons from rejections**                  | Each reason becomes one general rule, retrieved for future changes. A compliance check enforces it.                    | No de-duplication yet (see the lesson management page in areas to improve).           |

**Models.** Each task picks its model in config (switching provider is an env change). Current
choices ([details](packages/core/src/llm/README.md)):

| Task                                                                           | Model                             | Why                                                               |
| ------------------------------------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------- |
| Answering, follow-up rewrite, re-checking retried drafts                       | `gemini-3.8-flash`                | Faithful and fast enough for chat.                                |
| Grading sources, verifying first drafts, screening articles, lesson compliance | `gemini-3.5-flash-lite`           | Short judgements on hot paths. Screening dominates cost at scale. |
| Normalizing changes, planning, drafting, distilling lessons                    | `gemini-4-hydrogen`               | Low volume, so quality matters most.                              |
| Eval judge                                                                     | `gemini-4-hydrogen`               | At least as strong as what it judges.                             |
| Embeddings                                                                     | `gemini-embedding-001` (768 dims) | Separate query/document modes, small index.                       |

Each task also has a thinking level: hidden "thinking" made small judgements take up to a minute in
the first live run. Answers at low thinking kept the same quality at less than half the
latency.

## Evaluation

The eval runs 15 support questions ([`eval/questions.yaml`](eval/questions.yaml)). Some have a
direct answer in one article, some need several articles, and some aren't covered at all and should
be declined. A few are harder: an outdated 2024 article that conflicts with a newer one, a prompt
injection, and two questions asked again after a real product change runs through the system.

Every question lists what a good answer looks like: the expected outcome, the articles it must cite,
the facts it must include and the claims it must not make. Code checks the outcome, the citations and
that every quote really appears in the article. Then an LLM judge checks the facts, and that each
claim is backed by its quote. A question passes only if all of this passes. More in
[eval/README.md](eval/README.md).

Latest run (real models):

| Metric                                                                | Result                       |
| --------------------------------------------------------------------- | ---------------------------- |
| **Wrong-answer rate** (headline)                                      | **0%** (0/15)                |
| Pass rate                                                             | 80% (12/15)                  |
| Decline precision / recall                                            | 100% / 100%                  |
| Citation accuracy (required articles, exact quotes, current versions) | 93% (13/14)                  |
| Citation precision (the quoted line itself states the fact)           | 93% (13/14)                  |
| Average latency                                                       | 5.4 s                        |
| Cost                                                                  | ~$0.30 system + ~$0.20 judge |

The three failing questions say nothing false. Each one leaves something out:

- **q05** (a Slack message on every Done task, on Standard): explains the setup, but misses that each
  message uses one of the plan's 250 monthly actions.
- **q12** (a freelancer editing a shareable board): the answer is right, but doesn't mention that an
  older 2024 article says the opposite and the newer one wins.
- **q15, after the change** (a Pro dependency chart sent as a PDF): misses that dependencies are now
  in Timeline view.

## What I left out, and areas to improve

- **The answer agent as a graph + ReAct hybrid.** This is the biggest change I'd make next. Collecting
  sources is mechanical and can stay a graph. Writing a complete answer is a classic ReAct loop, and
  today it's a fixed path (draft → verify → redraft → re-verify → trim). I'd let the agent write, check
  and search again with a search tool until it's confident it has everything. That is where overview
  and comparison questions ("What does TaskFlow offer?", "Is Pro the same as Enterprise?") and
  answers that miss an implication would improve. Today they take the long path (12–16 s) and can
  come back thin or partial.
- **Lesson management page.** Lessons are created from rejections and show inside each proposal, but
  there's no place to see them all. I'd add a page to view, edit and turn off lessons, and merge ones
  that say the same thing.
- **On the app side:**
  - Authentication and user management
  - Streaming answers on the Ask page
- **End-to-end tests.** There is no e2e (Playwright) package yet.

## Scale: 1,000 articles and 50 changes a week

The system is an API service and a worker service. Both are stateless, so each can scale out on its
own as load grows (the job queue gives each job to one worker). What changes at this size is how well
we find the right articles, and how much a reviewer has to read.

- **Retrieval.** With 1,000 articles, more of them talk about the same things, and the right one can
  fall out of the top results. The re-search tool from the ReAct change above covers most of this. I
  would measure it with a bigger eval before adding anything else.
- **Finding affected articles.** A change can touch hundreds of articles. Screening already runs one
  cheap call per article in parallel, so it scales out in batches and the results are merged. This
  fixes latency, not accuracy. Planning and review need the same treatment: plan in batches, and turn
  a very large change into one bulk proposal instead of hundreds.
- **Cost.** Not the constraint. An answer costs ~0.5¢ (10,000 questions a week ≈ $50), a change
  ~5–15¢, and screening 1,000 articles is under $1. Changes aren't urgent, so a provider batch API
  could halve their cost.
- **Latency.** Caching, at three levels: the provider's prompt cache for fixed instructions, query
  embeddings, and whole answers. A cached answer stores the article versions it cited, and is used
  only if those versions are still current, so it can never be stale. Partial answers aren't cached,
  and only the same question (after the follow-up rewrite) hits the cache, not a similar one:
  "Standard plan limit" and "Pro plan limit" look alike but have different answers. The answer is
  verified before it's shown, so I'd stream the graph's real steps (today the Ask page moves them
  on a timer).
- **Reviewer workload.** 50 changes a week means 100–200 proposals. I would add auto-approve, driven
  by a deterministic confidence score built from the other steps' outputs. Above the threshold, the
  proposal goes live and the reviewer is notified with a one-click revert. Below it, it goes to manual
  review. New articles and archivals always go to a person.

## My AI approach

I used two AI tools:

- **Claude Code** for ideation, architecture discussions, and running AI builders that built the
  different parts of the system.
- **Grok** for product requirements, mockups and the app's design system, and as a second opinion on
  the repo's architecture and structure.

The workflow: architecture discussions ended in decisions written to
[docs/decisions.md](docs/decisions.md). Behaviour was written as Gherkin scenarios (`specs/`) before
code, then builders implemented them on separate branches and I reviewed the pull requests. After the
first version, changes came from live runs and the eval.
