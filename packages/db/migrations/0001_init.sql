CREATE TYPE "public"."answer_outcome" AS ENUM('answered', 'partial', 'declined');--> statement-breakpoint
CREATE TYPE "public"."article_category" AS ENUM('Boards', 'Views', 'Automations', 'Integrations', 'Plans & Billing');--> statement-breakpoint
CREATE TYPE "public"."change_source" AS ENUM('feed', 'manual');--> statement-breakpoint
CREATE TYPE "public"."change_status" AS ENUM('received', 'waiting_for_ai', 'processing', 'proposed', 'no_impact', 'failed');--> statement-breakpoint
CREATE TYPE "public"."change_type" AS ENUM('update', 'new_feature', 'deprecation');--> statement-breakpoint
CREATE TYPE "public"."decline_reason" AS ENUM('not_covered', 'verification_failed', 'off_topic', 'injection');--> statement-breakpoint
CREATE TYPE "public"."lesson_feedback_kind" AS ENUM('rejected', 'edited');--> statement-breakpoint
CREATE TYPE "public"."lesson_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."proposal_status" AS ENUM('pending', 'accepted', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."proposal_type" AS ENUM('create', 'update', 'archive');--> statement-breakpoint
CREATE TYPE "public"."version_source" AS ENUM('seed', 'manual', 'proposal', 'rollback');--> statement-breakpoint
CREATE TYPE "public"."version_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TABLE "article_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"article_id" text NOT NULL,
	"version_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"title" text NOT NULL,
	"heading" text,
	"content" text NOT NULL,
	"embedding" vector(768),
	"tsv" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce("title", '')), 'A') || setweight(to_tsvector('english', coalesce("content", '')), 'B')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_chunks_version_id_ordinal_unique" UNIQUE("version_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "article_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"article_id" text NOT NULL,
	"version_no" integer NOT NULL,
	"title" text NOT NULL,
	"category" "article_category" NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"url" text,
	"body_md" text NOT NULL,
	"status" "version_status" DEFAULT 'active' NOT NULL,
	"source" "version_source" NOT NULL,
	"proposal_id" uuid,
	"rolled_back_from_version_id" uuid,
	"author" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_versions_article_id_version_no_unique" UNIQUE("article_id","version_no"),
	CONSTRAINT "article_versions_version_no_positive" CHECK ("article_versions"."version_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "articles" (
	"id" text PRIMARY KEY NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feed_cursors" (
	"source" text PRIMARY KEY NOT NULL,
	"cursor" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lesson_sources" (
	"lesson_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"kind" "lesson_feedback_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_sources_lesson_id_proposal_id_pk" PRIMARY KEY("lesson_id","proposal_id")
);
--> statement-breakpoint
CREATE TABLE "product_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "change_source" NOT NULL,
	"external_id" text NOT NULL,
	"title" text,
	"change_type" "change_type",
	"plans_affected" text[] DEFAULT '{}'::text[] NOT NULL,
	"description" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"author" text,
	"normalized" jsonb,
	"supersedes_change_id" uuid,
	"status" "change_status" DEFAULT 'received' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_changes_source_external_id_unique" UNIQUE("source","external_id")
);
--> statement-breakpoint
CREATE TABLE "proposal_lessons" (
	"proposal_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	CONSTRAINT "proposal_lessons_proposal_id_lesson_id_pk" PRIMARY KEY("proposal_id","lesson_id")
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"change_id" uuid NOT NULL,
	"type" "proposal_type" NOT NULL,
	"article_id" text,
	"base_version_id" uuid,
	"proposed" jsonb,
	"edits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rationale" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "proposal_status" DEFAULT 'pending' NOT NULL,
	"reviewer" text,
	"review_reason" text,
	"reviewer_edited" boolean DEFAULT false NOT NULL,
	"reviewed_at" timestamp with time zone,
	"resulting_version_id" uuid,
	"trace" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"question" text NOT NULL,
	"standalone_question" text,
	"answer" text NOT NULL,
	"outcome" "answer_outcome" NOT NULL,
	"decline_reason" "decline_reason",
	"missing_part" text,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trace" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questions_decline_reason_iff_declined" CHECK (("questions"."outcome" = 'declined') = ("questions"."decline_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "review_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule" text NOT NULL,
	"scope" "change_type"[] NOT NULL,
	"embedding" vector(768),
	"reinforced_count" integer DEFAULT 0 NOT NULL,
	"status" "lesson_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_lessons_scope_not_empty" CHECK (cardinality("review_lessons"."scope") >= 1)
);
--> statement-breakpoint
ALTER TABLE "article_chunks" ADD CONSTRAINT "article_chunks_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "article_chunks" ADD CONSTRAINT "article_chunks_version_id_article_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."article_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "article_versions" ADD CONSTRAINT "article_versions_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "article_versions" ADD CONSTRAINT "article_versions_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "article_versions" ADD CONSTRAINT "article_versions_rolled_back_from_version_id_article_versions_id_fk" FOREIGN KEY ("rolled_back_from_version_id") REFERENCES "public"."article_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_current_version_id_article_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."article_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_sources" ADD CONSTRAINT "lesson_sources_lesson_id_review_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."review_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_sources" ADD CONSTRAINT "lesson_sources_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_changes" ADD CONSTRAINT "product_changes_supersedes_change_id_product_changes_id_fk" FOREIGN KEY ("supersedes_change_id") REFERENCES "public"."product_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposal_lessons" ADD CONSTRAINT "proposal_lessons_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposal_lessons" ADD CONSTRAINT "proposal_lessons_lesson_id_review_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."review_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_change_id_product_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."product_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_base_version_id_article_versions_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "public"."article_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_resulting_version_id_article_versions_id_fk" FOREIGN KEY ("resulting_version_id") REFERENCES "public"."article_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "article_chunks_article_id_idx" ON "article_chunks" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "article_chunks_embedding_hnsw_idx" ON "article_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "article_chunks_tsv_gin_idx" ON "article_chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "article_chunks_pending_embedding_idx" ON "article_chunks" USING btree ("id") WHERE "article_chunks"."embedding" IS NULL;--> statement-breakpoint
CREATE INDEX "lesson_sources_proposal_id_idx" ON "lesson_sources" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "product_changes_status_idx" ON "product_changes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "product_changes_published_at_idx" ON "product_changes" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "product_changes_supersedes_change_id_idx" ON "product_changes" USING btree ("supersedes_change_id");--> statement-breakpoint
CREATE INDEX "proposal_lessons_lesson_id_idx" ON "proposal_lessons" USING btree ("lesson_id");--> statement-breakpoint
CREATE INDEX "proposals_status_created_at_idx" ON "proposals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "proposals_change_id_article_id_idx" ON "proposals" USING btree ("change_id","article_id");--> statement-breakpoint
CREATE INDEX "proposals_article_id_idx" ON "proposals" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "questions_conversation_id_created_at_idx" ON "questions" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "questions_outcome_created_at_idx" ON "questions" USING btree ("outcome","created_at");--> statement-breakpoint
CREATE INDEX "review_lessons_embedding_hnsw_idx" ON "review_lessons" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "review_lessons_status_idx" ON "review_lessons" USING btree ("status");