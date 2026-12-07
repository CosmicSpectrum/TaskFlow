# Data model

Proposed schema for Knowledge Brain (decision D6 in [decisions.md](decisions.md)). Renders on GitHub.

```mermaid
erDiagram
  ARTICLES ||--|{ ARTICLE_VERSIONS : "has history"
  ARTICLES ||--|| ARTICLE_VERSIONS : "current_version_id"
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
    text id PK "kb-024, kb-031 for new"
    uuid current_version_id FK
    timestamptz created_at
  }
  ARTICLE_VERSIONS {
    uuid id PK
    text article_id FK
    int version_no "unique per article"
    text title
    text category
    text_array tags
    text url
    text body_md
    enum status "active | archived"
    enum source "seed | manual | proposal | rollback"
    uuid proposal_id FK "nullable"
    text author
    text note
    timestamptz created_at "append-only"
  }
  ARTICLE_CHUNKS {
    uuid id PK
    text article_id FK
    uuid version_id FK
    int ordinal
    text heading
    text content
    vector embedding "768 dims"
    tsvector tsv "keyword search"
  }
  PRODUCT_CHANGES {
    uuid id PK
    enum source "feed | manual"
    text external_id "CHG-001 or uuid"
    text title
    text change_type
    text_array plans_affected
    text description
    timestamptz published_at
    jsonb normalized "output of normalize step"
    uuid supersedes_change_id FK "nullable, set when this change corrects another"
    enum status "received | processing | proposed | no_impact | failed"
    text error
  }
  PROPOSALS {
    uuid id PK
    uuid change_id FK
    enum type "create | update | archive"
    text article_id FK "nullable"
    uuid base_version_id FK "nullable"
    jsonb proposed "title, category, tags, body_md"
    jsonb edits "find, replace, reason"
    text rationale
    jsonb evidence
    enum status "pending | accepted | rejected | superseded"
    text reviewer
    text review_reason
    uuid resulting_version_id FK "nullable"
    jsonb trace "per-step graph outputs"
  }
  REVIEW_LESSONS {
    uuid id PK
    text rule "one general imperative sentence"
    jsonb scope "proposal types, categories, change types"
    vector embedding
    int reinforced_count
    enum status "active | disabled"
    timestamptz updated_at
  }
  PROPOSAL_LESSONS {
    uuid proposal_id FK
    uuid lesson_id FK
  }
  LESSON_SOURCES {
    uuid lesson_id FK
    uuid proposal_id FK
    enum kind "rejected | edited"
  }
  QUESTIONS {
    uuid id PK
    uuid conversation_id "groups follow-up turns"
    text question
    text standalone_question "rewritten when history exists"
    text answer
    jsonb citations "article_id, version_id, quote"
    enum outcome "answered | partial | declined"
    text gap_reason
    jsonb trace
  }
  FEED_CURSORS {
    text source PK
    text cursor "optimization only"
  }
```

## Rules

- Every write (manual edit, accepted proposal, archive, rollback) inserts a new `ARTICLE_VERSIONS` row and moves `ARTICLES.current_version_id`. Version rows are never updated or deleted.
- Archive = a version with `status = archived`. Its chunks are removed, so it can't be cited. Rolling back restores it.
- `ARTICLE_CHUNKS` holds only the current version of active articles: retrieval always sees the latest approved knowledge base.
- Conflict check on accept / save: `UPDATE articles SET current_version_id = :new WHERE id = :id AND current_version_id = :base`. 0 rows → `409 outdated`.
- `UNIQUE(source, external_id)` on `PRODUCT_CHANGES` guarantees each change is processed once.
- Seeded articles get version 1 with `created_at` = the article's original `updated_at`, so "prefer the newer source" uses real dates.
- Chunking: one chunk per article; split by size only when an article exceeds the cap. Citations highlight the quoted text on the article page (no heading anchors).
- Corrections: when a change corrects an earlier one (e.g. CHG-004 → CHG-001), `supersedes_change_id` is set and the earlier change's **pending** proposals become `superseded` (also applied if they are saved later, so job ordering can't break it). The correcting change is drafted against the combined facts of both notes, so still-valid parts of the original (e.g. the Pro increase) are not lost.
- pg-boss keeps its own tables in a separate `pgboss` schema.
