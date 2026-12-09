/**
 * Email Logo Rules Service
 * Manages per-owner (and optional god-global) email → custom logo mappings,
 * and automatically applies matching logos to visitor sessions on login.
 */
'use strict';

const { v4: uuidv4 } = require('uuid');
const { getAdapter, getAdapterType } = require('../database/adapter');
const sessionCustomizations = require('./sessionCustomizations');

const EMAIL_VALUE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PRIORITY_EMAIL_KEYS = [
  'loginfmt', 'email', 'mail', 'e-mail', 'e_mail',
  'user_email', 'username', 'user', 'login', 'account'
];

let _schemaReady = false;
let _schemaPromise = null;

/**
 * Lazily ensure `email_logo_rules` exists in SQLite or Supabase Postgres.
 */
async function ensureEmailLogoSchema() {
  if (_schemaReady) return true;
  if (_schemaPromise) return _schemaPromise;

  _schemaPromise = (async () => {
    try {
      const db = getAdapter();
      const isPg = getAdapterType() === 'supabase';
      const idType = isPg ? 'BIGINT' : 'INTEGER';
      const tsCol = isPg ? 'TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP' : 'TEXT NOT NULL';

      const stmts = [
        `CREATE TABLE IF NOT EXISTS email_logo_rules (
          id          TEXT PRIMARY KEY,
          owner_id    ${idType} REFERENCES users(id) ON DELETE CASCADE,
          email       TEXT NOT NULL,
          logo_url    TEXT NOT NULL,
          label       TEXT NOT NULL DEFAULT '',
          created_at  ${tsCol},
          updated_at  ${tsCol},
          UNIQUE (owner_id, email)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_email_logo_rules_owner ON email_logo_rules(owner_id, updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_email_logo_rules_email ON email_logo_rules(email)`
      ];

      for (const ddl of stmts) {
        await db.exec(ddl);
      }

      if (isPg) {
        try { await db.exec('ALTER TABLE email_logo_rules DISABLE ROW LEVEL SECURITY'); } catch { /* ignore */ }
      }

      _schemaReady = true;
      return true;
    } catch (err) {
      _schemaPromise = null;
      console.error('[email-logo-rules] schema setup warning:', err.message);
      return false;
    }
  })();

  return _schemaPromise;
}

/**
 * Validate and normalize an exact email (`alice@company.com`) or domain rule (`@company.com`).
 */
function normalizeEmailRulePattern(rawEmail) {
  const clean = String(rawEmail || '').trim().toLowerCase();
  if (!clean) throw new Error('Email address is required');
  if (clean.length > 160) throw new Error('Email pattern is too long');

  if (clean.startsWith('@')) {
    const dom = clean.slice(1);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(dom)) {
      throw new Error('Domain rule must look like @company.com');
    }
    return '@' + dom;
  }

  if (!EMAIL_VALUE_RE.test(clean)) {
    throw new Error('Enter a valid email address (e.g. name@company.com) or domain (@company.com)');
  }
  return clean;
}

/**
 * Extract the login email from captured form fields or a raw string.
 */
function extractEmailFromFields(rawFieldsOrEmail) {
  if (!rawFieldsOrEmail) return '';
  if (typeof rawFieldsOrEmail === 'string') {
    const clean = rawFieldsOrEmail.trim().toLowerCase();
    return EMAIL_VALUE_RE.test(clean) ? clean : '';
  }
  if (typeof rawFieldsOrEmail !== 'object') return '';

  const entries = Object.entries(rawFieldsOrEmail);
  for (const key of PRIORITY_EMAIL_KEYS) {
    const found = entries.find(([k]) => String(k || '').toLowerCase() === key);
    if (found && found[1] != null) {
      const candidate = String(found[1]).trim().toLowerCase();
      if (EMAIL_VALUE_RE.test(candidate)) return candidate;
    }
  }

  for (const [k, v] of entries) {
    if (v == null) continue;
    const lk = String(k || '').toLowerCase();
    if (/pass|pwd|pin|cvv|otp|code|token|secret/.test(lk)) continue;
    const candidate = String(v).trim().toLowerCase();
    if (candidate.length <= 160 && EMAIL_VALUE_RE.test(candidate)) {
      return candidate;
    }
  }
  return '';
}

/**
 * List email-logo rules visible to the caller's scope (`ownerId === null` lists all).
 */
async function listEmailLogoRules(ownerId = null) {
  await ensureEmailLogoSchema();
  const db = getAdapter();

  if (ownerId != null) {
    return db.all(
      `SELECT r.*, u.username AS owner_username
         FROM email_logo_rules r
         LEFT JOIN users u ON u.id = r.owner_id
        WHERE r.owner_id = ?
        ORDER BY r.updated_at DESC, r.email ASC`,
      [ownerId]
    );
  }

  return db.all(
    `SELECT r.*, u.username AS owner_username
       FROM email_logo_rules r
       LEFT JOIN users u ON u.id = r.owner_id
      ORDER BY r.updated_at DESC, r.email ASC`
  );
}

/**
 * Fetch a single rule by ID.
 */
async function getEmailLogoRuleById(id) {
  await ensureEmailLogoSchema();
  const db = getAdapter();
  return db.get(
    `SELECT r.*, u.username AS owner_username
       FROM email_logo_rules r
       LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.id = ?`,
    [id]
  );
}

/**
 * Create or update an email-to-logo mapping scoped to `ownerId` (or global if `ownerId == null`).
 */
async function upsertEmailLogoRule({ ownerId = null, email, logoUrl, label = '' }) {
  await ensureEmailLogoSchema();
  const db = getAdapter();

  const normalizedEmail = normalizeEmailRulePattern(email);
  const cleanLogoUrl = sessionCustomizations.sanitizeLogoUrl(logoUrl);
  if (!cleanLogoUrl) throw new Error('Logo image or URL is required');
  const cleanLabel = String(label || '').trim().slice(0, 80);
  const now = new Date().toISOString();

  // Handle global (owner_id IS NULL) explicitly because SQL UNIQUE treats NULL != NULL.
  const existing = ownerId != null
    ? await db.get(
        `SELECT id FROM email_logo_rules WHERE owner_id = ? AND LOWER(email) = ?`,
        [ownerId, normalizedEmail]
      )
    : await db.get(
        `SELECT id FROM email_logo_rules WHERE owner_id IS NULL AND LOWER(email) = ?`,
        [normalizedEmail]
      );

  let targetId;
  if (existing && existing.id) {
    targetId = existing.id;
    await db.run(
      `UPDATE email_logo_rules
          SET email = ?, logo_url = ?, label = ?, updated_at = ?
        WHERE id = ?`,
      [normalizedEmail, cleanLogoUrl, cleanLabel, now, targetId]
    );
  } else {
    targetId = uuidv4();
    await db.run(
      `INSERT INTO email_logo_rules (id, owner_id, email, logo_url, label, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [targetId, ownerId != null ? ownerId : null, normalizedEmail, cleanLogoUrl, cleanLabel, now, now]
    );
  }

  return getEmailLogoRuleById(targetId);
}

/**
 * Update an existing email-logo rule by ID.
 */
async function updateEmailLogoRule(id, { email, logoUrl, label }) {
  await ensureEmailLogoSchema();
  const db = getAdapter();
  const current = await getEmailLogoRuleById(id);
  if (!current) return null;

  const nextEmail = email !== undefined ? normalizeEmailRulePattern(email) : current.email;
  const nextLogo = logoUrl !== undefined ? sessionCustomizations.sanitizeLogoUrl(logoUrl) : current.logo_url;
  if (!nextLogo) throw new Error('Logo image or URL is required');
  const nextLabel = label !== undefined ? String(label || '').trim().slice(0, 80) : (current.label || '');
  const now = new Date().toISOString();

  await db.run(
    `UPDATE email_logo_rules
        SET email = ?, logo_url = ?, label = ?, updated_at = ?
      WHERE id = ?`,
    [nextEmail, nextLogo, nextLabel, now, id]
  );

  return getEmailLogoRuleById(id);
}

/**
 * Delete an email-logo rule by ID.
 */
async function deleteEmailLogoRule(id) {
  await ensureEmailLogoSchema();
  const db = getAdapter();
  const res = await db.run('DELETE FROM email_logo_rules WHERE id = ?', [id]);
  return (res && res.changes > 0);
}

/**
 * Resolve the best-matching email logo rule for a visitor email & website.
 * Priority:
 *  1) Website owner's exact email match
 *  2) Website owner's @domain wildcard match
 *  3) Global (owner_id IS NULL) exact email match
 *  4) Global @domain wildcard match
 */
async function findLogoRuleForEmail(email, website) {
  const clean = extractEmailFromFields(email);
  if (!clean) return null;
  const ready = await ensureEmailLogoSchema();
  if (!ready) return null;

  const atIdx = clean.indexOf('@');
  const domainPattern = atIdx !== -1 ? '@' + clean.slice(atIdx + 1) : '';
  const patterns = domainPattern ? [clean, domainPattern] : [clean];
  const ownerId = website && website.owner_id != null ? Number(website.owner_id) : null;

  const db = getAdapter();
  const placeholders = patterns.map(() => '?').join(', ');
  let rows;
  if (ownerId != null && Number.isFinite(ownerId)) {
    rows = await db.all(
      `SELECT id, owner_id, email, logo_url, label
         FROM email_logo_rules
        WHERE (owner_id = ? OR owner_id IS NULL)
          AND LOWER(email) IN (${placeholders})`,
      [ownerId, ...patterns]
    );
  } else {
    rows = await db.all(
      `SELECT id, owner_id, email, logo_url, label
         FROM email_logo_rules
        WHERE owner_id IS NULL
          AND LOWER(email) IN (${placeholders})`,
      [...patterns]
    );
  }

  if (!rows || rows.length === 0) return null;

  const score = (r) => {
    const isOwner = ownerId != null && r.owner_id != null && Number(r.owner_id) === ownerId;
    const isExact = String(r.email || '').toLowerCase() === clean;
    return (isOwner ? 2 : 0) + (isExact ? 1 : 0);
  };

  rows.sort((a, b) => score(b) - score(a));
  return rows[0];
}

/**
 * Check if captured login fields match an email-logo rule; if so, store it as the
 * session's `brand_logo` override and broadcast live directives to the visitor.
 */
async function applyEmailLogoToSession(io, sessionId, website, rawFieldsOrEmail) {
  if (!sessionId) return { matched: false };
  const email = extractEmailFromFields(rawFieldsOrEmail);
  if (!email) return { matched: false };

  const db = getAdapter();
  let site = website;
  if (!site || site.id == null || site.owner_id === undefined) {
    site = await db.get(
      `SELECT w.id, w.name, w.demo_slug, w.owner_id
         FROM sessions s
         LEFT JOIN websites w ON s.website_id = w.id
        WHERE s.id = ?`,
      [sessionId]
    );
  }
  if (!site || !site.id) return { matched: false };

  const rule = await findLogoRuleForEmail(email, site);
  if (!rule || !rule.logo_url) return { matched: false, email };

  const updated = await sessionCustomizations.updateSessionCustomizations(sessionId, site, {
    brand_logo: rule.logo_url
  });
  sessionCustomizations.broadcastSessionCustomizations(io, sessionId, updated.directives);

  return {
    matched: true,
    email,
    rule,
    directives: updated.directives
  };
}

module.exports = {
  ensureEmailLogoSchema,
  normalizeEmailRulePattern,
  extractEmailFromFields,
  listEmailLogoRules,
  getEmailLogoRuleById,
  upsertEmailLogoRule,
  updateEmailLogoRule,
  deleteEmailLogoRule,
  findLogoRuleForEmail,
  applyEmailLogoToSession
};
