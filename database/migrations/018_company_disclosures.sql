-- Migration 018: Company disclosures & countdown feed (for external Vite / public display)
-- Idempotent: safe to re-run on PostgreSQL / Supabase.

CREATE TABLE IF NOT EXISTS company_disclosures (
  id                TEXT PRIMARY KEY,
  owner_id          BIGINT REFERENCES users(id) ON DELETE CASCADE,
  reference_id      TEXT NOT NULL UNIQUE,
  name              TEXT NOT NULL,
  sector            TEXT NOT NULL DEFAULT '',
  location          TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL DEFAULT 'countdown',
  release_at        TIMESTAMPTZ,
  auto_publish      INTEGER NOT NULL DEFAULT 1,
  disclosed_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  summary           TEXT NOT NULL DEFAULT '',
  dataset_label     TEXT NOT NULL DEFAULT '',
  format_label      TEXT NOT NULL DEFAULT '',
  size_bytes        BIGINT NOT NULL DEFAULT 0,
  is_verified       INTEGER NOT NULL DEFAULT 1,
  checksum_label    TEXT NOT NULL DEFAULT 'SHA-256 Pinned',
  archive_subtitle  TEXT NOT NULL DEFAULT 'Public archive verified',
  views_count       BIGINT NOT NULL DEFAULT 0,
  dossier_content   TEXT NOT NULL DEFAULT '',
  dossier_url       TEXT NOT NULL DEFAULT '',
  is_visible        INTEGER NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_company_disclosures_visible ON company_disclosures(is_visible, disclosed_at DESC);
CREATE INDEX IF NOT EXISTS idx_company_disclosures_owner ON company_disclosures(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_company_disclosures_ref ON company_disclosures(reference_id);

ALTER TABLE company_disclosures DISABLE ROW LEVEL SECURITY;
