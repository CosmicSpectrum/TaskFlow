# B4: Change graph and learning loop

Model: Opus · Read `docs/briefs/README.md` first.

## Goal
Implement `packages/core/src/changes/` and `packages/core/src/lessons/`: turn a product change into precise, explained proposals (create / update / archive), and make reviewer feedback improve future proposals.

## You own
- `packages/core/src/changes/**`, `packages/core/src/lessons/**` (graph, nodes, prompts in their own files; keep `applyEdits` and `referencedChangeIds`)
- Tests for them, and the step files `packages/core/test/specs/proposals.spec.ts` and `learning-loop.spec.ts`

## Build (D9, D10, C3–C6, C8)
- `processChange(deps, changeId)` as an explicit LangGraph:
  1. **normalize** (task `normalize`): structured facts: features, old → new names, plans, limits changed, change type, effective dates, and 3–5 search queries **including old names**. Manual free text gets the same shape. Detect corrections in phrasing ("the November 16 announcement") in addition to B3's id detection; a correction is drafted against the **combined facts** of both notes (C-corrections in D9) and calls `markSupersededForChange` on the earlier change.
  2. **retrieve lessons** (C6): `retrieveLessons` by similarity, filtered by change type only, top `MAX_APPLIED_LESSONS`.
  3. **candidates:** `searchArticles` over the queries (k = 10).
  4. **screen** each candidate in parallel (task `screen`): affected yes/no, how (contradicts / incomplete / obsolete / unrelated), evidence quote.
  5. **plan** (task `plan`): actions update(kb-x) / archive(kb-y) / create(new) or no impact, each with a rationale; lessons included as "Reviewer rules (must follow)". Drafting knows **today's date** (`deps.clock`): future-dated deprecations get a notice, not an archive.
  6. **draft** per action (task `draft`): update → targeted `{ find, replace, reason }` edits (never a full rewrite); create → full article with a sibling in the same category as a style example; archive → reason + optional replacement. Never invent product facts the release note doesn't state.
  7. **validate:** `applyEdits` (each `find` matches exactly once; one retry with the error, then drop the proposal and record the error on the change, C3); **compliance check** (task `compliance`) against applied lessons: one retry, then save with a `lesson_conflict` warning (C5).
  8. **persist** in one transaction: replace the change's pending proposals (idempotent on retry), `proposed` = edits applied to the base (authoritative), base version, rationale, evidence, applied lessons, warnings, trace; set the change status (`proposed` / `no_impact`).
- `regenerateProposal`: re-draft one proposal against the current version; old → `superseded`, new pending for the same change + article (C4).
- **Lessons:** `extractLesson` (task `lesson`): from a rejection reason or the diff between draft and reviewer edit → one general imperative rule with its "when" condition, scope = change types, or "no lesson" when case-specific. Good/bad examples in the prompt. No merge/dedupe (deliberate open point). `checkCompliance`.

## Acceptance
- `specs/proposals.feature` and `specs/learning-loop.feature`: `@deterministic` scenarios passing with fake models (edits exact-match rule, superseding, compliance warning, idempotent retry, no lesson without a reason).
- Graph-path tests: no impact, update, create, archive, correction, validation failure → retry → drop, compliance failure → warning.
- Prompts are short, readable files; the user will rework them during review.

## Not yours
The job wiring (B3), accept/reject (B1), routes (B5), UI (B6).
