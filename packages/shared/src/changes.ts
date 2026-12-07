import { z } from 'zod';

import { PersonNameSchema, TimestampSchema, UuidSchema, listOf, requiredText } from './common.ts';
import { ChangeSourceSchema, ChangeStatusSchema, ChangeTypeSchema } from './enums.ts';
import { LIMITS } from './limits.ts';

/** Minimal reference to a product change. */
export const ChangeRefSchema = z.object({
  id: UuidSchema,
  /** `CHG-001` for feed changes; a generated uuid for manual changes. */
  externalId: z.string(),
  /** Null for a manual change until the normalize step has run. */
  title: z.string().nullable(),
});
export type ChangeRef = z.infer<typeof ChangeRefSchema>;

/** Number of proposals per status produced by a change. */
export const ProposalCountsSchema = z.object({
  pending: z.number().int().min(0),
  accepted: z.number().int().min(0),
  rejected: z.number().int().min(0),
  superseded: z.number().int().min(0),
});
export type ProposalCounts = z.infer<typeof ProposalCountsSchema>;

/** A product change (feed row or manual submission) and its processing state. */
export const ProductChangeSchema = z.object({
  id: UuidSchema,
  source: ChangeSourceSchema,
  externalId: z.string(),
  /** Null for a manual change until normalized. */
  title: z.string().nullable(),
  /** Null for a manual change until normalized. */
  changeType: ChangeTypeSchema.nullable(),
  plansAffected: z.array(z.string()),
  /** Release-note text (feed) or the submitted free text (manual). */
  description: z.string(),
  publishedAt: TimestampSchema,
  /** Manual changes: who submitted it. Null for feed changes. */
  author: z.string().nullable(),
  status: ChangeStatusSchema,
  /** Last processing error (status `failed`, or a dropped proposal, C3). */
  error: z.string().nullable(),
  /** The earlier change this one corrects (D9), e.g. CHG-004 → CHG-001. */
  supersedes: ChangeRefSchema.nullable(),
  proposalCounts: ProposalCountsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ProductChange = z.infer<typeof ProductChangeSchema>;

// --- Requests -----------------------------------------------------------------

/** GET /api/changes. Newest `publishedAt` first. */
export const ListChangesQuerySchema = z.object({
  status: ChangeStatusSchema.optional(),
});
export type ListChangesQuery = z.infer<typeof ListChangesQuerySchema>;

export const ChangeListResponseSchema = listOf(ProductChangeSchema);
export type ChangeListResponse = z.infer<typeof ChangeListResponseSchema>;

/** POST /api/changes — manual change; stored with source `manual`, status `received` (or `waiting_for_ai`). */
export const CreateChangeRequestSchema = z.object({
  text: requiredText(LIMITS.changeTextMaxChars),
  author: PersonNameSchema,
});
export type CreateChangeRequest = z.infer<typeof CreateChangeRequestSchema>;
