-- Phase 8 (v0.8): embeddings retrieval — pgvector alongside FTS.
-- NOTE: this DDL is also applied automatically at runtime by
-- src/lib/embeddings.ts (ensureEmbeddingSchema), so prod needs no manual
-- migration step. Kept here so the schema history stays in one place.
CREATE EXTENSION IF NOT EXISTS vector;
ALTER TABLE "memories" ADD COLUMN IF NOT EXISTS "embedding" vector(1536);
ALTER TABLE "project_entries" ADD COLUMN IF NOT EXISTS "embedding" vector(1536);
CREATE INDEX IF NOT EXISTS "memories_embedding_idx" ON "memories" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX IF NOT EXISTS "entries_embedding_idx" ON "project_entries" USING hnsw ("embedding" vector_cosine_ops);
