import { z } from 'zod';

import { ArticleContentSchema, ArticleRefSchema, VersionRefSchema } from './articles.ts';
import { ChangeRefSchema } from './changes.ts';
import {
  ArticleIdSchema,
  PersonNameSchema,
  TimestampSchema,
  UuidSchema,
  listOf,
  optionalText,
} from './common.ts';
import { ProposalStatusSchema, ProposalTypeSchema } from './enums.ts';
import { AppliedLessonSchema } from './lessons.ts';
import { LIMITS } from './limits.ts';
import { TraceSchema } from './trace.ts';

/** Proposed content of a proposal. Same shape as editable article content. */
export const ProposedContentSchema = ArticleContentSchema;
export type ProposedContent = z.infer<typeof ProposedContentSchema>;

/**
 * One targeted edit of an update proposal (D9). Applied by code at draft time: `find` must match the
 * base body exactly once (C3). Edits are the reviewable hunks with their reasons; the content that
 * gets published is `proposed` (see `ProposalSchema`).
 */
export const ProposalEditSchema = z.object({
  find: z.string().min(1),
  replace: z.string(),
  reason: z.string().min(1),
});
export type ProposalEdit = z.infer<typeof ProposalEditSchema>;

/** Evidence behind a proposal: a quote from the change or from an article. */
export const EvidenceSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('change'), quote: z.string().min(1) }),
  z.object({ source: z.literal('article'), articleId: ArticleIdSchema, quote: z.string().min(1) }),
]);
export type Evidence = z.infer<typeof EvidenceSchema>;

/** Warning saved on a proposal, e.g. the lesson compliance check failed twice (C5). */
export const ProposalWarningSchema = z.object({
  kind: z.literal('lesson_conflict'),
  lessonId: UuidSchema,
  message: z.string(),
});
export type ProposalWarning = z.infer<typeof ProposalWarningSchema>;

/** A knowledge-base proposal produced by a product change, as shown in the review queue. */
export const ProposalSchema = z.object({
  id: UuidSchema,
  type: ProposalTypeSchema,
  status: ProposalStatusSchema,
  change: ChangeRefSchema,
  /** Target article. Null for a `create` proposal until it is accepted. */
  article: ArticleRefSchema.nullable(),
  /** Version the proposal was drafted against. Null for `create`. */
  baseVersion: VersionRefSchema.nullable(),
  /** Target article's current version now. Null for `create` (before acceptance). */
  currentVersion: VersionRefSchema.nullable(),
  /**
   * Computed at read time, never stored (C4): true when the proposal is pending and the article's
   * current version is no longer `baseVersion`. Accepting it then returns 409 OUTDATED.
   */
  isOutdated: z.boolean(),
  /**
   * The single source of truth for what accepting publishes: full new content for `create`/`update`,
   * null for `archive`. For `update` it is the result of applying `edits` to the base version when
   * the proposal was drafted. Accept publishes it as is (or the reviewer's `edited` content) and
   * never re-applies `edits`.
   */
  proposed: ProposedContentSchema.nullable(),
  /** Base version content, for diffing. Null for `create`. */
  base: ProposedContentSchema.nullable(),
  /**
   * Targeted edits with a reason each (`update` only; empty otherwise): the reviewable hunks that
   * produced `proposed`. For display; never applied again.
   */
  edits: z.array(ProposalEditSchema),
  rationale: z.string(),
  evidence: z.array(EvidenceSchema),
  appliedLessons: z.array(AppliedLessonSchema),
  warnings: z.array(ProposalWarningSchema),
  /** Per-step graph trace (the "Why?" panel). Only returned by GET /api/proposals/:id. */
  trace: TraceSchema.optional(),
  reviewer: z.string().nullable(),
  reviewReason: z.string().nullable(),
  /** True when accepted with reviewer-edited content (edit-and-accept). */
  reviewerEdited: z.boolean(),
  reviewedAt: TimestampSchema.nullable(),
  /** Version created when the proposal was accepted. */
  resultingVersionId: UuidSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Proposal = z.infer<typeof ProposalSchema>;

// --- Requests -----------------------------------------------------------------

/** GET /api/proposals. Omitted filters match everything. Newest first. */
export const ListProposalsQuerySchema = z.object({
  status: ProposalStatusSchema.optional(),
  changeId: UuidSchema.optional(),
  articleId: ArticleIdSchema.optional(),
  type: ProposalTypeSchema.optional(),
});
export type ListProposalsQuery = z.infer<typeof ListProposalsQuerySchema>;

export const ProposalListResponseSchema = listOf(ProposalSchema);
export type ProposalListResponse = z.infer<typeof ProposalListResponseSchema>;

/**
 * POST /api/proposals/:id/accept. With `edited` it is edit-and-accept: the reviewer's content is
 * published instead of `proposed` and always yields a lesson candidate (C8). `edited` is not allowed
 * for `archive` proposals.
 */
export const AcceptProposalRequestSchema = z.object({
  reviewer: PersonNameSchema,
  edited: ProposedContentSchema.optional(),
  reason: optionalText(LIMITS.reasonMaxChars),
});
export type AcceptProposalRequest = z.infer<typeof AcceptProposalRequestSchema>;

/** POST /api/proposals/:id/reject. The reason is optional (C8); no reason → no lesson. */
export const RejectProposalRequestSchema = z.object({
  reviewer: PersonNameSchema,
  reason: optionalText(LIMITS.reasonMaxChars),
});
export type RejectProposalRequest = z.infer<typeof RejectProposalRequestSchema>;

/**
 * POST /api/proposals/:id/regenerate — re-draft against the article's latest version (C4).
 * Runs in the worker; the old proposal becomes `superseded` when the new one is saved.
 */
export const RegenerateProposalRequestSchema = z.object({
  reviewer: PersonNameSchema,
});
export type RegenerateProposalRequest = z.infer<typeof RegenerateProposalRequestSchema>;

/** 202 response of regenerate: the job was queued. */
export const RegenerateProposalResponseSchema = z.object({
  proposalId: UuidSchema,
  queued: z.literal(true),
});
export type RegenerateProposalResponse = z.infer<typeof RegenerateProposalResponseSchema>;
