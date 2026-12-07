# Acceptance specs

Gherkin specs for Knowledge Brain. They serve three purposes:

1. **Acceptance criteria** for the builders (see `docs/build-plan.md`).
2. **Executable tests** for the deterministic scenarios, run inside Vitest by `vitest-cucumber`.
3. **The demo script**: the `@demo` scenarios, in the order below.

They follow `docs/decisions.md` (including the spec-review clarifications C1–C10) and `docs/data-model.md`, and use real article IDs and facts from `data/`.

## Tags

Every scenario has exactly one of these:

| Tag | Meaning | How it is checked |
|---|---|---|
| `@deterministic` | Needs no real LLM. Model outputs, if any, are scripted with LangChain fake models; the rest is DB and code. | Executable in `pnpm test` (Testcontainers Postgres, Fastify `inject()`). Runs in CI. |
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
