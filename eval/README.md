# Evaluation

15 approved questions with expected outcomes (`questions.yaml`) and a runner that asks them, judges
the answers and prints a report (decisions D12). The runner calls `@kb/core` in-process: the same
code the API and the worker run.

## Run it

```bash
pnpm db:up      # Postgres on localhost:5432
pnpm eval       # needs GOOGLE_API_KEY in .env
```

| Command                     | What it does                                                 |
| --------------------------- | ------------------------------------------------------------ |
| `pnpm eval`                 | all 15 questions, one at a time                              |
| `pnpm eval --only q14,q15`  | only these questions                                         |
| `pnpm eval --repeat 3`      | everything three times, plus a stability section             |
| `pnpm eval --concurrency 4` | questions in parallel (faster, latencies include contention) |
| `pnpm eval --fake`          | tries the harness: no key, no database, scripted answers     |

`--fake` tests the harness, never the system: answers are built from the expectations and a scripted
judge looks for the expected sentences. q03, q07 and q12 are broken on purpose so you can see what
failures look like (expected: 12 of 15 pass).

The command exits with 1 only when it could not do its job (no key, no database, or an answer the
judge or the harness failed on). Failing questions are a result, not an error, and that includes the
system crashing.

## What a run does

- **Databases.** `EVAL_DATABASE_URL` is **erased and reseeded** on every run; the runner refuses to
  start if it names the same database as `DATABASE_URL`. q14 and q15 change the knowledge base, so
  each gets its own fresh database next to it (`…_eval_q14`, `…_eval_q15`). They are left in place
  after the run for inspection. The other 13 share the untouched seed.
- **Date.** The change graph and the judge are told it is **2026-12-07**, the date the expected
  answers were written for (q15 depends on January 15, 2027 being in the future). The answer graph
  does not use the date.
- **q02** asks two turns in one conversation.
- **q14, q15:** ask → submit the CSV changes one by one and run the change graph for each → accept
  every pending proposal → re-index → ask again in a new conversation. A proposal that cannot be
  accepted (for example an outdated one) is listed in the report and the run goes on.
  A change that fails to process (for example an unusable model reply) is not retried, unlike in the
  worker: the question fails with `system_error`.

## How an answer is judged

A question passes only if **every** check of **every** turn passes.

### Layer 1: code

| Check             | Fails when                                                                             |
| ----------------- | -------------------------------------------------------------------------------------- |
| `outcome`         | answered / partial / declined differs from the expectation                             |
| `decline_reason`  | declined for a reason that is not accepted (q13 accepts `injection` or `off_topic`)    |
| `citations`       | a `must_cite` group is not cited (any article of the group counts), or a decline cites |
| `updated_version` | after a product change, a required group is only cited at its seed version             |
| `quotes`          | a quote is not in the cited version, by the system's own `answer.quoteAppearsIn`       |
| `forbidden_token` | the answer contains one of the question's `forbidden_tokens`                           |

### Layer 2: LLM judge (`MODEL_JUDGE`)

One call per answer. It grades only against our expected facts, never its own knowledge, and quotes
the sentence it relied on. Prompt: [`src/prompts/judge.ts`](src/prompts/judge.ts).

| Check               | Fails when                                                  |
| ------------------- | ----------------------------------------------------------- |
| `fact_missing`      | a `must_include` fact is not stated                         |
| `fact_contradicted` | the answer says something incompatible with it              |
| `forbidden_claim`   | a `must_not_include` claim is asserted (meaning, not words) |
| `faithfulness`      | a claim is not supported by the cited quotes (not declines) |

The judge sees each citation's quote and the passage around it (`answer.quoteContext`), as the
system's verify judge does (C21). A claim the quote's passage states but the quote itself doesn't is a
**loose citation**: true and grounded, but pointed at the wrong line. It is listed as a note and
counted in citation precision; it does not fail the question. A claim no citation's passage supports
fails `faithfulness`.

If the judge's evidence is not found in the answer, the report says "check by hand". It does not
change the result. A judge reply that skips a fact or claim is an error, never a pass.

### Layer 3: scoring

Each turn is `PASS`, `FAIL` (with the failed checks) or `ERROR`.

- **The system threw** (answering, or applying a change): `FAIL` with `system_error`. It counts in
  every rate. It is not a wrong answer, because the user was told nothing.
- **The eval could not judge** (the judge or the harness threw): `ERROR`. Listed apart and left out
  of the rates. A question with a failed turn stays failed even if another turn is `ERROR`.

## Reading the report

The table has one row per turn: expected and actual outcome, cited articles (`BAD` when a citation
check failed), facts present out of expected (and how many forbidden claims were asserted),
faithfulness (`loose (n)` for loose citations), latency of the answer (judging not included) and the result. Below it: one line per
failed check, the proposals accepted for q14/q15, and the summary. Tokens and cost are shown for the
system and for the judge apart, per task.

| Metric                | Meaning                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| **Wrong-answer rate** | **headline.** Questions where the user was told something wrong (see below)                         |
| Pass rate             | questions where every check passed                                                                  |
| Decline precision     | of the declines made, how many were expected                                                        |
| Decline recall        | of the expected declines, how many were made                                                        |
| Citation accuracy     | turns that should cite: required citations, verbatim quotes, current versions                       |
| Citation precision    | judged answers with no loose citation (a fact in the quote's passage, not in the quote)             |
| Average latency       | per answer                                                                                          |
| Tokens, cost          | every chat call, per task, system and judge apart; thinking tokens shown apart and priced as output |
| System errors         | answers the system failed to produce (already counted as failures)                                  |
| Eval errors           | answers the judge or harness failed on, and the questions left out of the rates                     |

**A wrong answer** is: answering (fully or partly) a question that should be declined, or any of
`fact_contradicted`, `forbidden_claim`, `forbidden_token`, `faithfulness`, `quotes`. Declining too
much, leaving a fact out or missing a citation fails the question but is not a wrong answer: a wrong
answer is worse than no answer.

The cost is an estimate from the price table in [`src/usage.ts`](src/usage.ts) (read 2026-12-07;
`gemini-3.8-flash` doubles on 2027-01-01). Embedding calls are not counted. A model missing from the
table makes the cost `n/a`.

The same data, with full answers, citations and every judge verdict, is written to
`eval/results/*.json` (gitignored).

## Checking the judge

Once, before trusting the numbers (D12): run `pnpm eval`, open the JSON report and compare each
`turns[].judgement` verdict with your own reading of `turns[].answer`. Then `--repeat 3` shows which
questions are flaky.

## Changing questions

The field conventions are at the top of `questions.yaml`. Unknown keys are rejected. Add
`forbidden_tokens` only for strings that no correct answer could contain.
