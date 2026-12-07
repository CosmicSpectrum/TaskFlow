/**
 * Learning loop (owner: B4, `core/lessons/`), D10 + C5 + C6.
 */
import type { ChangeType, LessonFeedbackKind, ProposalEdit, ProposedContent } from '@kb/shared';

import type { CoreDeps } from '../deps.ts';
import { NotImplementedError } from '../errors.ts';

const OWNER = 'B4 (core/changes, core/lessons)' as const;

/** Lessons injected into the plan and draft prompts per change (D10: top ~5). */
export const MAX_APPLIED_LESSONS = 5;

/**
 * The `extract-lesson` job: distills a rejection reason or a reviewer's edit (diff between proposed and
 * published content) into ONE general imperative rule scoped to the change's type, or decides "no
 * lesson" for case-specific feedback. Stores it with an embedding (document task type) and links it via
 * `lesson_sources` (kind). Returns the lesson id, or null when no lesson was created.
 * Specs: learning-loop.feature "A lesson records where it came from" (deterministic, scripted
 * extractor); `@llm` scenarios "A rejection becomes a general reviewer lesson", "Case-specific feedback
 * produces no lesson".
 */
export function extractLesson(
  _deps: CoreDeps,
  _input: { proposalId: string; kind: LessonFeedbackKind },
): Promise<{ lessonId: string | null }> {
  throw new NotImplementedError('lessons.extractLesson', OWNER);
}

/** A lesson retrieved for a change. */
export interface RetrievedLesson {
  id: string;
  rule: string;
  /** Cosine similarity to the change text (higher is more relevant). */
  similarity: number;
}

/**
 * Once per change, right after normalize (C6): active lessons whose `scope` contains `changeType`,
 * ranked by vector similarity of their embedding to `text` (the normalized change; query task type),
 * top `k` (default `MAX_APPLIED_LESSONS`). No other filter (not by category or proposal type).
 * Without a usable query embedding, returns [] (lessons are optional context).
 * Specs: learning-loop.feature "Lessons are filtered by change type only", "Only the most relevant
 * lessons are applied", "Relevant lessons are given to drafting and recorded on the proposals".
 */
export function retrieveLessons(
  _deps: CoreDeps,
  _input: { changeType: ChangeType; text: string; k?: number },
): Promise<RetrievedLesson[]> {
  throw new NotImplementedError('lessons.retrieveLessons', OWNER);
}

/** A draft as seen by the compliance check. */
export interface DraftForCompliance {
  type: 'create' | 'update' | 'archive';
  articleId: string | null;
  edits: readonly ProposalEdit[];
  proposed: ProposedContent | null;
  rationale: string;
}

export interface ComplianceResult {
  /** True when the draft follows every applied lesson. */
  compliant: boolean;
  /** Lessons the draft breaks, with the judge's explanation (fed back into the one regeneration). */
  violations: { lessonId: string; explanation: string }[];
}

/**
 * Flash-lite judge (task `compliance`) in the validation step (D10): does the draft break any applied
 * lesson? The change graph regenerates once naming the violated lessons; if the second draft still
 * violates, the proposal is saved with a `lesson_conflict` warning "may conflict with lesson #N" (C5).
 * Specs: learning-loop.feature "A draft that breaks an applied lesson is regenerated once", "A draft
 * that still breaks a lesson is saved with a visible warning".
 */
export function checkCompliance(
  _deps: CoreDeps,
  _input: { draft: DraftForCompliance; lessons: readonly RetrievedLesson[] },
): Promise<ComplianceResult> {
  throw new NotImplementedError('lessons.checkCompliance', OWNER);
}
