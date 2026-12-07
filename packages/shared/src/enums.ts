import { z } from 'zod';

/**
 * Domain enums: the single source of truth for every closed set of values.
 * `@kb/db` builds its Postgres enums from these arrays, so adding a value here requires a migration.
 */

/** Help-center categories (the five used by the TaskFlow knowledge base). */
export const ARTICLE_CATEGORIES = [
  'Boards',
  'Views',
  'Automations',
  'Integrations',
  'Plans & Billing',
] as const;
export const ArticleCategorySchema = z.enum(ARTICLE_CATEGORIES);
export type ArticleCategory = z.infer<typeof ArticleCategorySchema>;

/** Kind of product change (CSV `change_type`, or derived by the normalize step for manual changes). */
export const CHANGE_TYPES = ['update', 'new_feature', 'deprecation'] as const;
export const ChangeTypeSchema = z.enum(CHANGE_TYPES);
export type ChangeType = z.infer<typeof ChangeTypeSchema>;

/** Where a product change came from. */
export const CHANGE_SOURCES = ['feed', 'manual'] as const;
export const ChangeSourceSchema = z.enum(CHANGE_SOURCES);
export type ChangeSource = z.infer<typeof ChangeSourceSchema>;

/**
 * Processing status of a product change.
 * `waiting_for_ai`: stored while no LLM key is configured; enqueued when the worker starts with a key (C2).
 */
export const CHANGE_STATUSES = [
  'received',
  'waiting_for_ai',
  'processing',
  'proposed',
  'no_impact',
  'failed',
] as const;
export const ChangeStatusSchema = z.enum(CHANGE_STATUSES);
export type ChangeStatus = z.infer<typeof ChangeStatusSchema>;

/** What a proposal does to the knowledge base. */
export const PROPOSAL_TYPES = ['create', 'update', 'archive'] as const;
export const ProposalTypeSchema = z.enum(PROPOSAL_TYPES);
export type ProposalType = z.infer<typeof ProposalTypeSchema>;

/**
 * Review status of a proposal. `superseded`: replaced by a correcting change or by a regenerated
 * proposal (C4). "Outdated" is NOT a status: it is computed at read time (see `Proposal.isOutdated`).
 */
export const PROPOSAL_STATUSES = ['pending', 'accepted', 'rejected', 'superseded'] as const;
export const ProposalStatusSchema = z.enum(PROPOSAL_STATUSES);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

/** Status carried by an article version. The article's status is its current version's status. */
export const VERSION_STATUSES = ['active', 'archived'] as const;
export const VersionStatusSchema = z.enum(VERSION_STATUSES);
export type VersionStatus = z.infer<typeof VersionStatusSchema>;

/** How an article version was created. */
export const VERSION_SOURCES = ['seed', 'manual', 'proposal', 'rollback'] as const;
export const VersionSourceSchema = z.enum(VERSION_SOURCES);
export type VersionSource = z.infer<typeof VersionSourceSchema>;

/** Outcome of answering a question. */
export const ANSWER_OUTCOMES = ['answered', 'partial', 'declined'] as const;
export const AnswerOutcomeSchema = z.enum(ANSWER_OUTCOMES);
export type AnswerOutcome = z.infer<typeof AnswerOutcomeSchema>;

/** Why a question was declined. */
export const DECLINE_REASONS = [
  'not_covered',
  'verification_failed',
  'off_topic',
  'injection',
] as const;
export const DeclineReasonSchema = z.enum(DECLINE_REASONS);
export type DeclineReason = z.infer<typeof DeclineReasonSchema>;

/**
 * Decline reasons that are knowledge gaps (C9). Off-topic and prompt-injection declines are logged as
 * questions but are not gaps. The missing part of a partial answer is a gap with reason `not_covered`.
 */
export const GAP_REASONS = [
  'not_covered',
  'verification_failed',
] as const satisfies readonly DeclineReason[];
export const GapReasonSchema = z.enum(GAP_REASONS);
export type GapReason = z.infer<typeof GapReasonSchema>;

/** True when a decline for this reason should be listed as a knowledge gap (C9). */
export function isGapReason(reason: DeclineReason): reason is GapReason {
  return (GAP_REASONS as readonly DeclineReason[]).includes(reason);
}

/** Reviewer feedback that a lesson was learned from. */
export const LESSON_FEEDBACK_KINDS = ['rejected', 'edited'] as const;
export const LessonFeedbackKindSchema = z.enum(LESSON_FEEDBACK_KINDS);
export type LessonFeedbackKind = z.infer<typeof LessonFeedbackKindSchema>;

/** Reviewer lesson status (data-model.md). Disabled lessons are never retrieved. */
export const LESSON_STATUSES = ['active', 'disabled'] as const;
export const LessonStatusSchema = z.enum(LESSON_STATUSES);
export type LessonStatus = z.infer<typeof LessonStatusSchema>;

/** Kinds of warning attached to a saved proposal (C5). */
export const PROPOSAL_WARNING_KINDS = ['lesson_conflict'] as const;
export const ProposalWarningKindSchema = z.enum(PROPOSAL_WARNING_KINDS);
export type ProposalWarningKind = z.infer<typeof ProposalWarningKindSchema>;
