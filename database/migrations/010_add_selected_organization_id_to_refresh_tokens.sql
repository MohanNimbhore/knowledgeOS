-- Migration: 010_add_selected_organization_id_to_refresh_tokens.sql
-- Adds selected_organization_id to refresh_tokens to persist the user's
-- chosen organization context across access-token refresh cycles.

ALTER TABLE refresh_tokens
  ADD COLUMN IF NOT EXISTS selected_organization_id UUID
    REFERENCES organizations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_selected_org_id
  ON refresh_tokens(selected_organization_id);
