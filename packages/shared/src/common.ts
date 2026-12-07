import { z } from 'zod';

import { LIMITS } from './limits.ts';

/*
 * Conventions for every contract in this package:
 * - JSON field names are camelCase; timestamps are ISO-8601 strings (UTC, e.g. `2026-12-07T10:00:00.000Z`).
 * - Response fields are always present; an absent value is `null` (never omitted), except fields
 *   documented as optional (e.g. `Proposal.trace`, only returned by the detail route).
 * - Request bodies use optional fields for absent values.
 */

/** Article id: `kb-` followed by at least three digits (`kb-001`; new articles continue `kb-031`). */
export const ArticleIdSchema = z
  .string()
  .regex(/^kb-\d{3,}$/, 'Expected an article id like kb-001');
export type ArticleId = z.infer<typeof ArticleIdSchema>;

/** UUID primary key (versions, changes, proposals, lessons, questions, conversations). */
export const UuidSchema = z.uuid();

/** ISO-8601 timestamp string, as produced by `Date.prototype.toISOString()`. */
export const TimestampSchema = z.iso.datetime({ offset: true });

/** Free-text person name (author, reviewer). Trimmed, non-empty. No auth in the MVP (D11). */
export const PersonNameSchema = z.string().trim().min(1).max(LIMITS.personNameMaxChars);

/** Required free text, trimmed, non-empty, bounded. */
export function requiredText(max: number) {
  return z.string().trim().min(1).max(max);
}

/**
 * Optional free text for request bodies. Trimmed; an empty or whitespace-only string is treated as
 * absent (`undefined`), so clients may send `""` from an empty input.
 */
export function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value === '' ? undefined : value));
}

/** Pagination query (`?page=1&pageSize=20`). Query strings are coerced to numbers. */
export const PageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(LIMITS.maxPageSize).default(LIMITS.defaultPageSize),
});
export type PageQuery = z.infer<typeof PageQuerySchema>;

/** Paginated list response. */
export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  });
}

/** Non-paginated list response. */
export function listOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item) });
}

/** Route params for article routes. */
export const ArticleIdParamsSchema = z.object({ id: ArticleIdSchema });
/** Route params for uuid-keyed resources. */
export const UuidParamsSchema = z.object({ id: UuidSchema });
