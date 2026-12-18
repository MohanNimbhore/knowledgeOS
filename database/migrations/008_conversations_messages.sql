-- Migration: 008_conversations_messages.sql
-- Creates the conversations and messages tables for M4.4 conversation history.
-- Follows the conventions of migrations 001-007: idempotent DDL, organized indexes,
-- no triggers (updated_at is maintained explicitly by the application), and each
-- file is applied in a single transaction by run-migrations.js.

-- ============================================
-- conversations
-- ============================================
-- Chat sessions scoped to a user and organization. Soft-deleted via deleted_at.
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255),
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

-- Index for organization-scoped, user-owned conversation listing (recency first).
-- id DESC provides a stable tiebreaker for keyset pagination on (updated_at, id).
CREATE INDEX IF NOT EXISTS idx_conversations_org_user_updated
  ON conversations(organization_id, user_id, updated_at DESC, id DESC);

-- Partial index to support soft-delete filtering / cleanup queries.
CREATE INDEX IF NOT EXISTS idx_conversations_deleted_at
  ON conversations(deleted_at)
  WHERE deleted_at IS NULL;

-- ============================================
-- messages
-- ============================================
-- Individual chat messages. Only 'user' and 'assistant' roles are permitted.
-- `sources` stores trusted source metadata (JSONB) supplied by the server-side
-- context builder for assistant messages; it is NULL for user messages.
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role VARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  sources JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for message retrieval and stable chronological ordering within a conversation.
-- id ASC breaks ties on identical created_at values for deterministic pagination.
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON messages(conversation_id, created_at ASC, id ASC);

-- Index for role-based queries/filters.
CREATE INDEX IF NOT EXISTS idx_messages_role
  ON messages(role);