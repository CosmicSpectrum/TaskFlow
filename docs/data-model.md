# Data model

Schema for Knowledge Brain (decision D6 in [decisions.md](decisions.md)), as implemented in
`packages/db/src/schema.ts` and the committed migrations in `packages/db/migrations/`. Renders on GitHub.

```mermaid
erDiagram
  ARTICLES ||--|{ ARTICLE_VERSIONS : "has history"
  ARTICLES |o--o| ARTICLE_VERSIONS : "current_version_id"
  ARTICLE_VERSIONS |o--o{ ARTICLE_VERSIONS : "rolled_back_from_version_id"
  ARTICLE_VERSIONS ||--o{ ARTICLE_CHUNKS : "indexed as (current only)"
  PRODUCT_CHANGES ||--o{ PROPOSALS : "triggers"
  PRODUCT_CHANGES |o--o{ PRODUCT_CHANGES : "supersedes (corrections)"
  ARTICLES |o--o{ PROPOSALS : "targets (null for create)"
  ARTICLE_VERSIONS |o--o{ PROPOSALS : "base_version_id (drafted against)"
  PROPOSALS |o--o| ARTICLE_VERSIONS : "resulting_version_id"
  PROPOSALS ||--o{ PROPOSAL_LESSONS : "applied"
  REVIEW_LESSONS ||--o{ PROPOSAL_LESSONS : "applied in"
  REVIEW_LESSONS ||--o{ LESSON_SOURCES : "learned from"
  PROPOSALS ||--o{ LESSON_SOURCES : "feedback event"

  ARTICLES {
    text id PK "kb-024; new: kb- + article_id_seq"
    uuid current_version_id FK "nullable only while inserting"
    timestamptz created_at
  }
  ARTICLE_VERSIONS {
    uuid id PK
    text article_id FK
    int version_no "unique per article, >= 1"
    text title
    enum category "Boards | Views | Automations | Integrations | Plans & Billing"
    text_array tags
    text url "help-center URL, null for new articles"
    text body_md
    enum status "active | archived"
    enum source "seed | manual | proposal | rollback"
    uuid proposal_id FK "source = proposal"
    uuid rolled_back_from_version_id FK "source = rollback"
    text author
    text note
    timestamptz created_at "append-only"
  }
  ARTICLE_CHUNKS {
    uuid id PK
    text article_id FK
    uuid version_id FK
    int ordinal "unique per version"
    text title "denormalized for tsv"
    text heading "nullable"
    text content
    vector embedding "768 dims, NULL until embedded"
    tsvector tsv "generated: title (A) + content (B), english"
  }
  PRODUCT_CHANGES {
    uuid id PK
    enum source "feed | manual"
    text external_id "CHG-001 or uuid"
    text title "null until normalized (manual)"
    enum change_type "update | new_feature | deprecation, null until normalized"
    text_array plans_affected
    text description "release note or manual text"
    timestamptz published_at "manual: submission time"
    text author "manual only"
    jsonb normalized "output of normalize step"
    uuid supersedes_change_id FK "set when this change corrects another"
    enum status "received | waiting_for_ai | processing | proposed | no_impact | failed"
    text error
    timestamptz updated_at
  }
  PROPOSALS {
    uuid id PK
    uuid change_id FK
    enum type "create | update | archive"
    text article_id FK "null for create until accepted"
    uuid base_version_id FK "null for create"
    jsonb proposed "title, category, tags, bodyMd; null for archive; what accept publishes"
    jsonb edits "find, replace, reason; reviewable hunks"
    text rationale
    jsonb evidence "source change|article, articleId, quote"
    jsonb warnings "lesson_conflict, lessonId, message"
    enum status "pending | accepted | rejected | superseded"
    text reviewer
    text review_reason "optional"
    bool reviewer_edited "edit-and-accept"
    timestamptz reviewed_at
    uuid resulting_version_id FK
    jsonb trace "per-step graph outputs"
    timestamptz updated_at
  }
  REVIEW_LESSONS {
    uuid id PK
    text rule "one general imperative sentence"
    enum_array scope "change types, at least one"
    vector embedding "768 dims"
    int reinforced_count
    enum status "active | disabled"
    timestamptz updated_at
  }
  PROPOSAL_LESSONS {
    uuid proposal_id PK "cascade"
    uuid lesson_id PK "cascade"
  }
  LESSON_SOURCES {
    uuid lesson_id PK "cascade"
    uuid proposal_id PK
    enum kind "rejected | edited"
  }
  QUESTIONS {
    uuid id PK
    uuid conversation_id "groups follow-up turns"
    text question
    text standalone_question "rewritten when history exists"
    text answer "or the decline message"
    enum outcome "answered | partial | declined"
    enum decline_reason "not_covered | verification_failed | off_topic | injection"
    text missing_part "partial answers"
    jsonb citations "n, articleId, versionId, versionNo, versionCreatedAt, title, url, quote"
    jsonb trace
  }
  FEED_CURSORS {
    text source PK
    text cursor "optimization only"
  }
```

Every table also has `created_at timestamptz DEFAULT now()`. All enums are Postgres enums built from the
arrays in `@kb/shared` (`enums.ts`), the single source of truth; adding a value needs a migration.

## Rules

- Every write (manual edit, accepted proposal, archive, rollback) inserts a new `ARTICLE_VERSIONS` row and moves `ARTICLES.current_version_id`. Version rows are never updated or deleted.
- Insert order for a new article (circular FK): article with `current_version_id` NULL → version 1 → set the pointer, in one transaction.
- New article ids come from the `article_id_seq` sequence (`nextArticleId` in `@kb/db`): `kb-` + the number zero-padded to 3 digits (`kb-031`, …, `kb-999`, `kb-1000`). Concurrent accepts never share an id; a rolled-back accept leaves a gap. The seed moves the sequence to the highest seeded number (idempotent).
- Archive = a version with `status = archived`. Its chunks are removed, so it can't be cited. Rolling back restores it.
- Rollback = a new version copied from an older one (`source = rollback`, `rolled_back_from_version_id` set).
- `ARTICLE_CHUNKS` holds only the current version of active articles: retrieval always sees the latest approved knowledge base.
- Writes never call the embedding API (C1, C14): every write inserts chunks with `embedding = NULL`, keyword-searchable through `tsv` immediately, and enqueues `backfill-embeddings` in the same transaction; the worker embeds them asynchronously (partial index on `embedding IS NULL`). With no key, chunks stay keyword-only until one is added.
- Embedding columns are `vector(768)`. Env `EMBEDDING_DIMENSIONS` must equal 768 (config validation fails otherwise); changing it needs a new migration and re-embedding.
- Indexes: HNSW (`vector_cosine_ops`) on chunk and lesson embeddings, GIN on `tsv`, plus status / FK indexes for the queue and review screens.
- **Write recipe** (manual edit, archive, rollback, accepted update/archive proposal; `lockArticleForWrite`, `publishVersion` and `toOutdatedOnVersionConflict` in `core/kb`), all in one transaction:
  1. `SELECT … FROM articles WHERE id = :id FOR NO KEY UPDATE` (concurrent writers of the same article queue here; inserts that only reference the article by foreign key, such as proposals, are not blocked), then compare `current_version_id` with the write's base version (mismatch → `409 OUTDATED`).
  2. Insert the version with `version_no` = current + 1, move `current_version_id` to it, prepare the chunks (pure CPU; no embedding call, C14) and replace them with null embeddings, enqueue `backfill-embeddings`.
  3. Safety net: a `UNIQUE(article_id, version_no)` violation (`23505`) is also reported as `409 OUTDATED`, never a 500.
- "Outdated" is never stored (C4): a pending proposal is outdated when `base_version_id ≠ articles.current_version_id`. An outdated proposal can't be accepted (`409 OUTDATED`); the reviewer rejects it and edits the article manually if needed (C19). `superseded` is set only by corrections (below).
- `PROPOSALS.proposed` is authoritative: for an update it is the full content produced by applying `edits` to the base version at draft time. `edits` are the reviewable hunks with their reasons. Accept publishes `proposed` (or the reviewer's edited content) and never re-applies `edits`.
- At most one **pending** proposal per (change, article): partial unique index on `PROPOSALS (change_id, article_id) WHERE status = 'pending'`. `create` proposals have a NULL `article_id` and are not constrained.
- `UNIQUE(source, external_id)` on `PRODUCT_CHANGES` guarantees each change is processed once.
- Changes received without an LLM key get `status = waiting_for_ai` and are enqueued when the worker starts with a key (C2).
- Seeded articles get version 1 (`source = seed`, `author = seed`) with `created_at` = the article's original `updated_at` (UTC midnight), so "prefer the newer source" uses real dates. The seed is idempotent and creates no chunks.
- Corrections: when a change corrects an earlier one (e.g. CHG-004 → CHG-001), `supersedes_change_id` is set and the earlier change's **pending** proposals become `superseded` (also applied if they are saved later, so job ordering can't break it). The correcting change is drafted against the combined facts of both notes, so still-valid parts of the original (e.g. the Pro increase) are not lost.
- Retrying a change replaces its pending proposals; their `PROPOSAL_LESSONS` rows are deleted with them (cascade).
- Lessons are retrieved by similarity, filtered by `scope` (change types, C6). A failed compliance check is saved as a `warnings` entry on the proposal (C5).
- Questions: `decline_reason` is set if and only if `outcome = declined` (check constraint). Knowledge gaps (C9) are declines with reason `not_covered` or `verification_failed`, plus partial answers (`missing_part`). Citation "updated since this answer" is computed at read time from `version_id` vs the article's current version.
- pg-boss keeps its own tables in a separate `pgboss` schema; drizzle's migration journal lives in the `drizzle` schema.
