/**
 * Company Disclosures Service
 * Manages company disclosure cards, live countdown release timestamps, archive metadata,
 * dossier details, and read-only feed aggregation for external Vite / web frontends.
 */
'use strict';

const { v4: uuidv4 } = require('uuid');
const { getAdapter, getAdapterType } = require('../database/adapter');

const VALID_STATUSES = new Set(['countdown', 'published']);
const SIZE_UNITS = {
  B: 1,
  BYTES: 1,
  KB: 1024,
  MB: 1024 * 1024,
  GB: 1024 * 1024 * 1024,
  TB: 1024 * 1024 * 1024 * 1024
};

let _schemaReady = false;
let _schemaPromise = null;

/**
 * Lazily ensure `company_disclosures` exists in SQLite or Supabase Postgres.
 */
async function ensureCompanyDisclosuresSchema() {
  if (_schemaReady) return true;
  if (_schemaPromise) return _schemaPromise;

  _schemaPromise = (async () => {
    try {
      const db = getAdapter();
      const isPg = getAdapterType() === 'supabase';
      const idType = isPg ? 'BIGINT' : 'INTEGER';
      const bigIntType = isPg ? 'BIGINT' : 'INTEGER';
      const tsReq = isPg ? 'TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP' : 'TEXT NOT NULL';
      const tsOpt = isPg ? 'TIMESTAMPTZ' : 'TEXT';

      const stmts = [
        `CREATE TABLE IF NOT EXISTS company_disclosures (
          id                TEXT PRIMARY KEY,
          owner_id          ${idType} REFERENCES users(id) ON DELETE CASCADE,
          reference_id      TEXT NOT NULL UNIQUE,
          name              TEXT NOT NULL,
          sector            TEXT NOT NULL DEFAULT '',
          location          TEXT NOT NULL DEFAULT '',
          status            TEXT NOT NULL DEFAULT 'countdown',
          release_at        ${tsOpt},
          auto_publish      INTEGER NOT NULL DEFAULT 1,
          disclosed_at      ${tsReq},
          summary           TEXT NOT NULL DEFAULT '',
          dataset_label     TEXT NOT NULL DEFAULT '',
          format_label      TEXT NOT NULL DEFAULT '',
          size_bytes        ${bigIntType} NOT NULL DEFAULT 0,
          is_verified       INTEGER NOT NULL DEFAULT 1,
          checksum_label    TEXT NOT NULL DEFAULT 'SHA-256 Pinned',
          archive_subtitle  TEXT NOT NULL DEFAULT 'Public archive verified',
          views_count       ${bigIntType} NOT NULL DEFAULT 0,
          dossier_content   TEXT NOT NULL DEFAULT '',
          dossier_url       TEXT NOT NULL DEFAULT '',
          is_visible        INTEGER NOT NULL DEFAULT 1,
          created_at        ${tsReq},
          updated_at        ${tsReq}
        )`,
        `CREATE INDEX IF NOT EXISTS idx_company_disclosures_visible ON company_disclosures(is_visible, disclosed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_company_disclosures_owner ON company_disclosures(owner_id, updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_company_disclosures_ref ON company_disclosures(reference_id)`
      ];

      for (const ddl of stmts) {
        await db.exec(ddl);
      }

      if (isPg) {
        try { await db.exec('ALTER TABLE company_disclosures DISABLE ROW LEVEL SECURITY'); } catch { /* ignore */ }
      }

      _schemaReady = true;
      return true;
    } catch (err) {
      _schemaPromise = null;
      console.error('[company-disclosures] schema setup warning:', err.message);
      return false;
    }
  })();

  return _schemaPromise;
}

/**
 * Format byte count into concise human size (e.g. `53.7 MB`, `4.65 GB`).
 */
function formatBytes(rawBytes) {
  const bytes = Math.max(0, Number(rawBytes) || 0);
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const rounded = idx === 0 ? String(Math.round(val)) : val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  return `${rounded} ${units[idx]}`;
}

/**
 * Parse numeric bytes or size + unit / human string (`53.7 MB`, `4.6 GB`) into integer bytes.
 */
function parseSizeBytes(rawVal, unit = null) {
  if (rawVal == null || rawVal === '') return 0;
  if (typeof rawVal === 'number') {
    if (!Number.isFinite(rawVal) || rawVal < 0) return 0;
    const mult = unit && SIZE_UNITS[String(unit).toUpperCase()] ? SIZE_UNITS[String(unit).toUpperCase()] : 1;
    return Math.round(rawVal * mult);
  }
  const str = String(rawVal).trim();
  if (!str) return 0;
  const m = str.match(/^([\d.,]+)\s*(bytes?|b|kb|mb|gb|tb)?$/i);
  if (!m) {
    const n = Number(str);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
  }
  const num = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num) || num < 0) return 0;
  const u = (m[2] || unit || 'B').toUpperCase();
  const mult = SIZE_UNITS[u] || 1;
  return Math.round(num * mult);
}

function _toBoolInt(v, fallback = 0) {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v ? 1 : 0;
  const s = String(v).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return 1;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return 0;
  return fallback;
}

function _parseIsoDate(val, fallback = null) {
  if (val === undefined || val === null || val === '') return fallback;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid timestamp: ${val}`);
  }
  return d.toISOString();
}

function _computeReleaseFromDuration(rawDays = 0, rawHours = 0, rawMinutes = 0, baseMs = Date.now()) {
  const days = Math.max(0, Number(rawDays) || 0);
  const hours = Math.max(0, Number(rawHours) || 0);
  const mins = Math.max(0, Number(rawMinutes) || 0);
  const deltaMs = ((days * 24 + hours) * 60 + mins) * 60 * 1000;
  if (deltaMs <= 0) return null;
  return new Date(baseMs + deltaMs).toISOString();
}

function _cleanRefId(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

async function _generateUniqueRefId(db) {
  const year = new Date().getUTCFullYear();
  for (let i = 0; i < 6; i++) {
    const suffix = String(Math.floor(100 + Math.random() * 900));
    const candidate = `COMP-${year}-${suffix}`;
    const existing = await db.get('SELECT id FROM company_disclosures WHERE LOWER(reference_id) = ?', [candidate.toLowerCase()]);
    if (!existing) return candidate;
  }
  return `COMP-${year}-${uuidv4().slice(0, 6).toUpperCase()}`;
}

function _cleanUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (s.startsWith('/') && !s.startsWith('//')) return s.slice(0, 1000);
  if (/^https?:\/\//i.test(s)) return s.slice(0, 1000);
  throw new Error('Dossier link must start with https://, http://, or /');
}

/**
 * Serialize a database row into a consistent JSON shape with effective countdown state.
 */
function serializeCompany(row, { nowMs = Date.now(), includeDossier = false } = {}) {
  if (!row) return null;
  const rawStatus = VALID_STATUSES.has(String(row.status || '').toLowerCase())
    ? String(row.status).toLowerCase()
    : 'countdown';
  const autoPublish = Number(row.auto_publish ?? 1) === 1;
  const releaseIso = row.release_at ? new Date(row.release_at).toISOString() : null;
  const releaseMs = releaseIso ? new Date(releaseIso).getTime() : null;

  let effectiveStatus = rawStatus;
  if (rawStatus === 'countdown' && autoPublish && releaseMs != null && releaseMs <= nowMs) {
    effectiveStatus = 'published';
  }

  const remainingMs = effectiveStatus === 'countdown' && releaseMs != null
    ? Math.max(0, releaseMs - nowMs)
    : 0;

  const sizeBytes = Math.max(0, Number(row.size_bytes) || 0);
  const out = {
    id: row.id,
    owner_id: row.owner_id != null ? Number(row.owner_id) : null,
    owner_username: row.owner_username || undefined,
    reference_id: row.reference_id,
    name: row.name,
    sector: row.sector || '',
    location: row.location || '',
    status: effectiveStatus,
    raw_status: rawStatus,
    auto_publish: autoPublish,
    release_at: releaseIso,
    remaining_ms: remainingMs,
    disclosed_at: row.disclosed_at ? new Date(row.disclosed_at).toISOString() : row.created_at,
    summary: row.summary || '',
    dataset_label: row.dataset_label || '',
    format_label: row.format_label || '',
    size_bytes: sizeBytes,
    size_formatted: formatBytes(sizeBytes),
    is_verified: Number(row.is_verified ?? 1) === 1,
    checksum_label: row.checksum_label || 'SHA-256 Pinned',
    archive_subtitle: row.archive_subtitle || 'Public archive verified',
    views_count: Math.max(0, Number(row.views_count) || 0),
    dossier_url: row.dossier_url || '',
    has_dossier: !!(String(row.dossier_content || '').trim() || String(row.dossier_url || '').trim()),
    is_visible: Number(row.is_visible ?? 1) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at
  };

  if (includeDossier) {
    out.dossier_content = row.dossier_content || '';
  }
  return out;
}

/**
 * List companies for the ALP admin panel (scoped by `ownerId` or all when `null`).
 */
async function listAdminCompanies(ownerId = null) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();

  let rows;
  if (ownerId != null) {
    rows = await db.all(
      `SELECT c.*, u.username AS owner_username
         FROM company_disclosures c
         LEFT JOIN users u ON u.id = c.owner_id
        WHERE c.owner_id = ?
        ORDER BY c.updated_at DESC, c.created_at DESC`,
      [ownerId]
    );
  } else {
    rows = await db.all(
      `SELECT c.*, u.username AS owner_username
         FROM company_disclosures c
         LEFT JOIN users u ON u.id = c.owner_id
        ORDER BY c.updated_at DESC, c.created_at DESC`
    );
  }

  const nowMs = Date.now();
  return (rows || []).map(r => serializeCompany(r, { nowMs, includeDossier: true }));
}

async function getRawCompanyByIdOrRef(idOrRef) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();
  const clean = String(idOrRef || '').trim();
  if (!clean) return null;
  return db.get(
    `SELECT c.*, u.username AS owner_username
       FROM company_disclosures c
       LEFT JOIN users u ON u.id = c.owner_id
      WHERE c.id = ? OR LOWER(c.reference_id) = ?
      LIMIT 1`,
    [clean, clean.toLowerCase()]
  );
}

/**
 * Create a new company disclosure record.
 */
async function createCompany({ ownerId = null, payload = {} }) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();

  const name = String(payload.name || '').trim().slice(0, 160);
  if (!name) throw new Error('Company name is required');

  let refId = _cleanRefId(payload.reference_id);
  if (!refId) {
    refId = await _generateUniqueRefId(db);
  } else {
    const dup = await db.get('SELECT id FROM company_disclosures WHERE LOWER(reference_id) = ?', [refId.toLowerCase()]);
    if (dup) throw new Error(`Reference ID "${refId}" already exists`);
  }

  const statusRaw = String(payload.status || 'countdown').trim().toLowerCase();
  const status = VALID_STATUSES.has(statusRaw) ? statusRaw : 'countdown';

  let releaseAt = _parseIsoDate(payload.release_at, null);
  if (!releaseAt && (payload.countdown_days || payload.countdown_hours || payload.countdown_minutes)) {
    releaseAt = _computeReleaseFromDuration(
      payload.countdown_days,
      payload.countdown_hours,
      payload.countdown_minutes
    );
  }
  if (status === 'countdown' && !releaseAt) {
    throw new Error('Set a countdown duration or release date/time for Countdown status');
  }

  const now = new Date().toISOString();
  const disclosedAt = _parseIsoDate(payload.disclosed_at, now);
  const sizeBytes = payload.size_bytes != null
    ? parseSizeBytes(payload.size_bytes, payload.size_unit)
    : parseSizeBytes(payload.size_value, payload.size_unit);

  const id = uuidv4();
  await db.run(
    `INSERT INTO company_disclosures (
       id, owner_id, reference_id, name, sector, location, status,
       release_at, auto_publish, disclosed_at, summary, dataset_label, format_label,
       size_bytes, is_verified, checksum_label, archive_subtitle, views_count,
       dossier_content, dossier_url, is_visible, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      ownerId != null ? Number(ownerId) : null,
      refId,
      name,
      String(payload.sector || '').trim().slice(0, 100),
      String(payload.location || '').trim().slice(0, 140),
      status,
      releaseAt,
      _toBoolInt(payload.auto_publish, 1),
      disclosedAt,
      String(payload.summary || '').trim().slice(0, 2000),
      String(payload.dataset_label || '').trim().slice(0, 120),
      String(payload.format_label || '').trim().slice(0, 120),
      sizeBytes,
      _toBoolInt(payload.is_verified, 1),
      String(payload.checksum_label != null ? payload.checksum_label : 'SHA-256 Pinned').trim().slice(0, 80),
      String(payload.archive_subtitle != null ? payload.archive_subtitle : 'Public archive verified').trim().slice(0, 120),
      Math.max(0, parseInt(payload.views_count || 0, 10) || 0),
      String(payload.dossier_content || '').slice(0, 20000),
      _cleanUrl(payload.dossier_url),
      _toBoolInt(payload.is_visible, 1),
      now,
      now
    ]
  );

  const created = await getRawCompanyByIdOrRef(id);
  return serializeCompany(created, { includeDossier: true });
}

/**
 * Update an existing company disclosure record by ID.
 */
async function updateCompany(id, payload = {}) {
  const existing = await getRawCompanyByIdOrRef(id);
  if (!existing) return null;

  const db = getAdapter();
  const now = new Date().toISOString();

  const name = payload.name !== undefined ? String(payload.name || '').trim().slice(0, 160) : existing.name;
  if (!name) throw new Error('Company name is required');

  let refId = existing.reference_id;
  if (payload.reference_id !== undefined) {
    const nextRef = _cleanRefId(payload.reference_id);
    if (!nextRef) throw new Error('Reference ID cannot be empty');
    if (nextRef.toLowerCase() !== String(existing.reference_id).toLowerCase()) {
      const dup = await db.get('SELECT id FROM company_disclosures WHERE LOWER(reference_id) = ? AND id != ?', [nextRef.toLowerCase(), existing.id]);
      if (dup) throw new Error(`Reference ID "${nextRef}" already exists`);
    }
    refId = nextRef;
  }

  const nextStatusRaw = payload.status !== undefined ? String(payload.status || '').trim().toLowerCase() : existing.status;
  const nextStatus = VALID_STATUSES.has(nextStatusRaw) ? nextStatusRaw : existing.status;

  let nextReleaseAt = existing.release_at ? _parseIsoDate(existing.release_at, null) : null;
  if (payload.release_at !== undefined) {
    nextReleaseAt = _parseIsoDate(payload.release_at, null);
  }
  if (!nextReleaseAt && (payload.countdown_days || payload.countdown_hours || payload.countdown_minutes)) {
    nextReleaseAt = _computeReleaseFromDuration(
      payload.countdown_days,
      payload.countdown_hours,
      payload.countdown_minutes
    );
  }
  if (nextStatus === 'countdown' && !nextReleaseAt) {
    throw new Error('Set a countdown duration or release date/time for Countdown status');
  }

  let nextSizeBytes = Number(existing.size_bytes) || 0;
  if (payload.size_bytes !== undefined) {
    nextSizeBytes = parseSizeBytes(payload.size_bytes, payload.size_unit);
  } else if (payload.size_value !== undefined) {
    nextSizeBytes = parseSizeBytes(payload.size_value, payload.size_unit);
  }

  const nextDisclosedAt = payload.disclosed_at !== undefined
    ? _parseIsoDate(payload.disclosed_at, existing.disclosed_at)
    : existing.disclosed_at;

  await db.run(
    `UPDATE company_disclosures
        SET reference_id = ?,
            name = ?,
            sector = ?,
            location = ?,
            status = ?,
            release_at = ?,
            auto_publish = ?,
            disclosed_at = ?,
            summary = ?,
            dataset_label = ?,
            format_label = ?,
            size_bytes = ?,
            is_verified = ?,
            checksum_label = ?,
            archive_subtitle = ?,
            views_count = ?,
            dossier_content = ?,
            dossier_url = ?,
            is_visible = ?,
            updated_at = ?
      WHERE id = ?`,
    [
      refId,
      name,
      payload.sector !== undefined ? String(payload.sector || '').trim().slice(0, 100) : existing.sector,
      payload.location !== undefined ? String(payload.location || '').trim().slice(0, 140) : existing.location,
      nextStatus,
      nextReleaseAt,
      payload.auto_publish !== undefined ? _toBoolInt(payload.auto_publish, 1) : Number(existing.auto_publish ?? 1),
      nextDisclosedAt,
      payload.summary !== undefined ? String(payload.summary || '').trim().slice(0, 2000) : existing.summary,
      payload.dataset_label !== undefined ? String(payload.dataset_label || '').trim().slice(0, 120) : existing.dataset_label,
      payload.format_label !== undefined ? String(payload.format_label || '').trim().slice(0, 120) : existing.format_label,
      nextSizeBytes,
      payload.is_verified !== undefined ? _toBoolInt(payload.is_verified, 1) : Number(existing.is_verified ?? 1),
      payload.checksum_label !== undefined ? String(payload.checksum_label || '').trim().slice(0, 80) : existing.checksum_label,
      payload.archive_subtitle !== undefined ? String(payload.archive_subtitle || '').trim().slice(0, 120) : existing.archive_subtitle,
      payload.views_count !== undefined ? Math.max(0, parseInt(payload.views_count || 0, 10) || 0) : Math.max(0, Number(existing.views_count) || 0),
      payload.dossier_content !== undefined ? String(payload.dossier_content || '').slice(0, 20000) : existing.dossier_content,
      payload.dossier_url !== undefined ? _cleanUrl(payload.dossier_url) : existing.dossier_url,
      payload.is_visible !== undefined ? _toBoolInt(payload.is_visible, 1) : Number(existing.is_visible ?? 1),
      now,
      existing.id
    ]
  );

  const updated = await getRawCompanyByIdOrRef(existing.id);
  return serializeCompany(updated, { includeDossier: true });
}

/**
 * Delete a company disclosure record.
 */
async function deleteCompany(id) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();
  const res = await db.run('DELETE FROM company_disclosures WHERE id = ?', [id]);
  return !!(res && res.changes > 0);
}

/**
 * Return aggregate KPI stats, tab counts, and filtered/sorted visible items
 * for the external Vite public frontend.
 */
async function getPublicFeed({ status = 'all', q = '', sort = 'newest' } = {}) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();

  const rows = await db.all(
    `SELECT * FROM company_disclosures WHERE is_visible = 1 ORDER BY disclosed_at DESC, created_at DESC`
  );

  const nowMs = Date.now();
  const allItems = (rows || []).map(r => serializeCompany(r, { nowMs, includeDossier: false }));

  let activeCountdowns = 0;
  let publishedArchives = 0;
  let totalSizeBytes = 0;
  let totalViews = 0;

  for (const item of allItems) {
    if (item.status === 'countdown') activeCountdowns++;
    else publishedArchives++;
    totalSizeBytes += item.size_bytes;
    totalViews += item.views_count;
  }

  let filtered = allItems;
  const stFilter = String(status || 'all').trim().toLowerCase();
  if (stFilter === 'countdown' || stFilter === 'published') {
    filtered = filtered.filter(i => i.status === stFilter);
  }

  const query = String(q || '').trim().toLowerCase();
  if (query) {
    filtered = filtered.filter(i =>
      i.name.toLowerCase().includes(query) ||
      i.sector.toLowerCase().includes(query) ||
      i.reference_id.toLowerCase().includes(query) ||
      i.location.toLowerCase().includes(query) ||
      i.summary.toLowerCase().includes(query) ||
      i.dataset_label.toLowerCase().includes(query) ||
      i.format_label.toLowerCase().includes(query)
    );
  }

  const sortKey = String(sort || 'newest').trim().toLowerCase();
  filtered = [...filtered].sort((a, b) => {
    if (sortKey === 'oldest') {
      return new Date(a.disclosed_at).getTime() - new Date(b.disclosed_at).getTime();
    }
    if (sortKey === 'views') {
      return b.views_count - a.views_count;
    }
    if (sortKey === 'size') {
      return b.size_bytes - a.size_bytes;
    }
    if (sortKey === 'ending_soon') {
      if (a.status !== b.status) return a.status === 'countdown' ? -1 : 1;
      const ar = a.release_at ? new Date(a.release_at).getTime() : Number.MAX_SAFE_INTEGER;
      const br = b.release_at ? new Date(b.release_at).getTime() : Number.MAX_SAFE_INTEGER;
      return ar - br;
    }
    return new Date(b.disclosed_at).getTime() - new Date(a.disclosed_at).getTime();
  });

  return {
    stats: {
      trackedCompanies: allItems.length,
      activeCountdowns,
      publishedArchives,
      totalSizeBytes,
      totalSizeFormatted: formatBytes(totalSizeBytes),
      totalViews
    },
    counts: {
      all: allItems.length,
      countdown: activeCountdowns,
      published: publishedArchives
    },
    items: filtered,
    serverTime: new Date(nowMs).toISOString()
  };
}

/**
 * Fetch a single visible company dossier by reference_id or ID, incrementing views_count.
 */
async function getPublicCompanyDossier(idOrRef, { incrementView = true } = {}) {
  await ensureCompanyDisclosuresSchema();
  const db = getAdapter();
  const clean = String(idOrRef || '').trim();
  if (!clean) return null;

  const row = await db.get(
    `SELECT * FROM company_disclosures
      WHERE is_visible = 1
        AND (id = ? OR LOWER(reference_id) = ?)
      LIMIT 1`,
    [clean, clean.toLowerCase()]
  );
  if (!row) return null;

  const prevViews = Math.max(0, Number(row.views_count) || 0);
  let currentRow = { ...row, views_count: prevViews };
  if (incrementView) {
    await db.run(
      `UPDATE company_disclosures SET views_count = COALESCE(views_count, 0) + 1 WHERE id = ?`,
      [row.id]
    );
    currentRow.views_count = prevViews + 1;
  }

  const nowMs = Date.now();
  return {
    item: serializeCompany(currentRow, { nowMs, includeDossier: true }),
    serverTime: new Date(nowMs).toISOString()
  };
}

module.exports = {
  ensureCompanyDisclosuresSchema,
  formatBytes,
  parseSizeBytes,
  serializeCompany,
  listAdminCompanies,
  getRawCompanyByIdOrRef,
  createCompany,
  updateCompany,
  deleteCompany,
  getPublicFeed,
  getPublicCompanyDossier
};
