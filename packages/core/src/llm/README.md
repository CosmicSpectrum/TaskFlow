# core/llm — models per task

Every LLM call belongs to one **task**; the task picks the model and its optional temperature from env
(D4, C11) and its thinking level (C20). Switching a model is an env change; switching provider is a new
branch in `createModelProvider`.

| Task         | Used by                                       | Env variable       | Temperature variable       | Default model           | Thinking (default) | Why                                                                                  |
| ------------ | --------------------------------------------- | ------------------ | -------------------------- | ----------------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `answer`     | answer graph: generate the cited answer       | `MODEL_ANSWER`     | `MODEL_ANSWER_TEMPERATURE` | `gemini-3.8-flash`      | low                | High volume, latency-sensitive, must stay faithful to sources.                       |
| `rewrite`    | answer graph: follow-up → standalone question | `MODEL_ANSWER`     | `MODEL_ANSWER_TEMPERATURE` | `gemini-3.8-flash`      | low                | Only when there is history; flash-lite returned follow-ups unchanged (C21).          |
| `grade`      | answer graph: relevance of all chunks         | `MODEL_SCREEN`     | `MODEL_SCREEN_TEMPERATURE` | `gemini-3.5-flash-lite` | minimal            | A short judgement on the latency path of every question (C20: was `MODEL_ANSWER`).   |
| `verify`     | answer graph: LLM judge of the first draft    | `MODEL_SCREEN`     | `MODEL_SCREEN_TEMPERATURE` | `gemini-3.5-flash-lite` | minimal            | Every answer; its rejections proved reliable (C22). Sees each quote's passage (C21). |
| `reverify`   | answer graph: judge of 2nd and trimmed drafts | `MODEL_ANSWER`     | `MODEL_ANSWER_TEMPERATURE` | `gemini-3.8-flash`      | low                | Only on the retry path, where flash-lite rejected correct multi-quote claims (C22).  |
| `normalize`  | change graph: structured change, corrections  | `MODEL_DRAFT`      | `MODEL_DRAFT_TEMPERATURE`  | `gemini-4-hydrogen`     | low                | Once per change; its output steers every later step.                                 |
| `screen`     | change graph: per candidate article           | `MODEL_SCREEN`     | `MODEL_SCREEN_TEMPERATURE` | `gemini-3.5-flash-lite` | minimal            | Runs per article per change: dominates cost at 1,000 articles.                       |
| `plan`       | change graph: create / update / archive plan  | `MODEL_DRAFT`      | `MODEL_DRAFT_TEMPERATURE`  | `gemini-4-hydrogen`     | provider default   | Low volume, quality matters most.                                                    |
| `draft`      | change graph: targeted edits / new article    | `MODEL_DRAFT`      | `MODEL_DRAFT_TEMPERATURE`  | `gemini-4-hydrogen`     | provider default   | Low volume, quality matters most.                                                    |
| `compliance` | change graph: does a draft break a lesson?    | `MODEL_SCREEN`     | `MODEL_SCREEN_TEMPERATURE` | `gemini-3.5-flash-lite` | minimal            | D10: a flash-lite judge.                                                             |
| `lesson`     | learning loop: feedback → one general rule    | `MODEL_DRAFT`      | `MODEL_DRAFT_TEMPERATURE`  | `gemini-4-hydrogen`     | provider default   | Generalizing feedback well is the hard part of the loop.                             |
| `judge`      | eval: answer facts / proposal quality         | `MODEL_JUDGE`      | `MODEL_JUDGE_TEMPERATURE`  | `gemini-4-hydrogen`     | provider default   | A judge should be at least as strong as what it judges.                              |
| embeddings   | indexing, retrieval, lessons                  | `MODEL_EMBEDDINGS` | —                          | `gemini-embedding-001`  | —                  | 768 dims, separate `RETRIEVAL_QUERY` / `RETRIEVAL_DOCUMENT`.                         |

## Behaviour

- **No key, no crash (D14).** `createModelProvider(config)` always succeeds. Without `GOOGLE_API_KEY`,
  `configured` is `false` and `chat()` / `embeddings()` throw `LlmNotConfiguredError` (API: 503
  `LLM_NOT_CONFIGURED`). Degraded paths check `configured` first: keyword-only retrieval, null
  embeddings, changes stored as `waiting_for_ai`.
- **Temperature: provider default (C11).** Each chat model uses the optional temperature next to its
  model variable (table above). Unset = no temperature is passed, so the provider default applies
  (Google recommends the default for Gemini 3+).
- **Thinking: per task (C20).** Gemini bills thinking tokens as output and thinks by default, which
  made tiny judgements slow (grade 6–12 s, verify 4–63 s in live run 1). Each task has a code default
  (table above, `TASK_THINKING_DEFAULTS`), overridable per task with `THINKING_LEVEL_<TASK>`
  (`default | minimal | low | medium | high`; `default` = send nothing). Per task, not per model:
  grade and screen share a model but not a need. `geminiThinkingConfig` maps a level to Gemini's
  `thinkingConfig`: `thinkingLevel` (`MINIMAL` … `HIGH`) for Gemini 3 and later, `thinkingBudget`
  (0 / 1,024 / 8,192 / 24,576 tokens; Pro models at least 128) for 2.x. `ChatGoogleGenerativeAI`
  takes it as a constructor field and puts it in every request's `generationConfig` (unit test with
  `fetch` stubbed). `normalize` defaults to `low`: it runs on the draft model, where `minimal` may not
  be supported (Gemini 3.8 Flash rejects `minimal` with a 400, so `rewrite` on the answer model gets
  `low` too). `answer` defaults to `low` since live run 2: at the provider default, answers over
  conflicting sources thought for 20–67 s; at `low` the same answers took 6–10 s, still correct.
- **Judge timeout (C20):** `grade`, `verify`, `reverify` and `compliance` run through `invokeWithTimeout`:
  LangChain's per-call `timeout` (`JUDGE_TIMEOUT_MS` = 20 s, which becomes the call's abort signal),
  retried once on timeout (`TimeoutError`), then the error is thrown as before. Other errors and a
  caller's own abort are not retried here.
- **Retries:** LangChain's built-in `AsyncCaller` (p-retry, exponential backoff 1 s, 2 s, 4 s, 8 s with
  random jitter ×[1, 2), 4 retries). We only replace its failure classifier (`retry.ts`), which is
  provider-neutral and decides by HTTP status (`status`, `statusCode`, `response.status`, or Gemini's
  "[429 …]" message):
  - Retry: 408, 409, 429, every 5xx (incl. Anthropic's 529 "overloaded"), network errors (no status).
  - Fail fast: every other 4xx (bad request, auth, not found) and aborts.
  - Retry hints: `retry-after` (seconds or HTTP date), `retry-after-ms`, and Gemini's body hint
    ("Please retry in 23.4s" / `retryDelay`). The longest becomes the minimum wait, on any retryable
    status; a hint over 60 s fails instead. LangChain's default classifier misses Gemini's body hint
    and gives up on such 429s.
  - `isRetryableLlmError` exposes the same classification to jobs (e.g. the embedding backfill
    fails its job for a retry only when retrying can help).
- **Structured output:** `withStructuredOutput(zodSchema)` becomes Gemini's `responseSchema`, an
  OpenAPI subset that rejects JSON-Schema type lists and unions. So model-facing schemas never use
  `.nullable()`, unions, literals or tuples: "none" is `""` (or a named enum value such as `"none"`),
  mapped back to `null` right after the call (`structured-output.ts`). Every schema is listed in
  `MODEL_OUTPUT_SCHEMAS` (`@kb/core/testing`) and checked against Gemini, after LangChain's own
  conversion, by `test/unit/gemini-response-schemas.test.ts` (eval's judge in `eval/test/judge.test.ts`).
- **Token usage:** run model calls inside a `TraceRecorder` step and pass `step.config` to `invoke`; a
  callback sums `usage_metadata` (works through `withStructuredOutput`). Every step records
  `inputTokens`, `outputTokens` (the visible reply) and `thinkingTokens` (C20). `@langchain/google-genai`
  2.3.8 drops Gemini's `thoughtsTokenCount` but keeps it in `total_tokens`, so `readUsage` takes
  thinking = total − input − output (or `output_token_details.reasoning` for providers that count it
  inside the output). Billed output = output + thinking.
- **Token estimates** (`estimateTokens`, ~4 chars per token) are for budgets only (chunk cap, history
  window).
- **Embeddings:** `gemini-embedding-001` truncated to 768 dims (`outputDimensionality`). Vectors are
  not re-normalized: cosine distance is scale-invariant. `@langchain/google-genai`'s `embedDocuments`
  returns empty vectors for a failed batch instead of throwing, so we use `ThrowingGoogleEmbeddings`:
  one `embedQuery`-style request per text (same task type and dims), sent in groups of
  `EMBEDDING_CONCURRENCY` (5), so a failure
  throws the provider's error and goes through the retry classifier. Any vector that is not 768 finite
  numbers is still treated as "not embedded" (C1).

## Tests

`@kb/core/testing` provides `createFakeModelProvider` (`ScriptedChatModel` per task, structured output
supported) and `HashEmbeddings` (deterministic 768-dim feature hashing; similar texts get similar
vectors). No test calls a real model.
