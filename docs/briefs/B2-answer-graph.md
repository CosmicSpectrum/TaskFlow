# B2: Answer graph (grounded answers, citations, honest declines, follow-ups)

Model: Opus · Read `docs/briefs/README.md` first.

## Goal
Implement `packages/core/src/answer/`: the LangGraph answer graph behind `POST /api/ask`, plus conversations and knowledge gaps. The brief's core rule: answer only from the knowledge base, cite, and decline + flag the gap when the information isn't there. **A wrong answer is worse than no answer.**

## You own
- `packages/core/src/answer/**` (graph, nodes, prompts in their own files)
- Tests for it, and the step files `packages/core/test/specs/answering.spec.ts` and `follow-ups.spec.ts`

## Build (D7, C9, follow-ups)
- `buildHistoryWindow`: sliding window of the last `CHAT_HISTORY_TURNS` turns → earlier answers truncated to `CHAT_ANSWER_TRUNCATE_CHARS`, answer text only → total cap `CHAT_HISTORY_MAX_TOKENS`, dropping oldest first. History is loaded server-side from `questions` by `conversation_id`; the client never sends history.
- Graph, as an explicit LangGraph with bounded loops:
  1. **rewrite** (task `rewrite`, only when history exists) → standalone question. Only this step sees history.
  2. **retrieve** with `searchChunks` (k = 8).
  3. **grade** (task `grade`): one call grades all chunks with a rubric (relevant = needed to answer part of the question; which part).
  4. Nothing relevant → **rewrite the query once** → retrieve → grade (max 1 retry).
  5. **generate** (task `answer`): structured `{ answer, citations[{ articleId, versionId, quote }], status: answered | partial | declined, missingPart?, declineReason? }`. Sources are passed with their `updatedAt`, newest first; if sources disagree, prefer the newer and say so.
  6. **verify**: (a) deterministic: every quote appears verbatim (after normalizing whitespace, Markdown symbols and case) in the cited version; (b) judge (task `verify`): every claim supported by the cited quotes. On failure: regenerate once with the specific feedback; second failure → decline with `verification_failed`.
  7. Persist the question (`questions` row: outcome, citations incl. `versionNo` / `versionCreatedAt`, standalone question, trace) and record gaps per C9 (not covered, verification failed, missing part of partial answers; never off-topic or injection).
- Prompt injection / off-topic: user text is data; declines with `injection` / `off_topic`, no gap.
- `getConversation`, `listGaps` (aggregated by question: times asked, last asked, reason).
- No API key → throw `LlmNotConfiguredError` (B5 maps it to 503).

## Acceptance
- `specs/answering.feature` and `specs/follow-ups.feature`: all `@deterministic` scenarios passing with fake models (scripted responses exercise every path: answered, partial, declined, rewrite-retry, verification retry, verification failure, conflict).
- Every step traced with latency and tokens.
- The prompts are short, readable files; the user will rework them during review.

## Not yours
The HTTP route (B5), the chat UI (B6), the eval (B7).
