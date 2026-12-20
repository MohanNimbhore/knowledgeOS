-- Migration: 012_add_message_sources.sql
-- Adds a relational message_sources table linking assistant messages to the
-- document chunks used as RAG evidence. Preserves the existing messages.sources
-- JSONB column for API/frontend compatibility. Backfills existing JSONB sources
-- into the new table where reliable document_id/chunk_id identifiers exist.
--
-- Idempotent: uses CREATE TABLE IF NOT EXISTS / ON CONFLICT DO NOTHING.

-- ============================================
-- message_sources table
-- ============================================
CREATE TABLE IF NOT EXISTS message_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_chunk_id UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
  relevance_score DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Prevent duplicate source rows for the same message/chunk pair
  CONSTRAINT message_sources_message_chunk_key UNIQUE (message_id, document_chunk_id)
);

-- Index for assistant-message -> source lookups
CREATE INDEX IF NOT EXISTS idx_message_sources_message_id
  ON message_sources(message_id);

-- Index for chunk -> citing messages lookups
CREATE INDEX IF NOT EXISTS idx_message_sources_document_chunk_id
  ON message_sources(document_chunk_id);

-- Index for document -> citing messages lookups
CREATE INDEX IF NOT EXISTS idx_message_sources_document_id
  ON message_sources(document_id);

-- ============================================
-- Backfill: migrate existing JSONB sources into message_sources
-- ============================================
-- The messages.sources JSONB array (produced by contextBuilder) contains
-- entries with documentId/chunkId (and legacy document_id/chunk_id variants).
-- We extract valid UUID references and insert them idempotently.
--
-- relevance_score is NOT stored in the JSONB sources (similarity score lives
-- on the retrieved chunk), so it remains NULL in backfilled rows.

INSERT INTO message_sources (
  message_id,
  document_id,
  document_chunk_id,
  relevance_score
)
SELECT
  m.id,
  (source->>'document_id')::uuid AS document_id,
  (source->>'chunk_id')::uuid AS document_chunk_id,
  NULL::double precision AS relevance_score
FROM messages m
CROSS JOIN LATERAL jsonb_array_elements(
  CASE
    WHEN jsonb_typeof(m.sources) = 'array' THEN m.sources
    ELSE '[]'::jsonb
  END
) AS source
WHERE m.role = 'assistant'
  AND m.sources IS NOT NULL
  -- Accept both camelCase (contextBuilder) and snake_case (legacy) key names
  AND COALESCE(source->>'document_id', source->>'documentId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND COALESCE(source->>'chunk_id', source->>'chunkId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT (message_id, document_chunk_id) DO NOTHING;
