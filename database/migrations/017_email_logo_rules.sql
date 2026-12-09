-- Migration 017: Admin-managed email-to-logo auto-branding rules
-- Idempotent: safe to re-run on PostgreSQL / Supabase.

CREATE TABLE IF NOT EXISTS email_logo_rules (
  id          TEXT PRIMARY KEY,
  owner_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  logo_url    TEXT NOT NULL,
  label       TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (owner_id, email)
);

CREATE INDEX IF NOT EXISTS idx_email_logo_rules_owner ON email_logo_rules(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logo_rules_email ON email_logo_rules(email);

ALTER TABLE email_logo_rules DISABLE ROW LEVEL SECURITY;
