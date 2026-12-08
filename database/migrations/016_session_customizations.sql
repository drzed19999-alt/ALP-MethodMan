-- Migration 016: Session-scoped page customizations and reusable logo library
-- Idempotent: safe to re-run on PostgreSQL / Supabase.

CREATE TABLE IF NOT EXISTS session_customizations (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  website_id  BIGINT REFERENCES websites(id) ON DELETE CASCADE,
  custom_key  TEXT NOT NULL,
  custom_type TEXT NOT NULL DEFAULT 'text',
  value       TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (session_id, custom_key)
);

CREATE INDEX IF NOT EXISTS idx_session_customizations_session ON session_customizations(session_id);
CREATE INDEX IF NOT EXISTS idx_session_customizations_website ON session_customizations(website_id);

CREATE TABLE IF NOT EXISTS session_logo_assets (
  id          TEXT PRIMARY KEY,
  owner_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_session_logo_assets_owner ON session_logo_assets(owner_id, created_at DESC);

ALTER TABLE session_customizations DISABLE ROW LEVEL SECURITY;
ALTER TABLE session_logo_assets DISABLE ROW LEVEL SECURITY;
