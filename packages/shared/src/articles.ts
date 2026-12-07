import { z } from 'zod';

import {
  ArticleIdSchema,
  PageQuerySchema,
  PersonNameSchema,
  TimestampSchema,
  UuidSchema,
  optionalText,
  pageOf,
  requiredText,
} from './common.ts';
import { ArticleCategorySchema, VersionSourceSchema, VersionStatusSchema } from './enums.ts';
import { LIMITS } from './limits.ts';

/** Editable article content. Used by manual edits, proposals (proposed/base content) and edit-and-accept. */
export const ArticleContentSchema = z.object({
  title: requiredText(LIMITS.titleMaxChars),
  category: ArticleCategorySchema,
  tags: z.array(requiredText(LIMITS.tagMaxChars)).max(LIMITS.tagsMax),
  bodyMd: requiredText(LIMITS.bodyMaxChars),
});
export type ArticleContent = z.infer<typeof ArticleContentSchema>;

/** Minimal reference to an article (inside proposals, citations, ...). */
export const ArticleRefSchema = z.object({
  id: ArticleIdSchema,
  title: z.string(),
});
export type ArticleRef = z.infer<typeof ArticleRefSchema>;

/** Minimal reference to an article version. */
export const VersionRefSchema = z.object({
  id: UuidSchema,
  versionNo: z.number().int().min(1),
});
export type VersionRef = z.infer<typeof VersionRefSchema>;

/** One immutable article version (append-only history, D6). */
export const ArticleVersionSchema = z.object({
  id: UuidSchema,
  articleId: ArticleIdSchema,
  versionNo: z.number().int().min(1),
  title: z.string(),
  category: ArticleCategorySchema,
  tags: z.array(z.string()),
  /** Public help-center URL; null for articles created in Knowledge Brain. */
  url: z.string().nullable(),
  bodyMd: z.string(),
  status: VersionStatusSchema,
  source: VersionSourceSchema,
  /** Proposal that produced this version (source `proposal`). */
  proposalId: UuidSchema.nullable(),
  /** Version this one was copied from (source `rollback`). */
  rolledBackFromVersionId: UuidSchema.nullable(),
  author: z.string(),
  note: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type ArticleVersion = z.infer<typeof ArticleVersionSchema>;

/** Version history entry (no body; fetch the version for its content). */
export const ArticleVersionSummarySchema = ArticleVersionSchema.omit({ bodyMd: true });
export type ArticleVersionSummary = z.infer<typeof ArticleVersionSummarySchema>;

/** Library list item: the article's current version, summarized. */
export const ArticleSummarySchema = z.object({
  id: ArticleIdSchema,
  title: z.string(),
  category: ArticleCategorySchema,
  tags: z.array(z.string()),
  url: z.string().nullable(),
  /** Current version's status. */
  status: VersionStatusSchema,
  currentVersion: VersionRefSchema,
  /** Article row creation (seeded articles: their original `updated_at`). */
  createdAt: TimestampSchema,
  /** Current version's `createdAt`. */
  updatedAt: TimestampSchema,
  /** Pending proposals for this article (library column, article banner; C12). Derived at read time. */
  pendingProposals: z.number().int().min(0),
});
export type ArticleSummary = z.infer<typeof ArticleSummarySchema>;

/** Article page: summary + the full current version. */
export const ArticleDetailSchema = ArticleSummarySchema.extend({
  bodyMd: z.string(),
  /** How the current version was created, by whom and why. */
  source: VersionSourceSchema,
  author: z.string(),
  note: z.string().nullable(),
});
export type ArticleDetail = z.infer<typeof ArticleDetailSchema>;

// --- Requests -----------------------------------------------------------------

/** GET /api/articles. `q` is a keyword search over title + body; omitted filters match everything. */
export const ListArticlesQuerySchema = PageQuerySchema.extend({
  q: z.string().trim().max(LIMITS.searchQueryMaxChars).optional(),
  category: ArticleCategorySchema.optional(),
  status: VersionStatusSchema.optional(),
});
export type ListArticlesQuery = z.infer<typeof ListArticlesQuerySchema>;

export const ArticleListResponseSchema = pageOf(ArticleSummarySchema);
export type ArticleListResponse = z.infer<typeof ArticleListResponseSchema>;

/** Common fields of every manual write. `baseVersionId` is the optimistic lock (D6): mismatch → 409 OUTDATED. */
const ManualWriteSchema = z.object({
  baseVersionId: UuidSchema,
  author: PersonNameSchema,
  note: optionalText(LIMITS.noteMaxChars),
});

/** PUT /api/articles/:id — manual edit; creates a new version with source `manual`. */
export const UpdateArticleRequestSchema = ManualWriteSchema.extend(ArticleContentSchema.shape);
export type UpdateArticleRequest = z.infer<typeof UpdateArticleRequestSchema>;

/** POST /api/articles/:id/archive — creates a new version with status `archived`. */
export const ArchiveArticleRequestSchema = ManualWriteSchema;
export type ArchiveArticleRequest = z.infer<typeof ArchiveArticleRequestSchema>;

/** POST /api/articles/:id/rollback — creates a new version copied from `toVersionId` (source `rollback`). */
export const RollbackArticleRequestSchema = ManualWriteSchema.extend({
  toVersionId: UuidSchema,
});
export type RollbackArticleRequest = z.infer<typeof RollbackArticleRequestSchema>;

export const ArticleVersionsResponseSchema = z.object({
  /** Newest first. */
  items: z.array(ArticleVersionSummarySchema),
});
export type ArticleVersionsResponse = z.infer<typeof ArticleVersionsResponseSchema>;

export const ArticleVersionParamsSchema = z.object({
  id: ArticleIdSchema,
  versionId: UuidSchema,
});
