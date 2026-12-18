-- Migration: 007_document_chunks.sql
-- Creates the document_chunks table with pgvector support.
-- Idempotent: uses IF NOT EXISTS / IF NOT EXISTS patterns.

-- Enable pgvector extension if not already enabled
CREATE EXTENSION IF NOT EXISTS vector;

-- Document chunks table with vector embeddings
CREATE TABLE IF NOT EXISTS document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  chunk_text TEXT NOT NULL,
  embedding vector(1536) NOT NULL,
  page_number INTEGER NOT NULL DEFAULT 1,
  token_count INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Prevent duplicate chunk indexes for the same document
  CONSTRAINT document_chunks_document_id_chunk_index_key
    UNIQUE (document_id, chunk_index)
);

-- Index for organization-scoped queries (performance)
CREATE INDEX IF NOT EXISTS idx_document_chunks_organization_id
  ON document_chunks(organization_id);

-- Index for document-scoped queries
CREATE INDEX IF NOT EXISTS idx_document_chunks_document_id
  ON document_chunks(document_id);

-- Index for chunk index lookups within a document
CREATE INDEX IF NOT EXISTS idx_document_chunks_doc_index
  ON document_chunks(document_id, chunk_index);

-- HNSW vector index using cosine distance for semantic search
CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding
  ON document_chunks
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- Index for organization + document combined queries
CREATE INDEX IF NOT EXISTS idx_document_chunks_org_doc
  ON document_chunks(organization_id, document_id);
