/**
 * Session Customizations Service
 * Manages strictly session-isolated UI overrides (text, logos) and the
 * per-owner reusable custom logo library.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { getAdapter, getAdapterType } = require('../database/adapter');
const { isSupabaseConfigured, getSupabase } = require('../database/supabase');
const {
  resolveSchemaForWebsite,
  findSchemaField,
  buildDirectives
} = require('../config/session-customizations');

let _schemaReady = false;
let _schemaPromise = null;

/**
 * Lazily ensure session customization tables exist in SQLite or Supabase.
 */
async function ensureCustomizationSchema() {
  if (_schemaReady) return true;
  if (_schemaPromise) return _schemaPromise;

  _schemaPromise = (async () => {
    try {
      const db = getAdapter();
      const isPg = getAdapterType() === 'supabase';
      const idType = isPg ? 'BIGINT' : 'INTEGER';
      const tsCol = isPg ? 'TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP' : 'TEXT NOT NULL';

      const stmts = [
        `CREATE TABLE IF NOT EXISTS session_customizations (
          id          TEXT PRIMARY KEY,
          session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          website_id  ${idType} REFERENCES websites(id) ON DELETE CASCADE,
          custom_key  TEXT NOT NULL,
          custom_type TEXT NOT NULL DEFAULT 'text',
          value       TEXT NOT NULL DEFAULT '',
          created_at  ${tsCol},
          updated_at  ${tsCol},
          UNIQUE (session_id, custom_key)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_session_customizations_session ON session_customizations(session_id)`,
        `CREATE INDEX IF NOT EXISTS idx_session_customizations_website ON session_customizations(website_id)`,
        `CREATE TABLE IF NOT EXISTS session_logo_assets (
          id          TEXT PRIMARY KEY,
          owner_id    ${idType} REFERENCES users(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          url         TEXT NOT NULL,
          created_at  ${tsCol}
        )`,
        `CREATE INDEX IF NOT EXISTS idx_session_logo_assets_owner ON session_logo_assets(owner_id, created_at DESC)`
      ];

      for (const ddl of stmts) {
        await db.exec(ddl);
      }

      if (isPg) {
        for (const tbl of ['session_customizations', 'session_logo_assets']) {
          try { await db.exec(`ALTER TABLE ${tbl} DISABLE ROW LEVEL SECURITY`); } catch { /* ignore */ }
        }
      }

      _schemaReady = true;
      return true;
    } catch (err) {
      _schemaPromise = null;
      console.error('[session-customizations] schema setup warning:', err.message);
      return false;
    }
  })();

  return _schemaPromise;
}

/**
 * Validate and sanitize a logo URL (supports relative /uploads/ paths, http(s) URLs,
 * and safe raster data URLs). Rejects javascript: or unsafe schemes.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
function sanitizeLogoUrl(rawUrl) {
  const val = String(rawUrl || '').trim();
  if (!val) return '';
  if (val.startsWith('/uploads/')) return val;
  if (/^https?:\/\//i.test(val)) return val;
  if (/^data:image\/(png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/i.test(val)) {
    return val;
  }
  throw new Error('Invalid logo URL format');
}

/**
 * Fetch resolved customization directives for a single session.
 * Returns [] when no customizations are configured.
 *
 * @param {string} sessionId
 * @param {object|null} website - Optional website record with demo_slug
 * @returns {Promise<Array>}
 */
async function getDirectivesForSession(sessionId, website = null) {
  if (!sessionId) return [];
  const ok = await ensureCustomizationSchema();
  if (!ok) return [];

  const db = getAdapter();
  let site = website;
  if (!site) {
    site = await db.get(
      `SELECT w.id, w.demo_slug, w.owner_id, w.name
         FROM sessions s
         LEFT JOIN websites w ON s.website_id = w.id
        WHERE s.id = ?`,
      [sessionId]
    );
  }

  const rows = site && site.id != null
    ? await db.all(
        `SELECT custom_key, custom_type, value, updated_at
           FROM session_customizations
          WHERE session_id = ? AND website_id = ?
          ORDER BY custom_key ASC`,
        [sessionId, site.id]
      )
    : await db.all(
        `SELECT custom_key, custom_type, value, updated_at
           FROM session_customizations
          WHERE session_id = ?
          ORDER BY custom_key ASC`,
        [sessionId]
      );

  return buildDirectives(site, rows);
}

/**
 * Return the schema, stored per-key values, and resolved directives for a session.
 *
 * @param {string} sessionId
 * @param {object|null} website
 */
async function getSessionCustomizations(sessionId, website) {
  await ensureCustomizationSchema();
  const db = getAdapter();
  const schema = resolveSchemaForWebsite(website);

  const rows = await db.all(
    `SELECT id, custom_key, custom_type, value, updated_at
       FROM session_customizations
      WHERE session_id = ?`,
    [sessionId]
  );

  const values = {};
  for (const row of rows) {
    if (row.value && String(row.value).trim()) {
      values[row.custom_key] = row.value;
    }
  }

  return {
    schema,
    values,
    directives: buildDirectives(website, rows)
  };
}

/**
 * Upsert or clear customization keys for a specific session.
 * Empty/null values remove the corresponding session override so default behavior returns.
 *
 * @param {string} sessionId
 * @param {object} website
 * @param {Record<string, string|null>} updates
 */
async function updateSessionCustomizations(sessionId, website, updates) {
  const ready = await ensureCustomizationSchema();
  if (!ready) throw new Error('Session customizations storage unavailable');
  if (!updates || typeof updates !== 'object') {
    throw new Error('Customization payload must be an object');
  }

  const db = getAdapter();
  const schema = resolveSchemaForWebsite(website);
  const now = new Date().toISOString();

  for (const [key, rawValue] of Object.entries(updates)) {
    const field = findSchemaField(schema, key);
    if (!field) {
      throw new Error(`Unsupported customization key: ${key}`);
    }

    const strVal = rawValue == null ? '' : String(rawValue).trim();
    if (!strVal) {
      await db.run(
        `DELETE FROM session_customizations WHERE session_id = ? AND custom_key = ?`,
        [sessionId, key]
      );
      continue;
    }

    let cleanVal = strVal;
    if (field.type === 'logo') {
      cleanVal = sanitizeLogoUrl(strVal);
    } else if (field.maxLength && cleanVal.length > field.maxLength) {
      cleanVal = cleanVal.slice(0, field.maxLength);
    }

    const id = uuidv4();
    await db.run(
      `INSERT INTO session_customizations (id, session_id, website_id, custom_key, custom_type, value, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, custom_key)
       DO UPDATE SET custom_type = excluded.custom_type, value = excluded.value, updated_at = excluded.updated_at`,
      [id, sessionId, website?.id || null, key, field.type, cleanVal, now, now]
    );
  }

  return getSessionCustomizations(sessionId, website);
}

/**
 * Delete one customization key (or all keys if customKey is omitted) for a session.
 */
async function clearSessionCustomizations(sessionId, website, customKey = null) {
  await ensureCustomizationSchema();
  const db = getAdapter();
  if (customKey) {
    await db.run(
      `DELETE FROM session_customizations WHERE session_id = ? AND custom_key = ?`,
      [sessionId, customKey]
    );
  } else {
    await db.run(`DELETE FROM session_customizations WHERE session_id = ?`, [sessionId]);
  }
  return getSessionCustomizations(sessionId, website);
}

/**
 * Emit live customization directives to connected tracker sockets in the target session room.
 */
function broadcastSessionCustomizations(io, sessionId, directives) {
  if (!io || !sessionId) return;
  try {
    io.of('/tracker').to(`session:${sessionId}`).emit('tracker:customizations', {
      sessionId,
      directives: Array.isArray(directives) ? directives : []
    });
  } catch (err) {
    console.warn('[session-customizations] socket broadcast warning:', err.message);
  }
}

/**
 * List reusable custom logos for an owner (or all if ownerId is null / unrestricted god).
 */
async function listLogoAssets(ownerId) {
  await ensureCustomizationSchema();
  const db = getAdapter();

  let assets;
  if (ownerId != null) {
    assets = await db.all(
      `SELECT id, owner_id, name, url, created_at
         FROM session_logo_assets
        WHERE owner_id = ? OR owner_id IS NULL
        ORDER BY created_at DESC
        LIMIT 50`,
      [ownerId]
    );
  } else {
    assets = await db.all(
      `SELECT id, owner_id, name, url, created_at
         FROM session_logo_assets
        ORDER BY created_at DESC
        LIMIT 50`
    );
  }

  const seenUrls = new Set();
  const combined = [];
  for (const a of assets || []) {
    if (!a.url || seenUrls.has(a.url)) continue;
    seenUrls.add(a.url);
    combined.push({ id: a.id, name: a.name, url: a.url, source: 'library', created_at: a.created_at });
  }

  return combined;
}

/**
 * Store an uploaded custom logo in Supabase Storage (with local disk fallback)
 * and register it in `session_logo_assets`.
 */
async function saveLogoAsset({ ownerId, name, buffer, originalname, mimetype }) {
  await ensureCustomizationSchema();
  const ext = (path.extname(originalname || '').toLowerCase() || '.png');
  const allowed = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico'];
  if (!allowed.includes(ext)) {
    throw new Error('Invalid image format. Allowed: png, jpg, jpeg, gif, svg, webp, ico');
  }

  const filename = `${uuidv4()}${ext}`;
  let publicUrl = '';

  if (isSupabaseConfigured()) {
    try {
      const storagePath = `session-logos/${filename}`;
      const { data, error } = await getSupabase()
        .storage
        .from('logos')
        .upload(storagePath, buffer, { contentType: mimetype || 'image/png', upsert: false });
      if (!error && data && data.path) {
        const { data: pub } = getSupabase().storage.from('logos').getPublicUrl(data.path);
        if (pub && pub.publicUrl) publicUrl = pub.publicUrl;
      } else if (error) {
        console.warn('[session-customizations] Supabase storage upload fallback to local:', error.message);
      }
    } catch (err) {
      console.warn('[session-customizations] Supabase storage upload error:', err.message);
    }
  }

  if (!publicUrl) {
    const uploadsDir = path.join(__dirname, '..', 'public', 'uploads', 'session-logos');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    fs.writeFileSync(path.join(uploadsDir, filename), buffer);
    publicUrl = `/uploads/session-logos/${filename}`;
  }

  const db = getAdapter();
  const id = uuidv4();
  const now = new Date().toISOString();
  const cleanName = String(name || originalname || 'Custom Logo').trim().slice(0, 80) || 'Custom Logo';

  await db.run(
    `INSERT INTO session_logo_assets (id, owner_id, name, url, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, ownerId != null ? ownerId : null, cleanName, publicUrl, now]
  );

  return { id, owner_id: ownerId, name: cleanName, url: publicUrl, created_at: now };
}

/**
 * Remove a logo asset from the library (only if owned by caller or unrestricted god).
 */
async function deleteLogoAsset(assetId, ownerId) {
  await ensureCustomizationSchema();
  const db = getAdapter();
  const asset = await db.get('SELECT * FROM session_logo_assets WHERE id = ?', [assetId]);
  if (!asset) return { deleted: false, notFound: true };
  if (ownerId != null && asset.owner_id != null && Number(asset.owner_id) !== Number(ownerId)) {
    return { deleted: false, forbidden: true };
  }

  await db.run('DELETE FROM session_logo_assets WHERE id = ?', [assetId]);

  if (asset.url && asset.url.startsWith('/uploads/session-logos/')) {
    try {
      const localPath = path.join(__dirname, '..', 'public', asset.url.replace(/^\//, ''));
      if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
    } catch { /* ignore local unlink failures */ }
  } else if (isSupabaseConfigured() && asset.url && asset.url.includes('/storage/v1/object/public/logos/')) {
    try {
      const storagePath = asset.url.split('/storage/v1/object/public/logos/')[1].split('?')[0];
      if (storagePath) {
        await getSupabase().storage.from('logos').remove([decodeURIComponent(storagePath)]);
      }
    } catch { /* ignore storage cleanup failures */ }
  }

  return { deleted: true, asset };
}

module.exports = {
  ensureCustomizationSchema,
  sanitizeLogoUrl,
  getDirectivesForSession,
  getSessionCustomizations,
  updateSessionCustomizations,
  clearSessionCustomizations,
  broadcastSessionCustomizations,
  listLogoAssets,
  saveLogoAsset,
  deleteLogoAsset
};
