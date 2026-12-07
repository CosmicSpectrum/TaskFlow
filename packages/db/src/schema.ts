/**
 * Drizzle table definitions (docs/data-model.md). Enum values come from @kb/shared, the single
 * source of truth; changing them requires `pnpm db:generate` and a committed migration.
 *
 * Embedding columns are `vector(768)`: EMBEDDING_DIMENSIONS (env) must match, and changing it needs
 * a new migration (plus re-embedding).
 */
import {
  ANSWER_OUTCOMES,
  ARTICLE_CATEGORIES,
  CHANGE_SOURCES,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  DECLINE_REASONS,
  EMBEDDING_DIMENSIONS,
  LESSON_FEEDBACK_KINDS,
  LESSON_STATUSES,
  PROPOSAL_STATUSES,
  PROPOSAL_TYPES,
  VERSION_SOURCES,
  VERSION_STATUSES,
  type Evidence,
  type ProposalEdit,
  type ProposalWarning,
  type ProposedContent,
  type StoredCitation,
  type Trace,
} from '@kb/shared';
import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

import { tsvector } from './columns.ts';

// --- Enums ------------------------------------------------------------------------

export const articleCategory = pgEnum('article_category', ARTICLE_CATEGORIES);
export const versionStatus = pgEnum('version_status', VERSION_STATUSES);
export const versionSource = pgEnum('version_source', VERSION_SOURCES);
export const changeSource = pgEnum('change_source', CHANGE_SOURCES);
export const changeType = pgEnum('change_type', CHANGE_TYPES);
export const changeStatus = pgEnum('change_status', CHANGE_STATUSES);
export const proposalType = pgEnum('proposal_type', PROPOSAL_TYPES);
export const proposalStatus = pgEnum('proposal_status', PROPOSAL_STATUSES);
export const lessonStatus = pgEnum('lesson_status', LESSON_STATUSES);
export const lessonFeedbackKind = pgEnum('lesson_feedback_kind', LESSON_FEEDBACK_KINDS);
export const answerOutcome = pgEnum('answer_outcome', ANSWER_OUTCOMES);
export const declineReason = pgEnum('decline_reason', DECLINE_REASONS);

// --- Helpers ------------------------------------------------------------------------

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const id = () => uuid('id').primaryKey().defaultRandom();

// --- Articles and versions (D6) -------------------------------------------------------

/**
 * One row per article. Insert order (circular FK): article with `current_version_id` NULL → version →
 * set the pointer. Every later write locks this row (`SELECT … FOR NO KEY UPDATE`), checks the pointer
 * still equals its base version (else 409 OUTDATED), then inserts the next version and moves the
 * pointer.
 */
export const articles = pgTable('articles', {
  id: text('id').primaryKey(),
  currentVersionId: uuid('current_version_id').references((): AnyPgColumn => articleVersions.id),
  createdAt: createdAt(),
});

/**
 * Numbers for new article ids (`kb-031`, …): see `nextArticleId`. The seed moves it past the highest
 * seeded number.
 */
export const articleIdSequence = pgSequence('article_id_seq');

/** Append-only: rows are never updated or deleted. */
export const articleVersions = pgTable(
  'article_versions',
  {
    id: id(),
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id),
    versionNo: integer('version_no').notNull(),
    title: text('title').notNull(),
    category: articleCategory('category').notNull(),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Public help-center URL; NULL for articles created in Knowledge Brain. */
    url: text('url'),
    bodyMd: text('body_md').notNull(),
    status: versionStatus('status').notNull().default('active'),
    source: versionSource('source').notNull(),
    /** Set when source = 'proposal'. */
    proposalId: uuid('proposal_id').references((): AnyPgColumn => proposals.id),
    /** Set when source = 'rollback': the version that was copied. */
    rolledBackFromVersionId: uuid('rolled_back_from_version_id').references(
      (): AnyPgColumn => articleVersions.id,
    ),
    author: text('author').notNull(),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('article_versions_article_id_version_no_unique').on(t.articleId, t.versionNo),
    check('article_versions_version_no_positive', sql`${t.versionNo} >= 1`),
  ],
);

/**
 * Retrieval index: chunks of the CURRENT version of ACTIVE articles only (rebuilt on every write).
 * `embedding` is nullable (C1): a chunk is keyword-searchable immediately and the worker backfills the
 * embedding. `tsv` is generated from title + content (title weighted A, content B).
 */
export const articleChunks = pgTable(
  'article_chunks',
  {
    id: id(),
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id),
    versionId: uuid('version_id')
      .notNull()
      .references(() => articleVersions.id),
    ordinal: integer('ordinal').notNull(),
    /** Article title (denormalized so `tsv` can be a generated column). */
    title: text('title').notNull(),
    heading: text('heading'),
    content: text('content').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    tsv: tsvector('tsv')
      .notNull()
      .generatedAlwaysAs(
        sql`setweight(to_tsvector('english', coalesce("title", '')), 'A') || setweight(to_tsvector('english', coalesce("content", '')), 'B')`,
      ),
    createdAt: createdAt(),
  },
  (t) => [
    unique('article_chunks_version_id_ordinal_unique').on(t.versionId, t.ordinal),
    index('article_chunks_article_id_idx').on(t.articleId),
    index('article_chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('article_chunks_tsv_gin_idx').using('gin', t.tsv),
    /** Embedding backfill queue and `embeddingsPending` count. */
    index('article_chunks_pending_embedding_idx')
      .on(t.id)
      .where(sql`${t.embedding} IS NULL`),
  ],
);

// --- Product changes (D8, D9) ---------------------------------------------------------

export const productChanges = pgTable(
  'product_changes',
  {
    id: id(),
    source: changeSource('source').notNull(),
    /** `CHG-001` for feed rows; a generated uuid string for manual changes. */
    externalId: text('external_id').notNull(),
    /** NULL for a manual change until the normalize step fills it. */
    title: text('title'),
    /** NULL for a manual change until the normalize step fills it. */
    changeType: changeType('change_type'),
    plansAffected: text('plans_affected')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Release-note text, or the manual free text. */
    description: text('description').notNull(),
    /** Feed: the CSV date (UTC midnight). Manual: submission time. */
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    /** Manual changes: who submitted it. */
    author: text('author'),
    /** Output of the normalize step (shape owned by core/changes). */
    normalized: jsonb('normalized').$type<Record<string, unknown>>(),
    /** The earlier change this one corrects (e.g. CHG-004 → CHG-001). */
    supersedesChangeId: uuid('supersedes_change_id').references(
      (): AnyPgColumn => productChanges.id,
    ),
    status: changeStatus('status').notNull().default('received'),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('product_changes_source_external_id_unique').on(t.source, t.externalId),
    index('product_changes_status_idx').on(t.status),
    index('product_changes_published_at_idx').on(t.publishedAt),
    index('product_changes_supersedes_change_id_idx').on(t.supersedesChangeId),
  ],
);

// --- Proposals (D9, D11, C4, C5) --------------------------------------------------------

/**
 * "Outdated" is not stored (C4): compare `base_version_id` with `articles.current_version_id` at read
 * time. A regenerated proposal is found by the same (change_id, article_id).
 * At most one PENDING proposal per (change, article): supersede or delete the old one before inserting
 * its replacement. `create` proposals (article_id NULL) are not constrained.
 */
export const proposals = pgTable(
  'proposals',
  {
    id: id(),
    changeId: uuid('change_id')
      .notNull()
      .references(() => productChanges.id),
    type: proposalType('type').notNull(),
    /** NULL for `create` until accepted. */
    articleId: text('article_id').references(() => articles.id),
    /** Version drafted against. NULL for `create`. */
    baseVersionId: uuid('base_version_id').references((): AnyPgColumn => articleVersions.id),
    /**
     * Full resulting content for create/update (for update: `edits` applied to the base at draft
     * time); NULL for archive. Authoritative: accept publishes this, never re-applies `edits`.
     */
    proposed: jsonb('proposed').$type<ProposedContent>(),
    /** Reviewable hunks (find, replace, reason) that produced `proposed`. */
    edits: jsonb('edits').$type<ProposalEdit[]>().notNull().default([]),
    rationale: text('rationale').notNull(),
    evidence: jsonb('evidence').$type<Evidence[]>().notNull().default([]),
    warnings: jsonb('warnings').$type<ProposalWarning[]>().notNull().default([]),
    status: proposalStatus('status').notNull().default('pending'),
    reviewer: text('reviewer'),
    reviewReason: text('review_reason'),
    /** True when accepted with reviewer-edited content. */
    reviewerEdited: boolean('reviewer_edited').notNull().default(false),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    resultingVersionId: uuid('resulting_version_id').references(
      (): AnyPgColumn => articleVersions.id,
    ),
    trace: jsonb('trace').$type<Trace>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('proposals_status_created_at_idx').on(t.status, t.createdAt),
    index('proposals_change_id_article_id_idx').on(t.changeId, t.articleId),
    uniqueIndex('proposals_pending_change_id_article_id_unique')
      .on(t.changeId, t.articleId)
      .where(sql`${t.status} = 'pending'`),
    index('proposals_article_id_idx').on(t.articleId),
  ],
);

// --- Learning loop (D10, C6) -------------------------------------------------------------

export const reviewLessons = pgTable(
  'review_lessons',
  {
    id: id(),
    /** One general imperative sentence. */
    rule: text('rule').notNull(),
    /** Change types the lesson applies to (C6). */
    scope: changeType('scope').array().notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    reinforcedCount: integer('reinforced_count').notNull().default(0),
    status: lessonStatus('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('review_lessons_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('review_lessons_status_idx').on(t.status),
    check('review_lessons_scope_not_empty', sql`cardinality(${t.scope}) >= 1`),
  ],
);

/** Lessons applied when drafting a proposal. Deleted with the proposal (pending proposals are replaced on retry). */
export const proposalLessons = pgTable(
  'proposal_lessons',
  {
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => proposals.id, { onDelete: 'cascade' }),
    lessonId: uuid('lesson_id')
      .notNull()
      .references(() => reviewLessons.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.proposalId, t.lessonId] }),
    index('proposal_lessons_lesson_id_idx').on(t.lessonId),
  ],
);

/** Feedback events a lesson was learned from. */
export const lessonSources = pgTable(
  'lesson_sources',
  {
    lessonId: uuid('lesson_id')
      .notNull()
      .references(() => reviewLessons.id, { onDelete: 'cascade' }),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => proposals.id),
    kind: lessonFeedbackKind('kind').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.lessonId, t.proposalId] }),
    index('lesson_sources_proposal_id_idx').on(t.proposalId),
  ],
);

// --- Questions and answers (D7, C9) -----------------------------------------------------------

/**
 * One row per question (a conversation turn). `conversation_id` groups follow-ups; the first turn
 * generates it. `citations` stores `StoredCitation[]`; "updated since" is computed at read time.
 * Gaps (C9): declined with decline_reason in (not_covered, verification_failed), plus partial answers
 * (missing_part set).
 */
export const questions = pgTable(
  'questions',
  {
    id: id(),
    conversationId: uuid('conversation_id').notNull(),
    question: text('question').notNull(),
    /** Rewritten standalone question when the conversation has history. */
    standaloneQuestion: text('standalone_question'),
    /** Answer text, or the decline message. */
    answer: text('answer').notNull(),
    outcome: answerOutcome('outcome').notNull(),
    /** Set if and only if outcome = 'declined'. */
    declineReason: declineReason('decline_reason'),
    /** Partial answers: the part not covered. */
    missingPart: text('missing_part'),
    citations: jsonb('citations').$type<StoredCitation[]>().notNull().default([]),
    trace: jsonb('trace').$type<Trace>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('questions_conversation_id_created_at_idx').on(t.conversationId, t.createdAt),
    index('questions_outcome_created_at_idx').on(t.outcome, t.createdAt),
    check(
      'questions_decline_reason_iff_declined',
      sql`(${t.outcome} = 'declined') = (${t.declineReason} IS NOT NULL)`,
    ),
  ],
);

// --- Feed intake (D8) ----------------------------------------------------------------------

/** Last seen feed cursor per source. An optimization only: UNIQUE(source, external_id) is the guarantee. */
export const feedCursors = pgTable('feed_cursors', {
  source: text('source').primaryKey(),
  cursor: text('cursor').notNull(),
  updatedAt: updatedAt(),
});

// --- Relations (for `db.query.*` relational queries) ----------------------------------------------

export const articlesRelations = relations(articles, ({ one, many }) => ({
  currentVersion: one(articleVersions, {
    fields: [articles.currentVersionId],
    references: [articleVersions.id],
    relationName: 'current_version',
  }),
  versions: many(articleVersions, { relationName: 'article_versions' }),
  chunks: many(articleChunks),
  proposals: many(proposals),
}));

export const articleVersionsRelations = relations(articleVersions, ({ one, many }) => ({
  article: one(articles, {
    fields: [articleVersions.articleId],
    references: [articles.id],
    relationName: 'article_versions',
  }),
  proposal: one(proposals, {
    fields: [articleVersions.proposalId],
    references: [proposals.id],
    relationName: 'version_proposal',
  }),
  chunks: many(articleChunks),
}));

export const articleChunksRelations = relations(articleChunks, ({ one }) => ({
  article: one(articles, { fields: [articleChunks.articleId], references: [articles.id] }),
  version: one(articleVersions, {
    fields: [articleChunks.versionId],
    references: [articleVersions.id],
  }),
}));

export const productChangesRelations = relations(productChanges, ({ one, many }) => ({
  supersedes: one(productChanges, {
    fields: [productChanges.supersedesChangeId],
    references: [productChanges.id],
  }),
  proposals: many(proposals),
}));

export const proposalsRelations = relations(proposals, ({ one, many }) => ({
  change: one(productChanges, { fields: [proposals.changeId], references: [productChanges.id] }),
  article: one(articles, { fields: [proposals.articleId], references: [articles.id] }),
  baseVersion: one(articleVersions, {
    fields: [proposals.baseVersionId],
    references: [articleVersions.id],
    relationName: 'proposal_base_version',
  }),
  resultingVersion: one(articleVersions, {
    fields: [proposals.resultingVersionId],
    references: [articleVersions.id],
    relationName: 'proposal_resulting_version',
  }),
  appliedLessons: many(proposalLessons),
  lessonSources: many(lessonSources),
}));

export const reviewLessonsRelations = relations(reviewLessons, ({ many }) => ({
  appliedIn: many(proposalLessons),
  sources: many(lessonSources),
}));

export const proposalLessonsRelations = relations(proposalLessons, ({ one }) => ({
  proposal: one(proposals, { fields: [proposalLessons.proposalId], references: [proposals.id] }),
  lesson: one(reviewLessons, {
    fields: [proposalLessons.lessonId],
    references: [reviewLessons.id],
  }),
}));

export const lessonSourcesRelations = relations(lessonSources, ({ one }) => ({
  lesson: one(reviewLessons, { fields: [lessonSources.lessonId], references: [reviewLessons.id] }),
  proposal: one(proposals, { fields: [lessonSources.proposalId], references: [proposals.id] }),
}));

// --- Row types ----------------------------------------------------------------------------

export type ArticleRow = typeof articles.$inferSelect;
export type NewArticleRow = typeof articles.$inferInsert;
export type ArticleVersionRow = typeof articleVersions.$inferSelect;
export type NewArticleVersionRow = typeof articleVersions.$inferInsert;
export type ArticleChunkRow = typeof articleChunks.$inferSelect;
export type NewArticleChunkRow = typeof articleChunks.$inferInsert;
export type ProductChangeRow = typeof productChanges.$inferSelect;
export type NewProductChangeRow = typeof productChanges.$inferInsert;
export type ProposalRow = typeof proposals.$inferSelect;
export type NewProposalRow = typeof proposals.$inferInsert;
export type ReviewLessonRow = typeof reviewLessons.$inferSelect;
export type NewReviewLessonRow = typeof reviewLessons.$inferInsert;
export type ProposalLessonRow = typeof proposalLessons.$inferSelect;
export type LessonSourceRow = typeof lessonSources.$inferSelect;
export type QuestionRow = typeof questions.$inferSelect;
export type NewQuestionRow = typeof questions.$inferInsert;
export type FeedCursorRow = typeof feedCursors.$inferSelect;
