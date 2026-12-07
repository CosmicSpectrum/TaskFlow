-- Custom migration: pgvector must exist before any vector(768) column is created.
CREATE EXTENSION IF NOT EXISTS vector;
