# B7: Evaluation harness

Model: Sonnet · Read `docs/briefs/README.md` first.

## Goal
Build `pnpm eval`: runs the 15 approved questions in `eval/questions.yaml` against the real system code and prints a clear report. The brief requires "15 test questions with expected outcomes, and a script that runs them and prints the results".

## You own
- `eval/**`

## Build (D12 and its approved judging details)
- **Runner:** in-process, calling `@kb/core` directly (`answerQuestion`, `submitManualChange` / intake insert, `processChange`, `acceptProposal`, `backfill`). Uses a **fresh eval database** (`EVAL_DATABASE_URL`, `resetDatabase` + seed from `@kb/db`). Real models from config; requires `GOOGLE_API_KEY` and prints a clear message without it.
- **Isolation:** q14 and q15 (post-change) each on their own fresh database; the other 13 on the untouched seed. Post-change flow: ask (before) → insert the change(s) (q14: CHG-001 then CHG-004) → `processChange` → auto-accept all pending proposals → `backfill` → ask (after).
- **Follow-up question** (q02, two turns) uses one conversation.
- **Judging, layer 1 (code):** outcome (+ decline reason; q13 accepts `injection` or `off_topic`), required citations (`must_cite`, any-of groups; declines cite nothing), every quote verbatim in the cited version, hard forbidden tokens.
- **Layer 2 (LLM judge, task `judge`):** per `must_include` fact: present / missing / contradicted with the answer sentence as evidence; per `must_not_include` claim: asserted or not (claims, not substrings); faithfulness: any claim not supported by the cited quotes. Grades only against our expected facts, never its own knowledge. Judge prompt in its own readable file.
- **Layer 3 (score):** a question passes only if every check passes. Report: a table (id, category, expected vs actual, citations, facts, faithfulness, latency, PASS/FAIL with the failed check) and a summary: pass rate, **wrong-answer rate** (headline), decline precision/recall, citation accuracy, average latency, total tokens and estimated cost (prices per model in one small table in code). JSON report to `eval/results/` (gitignored).
- `--repeat N` (stability per question), `--only q14,q15`, `--concurrency` (default sequential).
- Until B2/B4 merge, build and test the harness with the fakes from `@kb/core/testing` (scripted answers that pass and fail each check).

## Acceptance
- Unit tests for every check and the scoring, with fake answers.
- `pnpm eval` without a key exits with a helpful message; with fakes (a `--fake` test mode) it runs end to end and prints the report.
- `eval/README.md`: how to run, what each check means, how to read the report.

## Not yours
The answer and change graphs (B2, B4). The deferred proposal-quality eval.
