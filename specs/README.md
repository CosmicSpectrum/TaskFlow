# Acceptance specs

Gherkin specs for Knowledge Brain. They serve three purposes:

1. **Acceptance criteria**: what the system must do, in the domain's words.
2. **Executable tests** for the deterministic scenarios, run inside Vitest by `vitest-cucumber`.
3. **The demo script**: the `@demo` scenarios, in the order below.

They follow `docs/decisions.md` (decisions and clarifications) and `docs/data-model.md`, and use real article IDs and facts from `data/`.

## Tags

Every scenario has exactly one of these:

| Tag | Meaning | How it is checked |
|---|---|---|
| `@deterministic` | Needs no real LLM. Model outputs, if any, are scripted with LangChain fake models; the rest is DB and code. | Executable in `pnpm test` (Testcontainers Postgres, scripted models, in-memory queue). Runs in CI in strict mode: every one must have step definitions. |
| `@llm` | The outcome depends on model behaviour. | Covered by `pnpm eval` (fresh eval database) and the demo. Excluded from the Vitest run through `vitest-cucumber` tag filtering. |

`@demo` is added on top of one of the two. Together these scenarios tell the ~4-minute story:

1. `proposals.feature` — CHG-001 arrives and produces targeted updates for kb-023, kb-024, kb-025, kb-028, kb-030.
2. `learning-loop.feature` — Dana rejects the kb-023 proposal with a reason; a general lesson is created.
3. `proposals.feature` — CHG-004 (the correction) supersedes the pending CHG-001 proposals and keeps Pro 50,000.
4. `learning-loop.feature` — CHG-004's kb-023 proposal applies the lesson and shows it.
5. `review-and-versioning.feature` — Dana accepts the kb-024 proposal; version 2 is live immediately.
6. `answering.feature` — the same question now answers 1,500 instead of 250, and the old citation is marked as outdated.

## Conventions

- Today is **2026-12-07** (fixed clock in tests; drafting is date-aware).
- "Version N" is an article's `version_no`. The seed creates version 1 of every article, dated with its original `updated_at`.
- "Searchable" or "found by search" means returned by the hybrid retriever, which only sees current, active versions.
- Reviewer and editor names (Dana, Noa) are free text, as there is no auth in the MVP.
- Specs describe behaviour, not screens or HTTP details. Anything listed as an open point in `docs/decisions.md` is deliberately not specified.

## Running the specs

The scenarios run inside Vitest through `@amiceli/vitest-cucumber`; `pnpm test` runs them with everything else.

- **One step file per feature:** `packages/core/test/specs/<feature>.spec.ts` loads `specs/<feature>.feature` with `loadSpec('<feature>')` and registers steps with `describeSpec(feature, ({ Background, Scenario, ScenarioOutline, BeforeEachScenario }) => …)` from `test/specs/support/harness.ts`.
- **`@llm` scenarios are excluded** (covered by `pnpm eval`).
- **Scenarios without steps:** locally, a scenario without step definitions is tagged `@pending` at runtime, excluded, and reported as a `todo` test, so a new scenario can be written before its steps. Once a scenario is implemented, vitest-cucumber checks its title and every step strictly (a typo or a missing step fails the run). `Scenario.skip(…)` keeps a fully written scenario visible as skipped.
- **Strict mode (CI):** with `STRICT_SPECS=1`, a scenario without step definitions is a failing test instead of a `todo`, so every `@deterministic` scenario must be implemented. CI runs `pnpm test` this way; run `STRICT_SPECS=1 pnpm test` locally to check before pushing.
- **Infrastructure:** a real Postgres per file (`startTestDatabase()` from `@kb/db/testing`, `resetDatabase(url)` + `seedArticles(db)` in `BeforeEachScenario` for isolation), `createTestDeps({ db })` from `@kb/core/testing` (scripted fake models, in-memory queue, clock fixed at 2026-12-07), and `publishVersionFixture` to arrange "kb-024 is at version 2" without the KB services. Change-graph scenarios script each model step with `scriptChangeModels` (`test/support/change-fixtures.ts`). Scenarios about how a change's processing ends run it through the worker's job handlers (`apps/worker/src/jobs.ts`) on the in-memory queue, retries included. No real LLM call is ever made.
- **Step text is matched exactly**, quotes included; copy it from the feature file. Scenario outlines get their example values as the second callback argument.
- HTTP-level checks (status codes, error envelopes) belong in `apps/api` `inject()` tests; the specs here exercise the core services directly.
