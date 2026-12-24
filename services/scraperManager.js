/**
 * Scraper Manager & Live RDP Worker Coordinator
 *
 * Manages:
 *  - `scraper_runs` persistence across Supabase (PostgREST parameterized JSON) & SQLite
 *  - RDP connection settings & secret worker token in `settings`
 *  - Short-lived one-time PowerShell `sshd` bootstrap tokens for stock Windows RDPs
 *  - `/scraper-worker` Socket.IO namespace & real-time streaming to `/admin` + `deploySession`
 */
'use strict';

const crypto = require('crypto');
const { getAdapter, getAdapterType } = require('../database/adapter');
const { isSupabaseConfigured, getSupabase } = require('../database/supabase');
const { getSession, sessionEmit } = require('./deploySession');
const { createNotification } = require('./notification');

const DEFAULT_BASE_DIR = 'C:\\Outlawz\\Scrapers';
const DEFAULT_RR_REPO = 'https://github.com/drzed19999-alt/rocketreach.co-scraper.git';

let _io = null;
let _workerSocket = null;
let _schemaReady = false;
let _schemaPromise = null;

// Live RDP worker telemetry state
const _workerState = {
  online: false,
  socketId: null,
  connectedAt: null,
  lastSeenAt: null,
  ip: null,
  hostname: '',
  platform: '',
  pythonVersion: '',
  scraperDir: '',
  scraperReady: false,
  busy: false,
  busyAction: null,
  activeRunId: null,
  challengeActive: false,
  challengeMessage: '',
  rocketreach: {
    signed_in: null,
    proxy_mode: 'unknown',
    proxy_display: 'Unknown',
    last_keyword: '',
    last_count: 0,
    last_time: '',
    cached_outputs: 0,
  },
};

// One-time tokens for `GET /api/scrapers/rdp-ssh-init/:token`
const _bootstrapTokens = new Map(); // token -> { expiresAt, sshPort }

function _parseJson(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function maskSecret(val) {
  if (!val) return '';
  const s = String(val);
  if (s.length <= 6) return '••••••••';
  return s.slice(0, 2) + '••••••••' + s.slice(-2);
}

// ─── Schema & Settings Helpers ──────────────────────────────────────────────

async function ensureScrapersSchema() {
  if (_schemaReady) return true;
  if (_schemaPromise) return _schemaPromise;

  _schemaPromise = (async () => {
    try {
      const db = getAdapter();
      const isPg = getAdapterType() === 'supabase';

      if (isPg) {
        await db.exec(`
          CREATE TABLE IF NOT EXISTS scraper_runs (
            id             TEXT PRIMARY KEY,
            scraper_id     TEXT NOT NULL DEFAULT 'rocketreach',
            owner_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
            mode           TEXT NOT NULL DEFAULT 'people',
            query          TEXT NOT NULL DEFAULT '',
            params_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
            status         TEXT NOT NULL DEFAULT 'queued',
            company_json   JSONB,
            contacts_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
            stats_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
            error_message  TEXT,
            session_id     TEXT,
            started_at     TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            finished_at    TIMESTAMPTZ,
            created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_scraper_created ON scraper_runs(scraper_id, created_at DESC)`);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_owner_created ON scraper_runs(owner_id, created_at DESC)`);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_status ON scraper_runs(status)`);
        if (process.env.SUPABASE_SERVICE_KEY) {
          try { await db.exec(`ALTER TABLE scraper_runs ENABLE ROW LEVEL SECURITY`); } catch {}
          try { await db.exec(`GRANT ALL ON TABLE scraper_runs TO postgres, service_role`); } catch {}
        } else {
          try { await db.exec(`ALTER TABLE scraper_runs DISABLE ROW LEVEL SECURITY`); } catch {}
        }
        try { await db.exec(`NOTIFY pgrst, 'reload schema'`); } catch {}
      } else {
        await db.exec(`
          CREATE TABLE IF NOT EXISTS scraper_runs (
            id             TEXT PRIMARY KEY,
            scraper_id     TEXT NOT NULL DEFAULT 'rocketreach',
            owner_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
            mode           TEXT NOT NULL DEFAULT 'people',
            query          TEXT NOT NULL DEFAULT '',
            params_json    TEXT NOT NULL DEFAULT '{}',
            status         TEXT NOT NULL DEFAULT 'queued',
            company_json   TEXT DEFAULT NULL,
            contacts_json  TEXT NOT NULL DEFAULT '[]',
            stats_json     TEXT NOT NULL DEFAULT '{}',
            error_message  TEXT DEFAULT NULL,
            session_id     TEXT DEFAULT NULL,
            started_at     TEXT DEFAULT CURRENT_TIMESTAMP,
            finished_at    TEXT DEFAULT NULL,
            created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_scraper_created ON scraper_runs(scraper_id, created_at DESC)`);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_owner_created ON scraper_runs(owner_id, created_at DESC)`);
        await db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_status ON scraper_runs(status)`);
      }

      _schemaReady = true;
      return true;
    } catch (err) {
      _schemaPromise = null;
      console.error('[scrapers] schema initialization error:', err.message);
      return false;
    }
  })();

  return _schemaPromise;
}

async function upsertSetting(key, value) {
  const db = getAdapter();
  const existing = await db.get('SELECT key FROM settings WHERE key = ?', [key]);
  if (existing) {
    await db.run('UPDATE settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?', [String(value ?? ''), key]);
  } else {
    await db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)', [key, String(value ?? '')]);
  }
}

async function loadRdpSettings() {
  const db = getAdapter();
  const rows = await db.all(
    `SELECT key, value FROM settings
     WHERE key LIKE 'scraper_%' OR key = 'panel_domain'`
  );
  const map = {};
  for (const r of (rows || [])) map[r.key] = r.value;

  let workerToken = String(map.scraper_worker_token || '').trim();
  if (!workerToken) {
    workerToken = 'alpw_' + crypto.randomBytes(24).toString('hex');
    await upsertSetting('scraper_worker_token', workerToken);
  }

  return {
    host: String(map.scraper_rdp_host || '').trim(),
    port: parseInt(map.scraper_rdp_port, 10) || 22,
    username: String(map.scraper_rdp_user || 'Administrator').trim() || 'Administrator',
    password: String(map.scraper_rdp_pass || ''),
    sshKey: String(map.scraper_rdp_key || ''),
    baseDir: String(map.scraper_rdp_base_dir || DEFAULT_BASE_DIR).trim() || DEFAULT_BASE_DIR,
    repoUrl: String(map.scraper_rr_repo_url || DEFAULT_RR_REPO).trim() || DEFAULT_RR_REPO,
    panelUrl: String(map.scraper_panel_url || (map.panel_domain ? `https://${map.panel_domain}` : '')).trim(),
    workerToken,
  };
}

async function saveRdpSettings(updates = {}) {
  const allowed = {
    host: 'scraper_rdp_host',
    port: 'scraper_rdp_port',
    username: 'scraper_rdp_user',
    baseDir: 'scraper_rdp_base_dir',
    repoUrl: 'scraper_rr_repo_url',
    panelUrl: 'scraper_panel_url',
  };
  const saved = [];
  for (const [field, settingKey] of Object.entries(allowed)) {
    if (updates[field] !== undefined) {
      let v = String(updates[field] ?? '').trim();
      if (field === 'port') v = String(parseInt(v, 10) || 22);
      if (field === 'panelUrl') v = v.replace(/\/+$/, '');
      await upsertSetting(settingKey, v);
      saved.push(field);
    }
  }
  if (typeof updates.password === 'string' && updates.password.trim()) {
    await upsertSetting('scraper_rdp_pass', updates.password.trim());
    saved.push('password');
  }
  if (typeof updates.sshKey === 'string' && updates.sshKey.trim()) {
    await upsertSetting('scraper_rdp_key', updates.sshKey.trim());
    saved.push('sshKey');
  }
  if (updates.clearPassword === true) {
    await upsertSetting('scraper_rdp_pass', '');
    saved.push('clearPassword');
  }
  return saved;
}

async function regenerateWorkerToken() {
  const nextToken = 'alpw_' + crypto.randomBytes(24).toString('hex');
  await upsertSetting('scraper_worker_token', nextToken);
  if (_workerSocket) {
    try { _workerSocket.disconnect(true); } catch {}
  }
  return nextToken;
}

async function verifyWorkerToken(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  const cfg = await loadRdpSettings();
  const a = Buffer.from(candidate.trim());
  const b = Buffer.from(cfg.workerToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ─── One-Time Windows OpenSSH Bootstrap Tokens ──────────────────────────────

function issueSshBootstrapToken(sshPort = 22, sessionId = null) {
  // Purge expired tokens
  const now = Date.now();
  for (const [k, v] of _bootstrapTokens.entries()) {
    if (v.expiresAt < now) _bootstrapTokens.delete(k);
  }
  // Compact 12-char hex token keeps Win+R PowerShell command well below 259 chars
  const token = crypto.randomBytes(6).toString('hex');
  _bootstrapTokens.set(token, {
    sshPort: parseInt(sshPort, 10) || 22,
    sessionId: sessionId || null,
    started: false,
    lastStage: '',
    expiresAt: now + 30 * 60 * 1000, // 30 minutes
  });
  return token;
}

function recordSshBootstrapPing(token, stageMsg = '') {
  const entry = getSshBootstrapMeta(token);
  if (!entry) return false;
  const msg = String(stageMsg || 'running').trim();
  entry.started = true;
  entry.lastStage = msg;
  if (entry.sessionId) {
    const sess = getSession(entry.sessionId);
    if (sess) {
      sessionEmit(sess, {
        type: 'log',
        message: `[Windows RDP] ${msg}`,
        level: /^err/i.test(msg) ? 'warn' : 'ok',
      });
    }
  }
  return true;
}

function getSshBootstrapMeta(token) {
  if (!token) return null;
  const entry = _bootstrapTokens.get(String(token));
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    _bootstrapTokens.delete(String(token));
    return null;
  }
  return entry;
}

// ─── Runs Persistence (Supabase PostgREST + SQLite Fallback) ────────────────

function computeStats(contacts = [], prevStats = {}) {
  const list = Array.isArray(contacts) ? contacts : [];
  let withEmail = 0;
  let withPhone = 0;
  for (const c of list) {
    if (Array.isArray(c?.emails) && c.emails.length > 0) withEmail++;
    if (Array.isArray(c?.phones) && c.phones.length > 0) withPhone++;
  }
  return {
    ...prevStats,
    total_contacts: list.length,
    with_email: withEmail,
    with_phone: withPhone,
  };
}

function _normalizeRunRow(row, includePayload = false) {
  if (!row) return null;
  const params = _parseJson(row.params_json, {});
  const stats = _parseJson(row.stats_json, {});
  const company = _parseJson(row.company_json, null);
  const out = {
    id: row.id,
    scraper_id: row.scraper_id || 'rocketreach',
    owner_id: row.owner_id != null ? Number(row.owner_id) : null,
    mode: row.mode || 'people',
    query: row.query || '',
    params,
    status: row.status || 'queued',
    stats: {
      total_contacts: Number(stats.total_contacts || 0),
      with_email: Number(stats.with_email || 0),
      with_phone: Number(stats.with_phone || 0),
      unlocked_count: Number(stats.unlocked_count || 0),
      pages_done: Number(stats.pages_done || 0),
    },
    has_company: !!(company && company.name),
    company_name: (company && company.name) || '',
    error_message: row.error_message || null,
    session_id: row.session_id || null,
    started_at: row.started_at || row.created_at,
    finished_at: row.finished_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (includePayload) {
    out.company = company;
    out.contacts = _parseJson(row.contacts_json, []);
  }
  return out;
}

async function createRunRecord({ id, scraperId = 'rocketreach', ownerId = null, mode, query, params = {}, sessionId = null }) {
  await ensureScrapersSchema();
  const now = new Date().toISOString();
  const initStats = { total_contacts: 0, with_email: 0, with_phone: 0, unlocked_count: 0, pages_done: 0 };

  if (isSupabaseConfigured()) {
    const { error } = await getSupabase()
      .from('scraper_runs')
      .insert({
        id,
        scraper_id: scraperId,
        owner_id: ownerId != null ? Number(ownerId) : null,
        mode,
        query,
        params_json: params,
        status: 'running',
        company_json: null,
        contacts_json: [],
        stats_json: initStats,
        session_id: sessionId,
        started_at: now,
        created_at: now,
        updated_at: now,
      });
    if (error) throw new Error(`Failed to create scraper run: ${error.message}`);
  } else {
    const db = getAdapter();
    await db.run(
      `INSERT INTO scraper_runs
        (id, scraper_id, owner_id, mode, query, params_json, status, company_json, contacts_json, stats_json, session_id, started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', NULL, '[]', ?, ?, ?, ?, ?)`,
      [id, scraperId, ownerId, mode, query, JSON.stringify(params), JSON.stringify(initStats), sessionId, now, now, now]
    );
  }
  return getRunById(id, false);
}

async function updateRunRecord(id, patch = {}) {
  await ensureScrapersSchema();
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const payload = { updated_at: now };
    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.company !== undefined) payload.company_json = patch.company;
    if (patch.contacts !== undefined) payload.contacts_json = patch.contacts;
    if (patch.stats !== undefined) payload.stats_json = patch.stats;
    if (patch.errorMessage !== undefined) payload.error_message = patch.errorMessage;
    if (patch.finishedAt !== undefined) payload.finished_at = patch.finishedAt;

    const { error } = await getSupabase()
      .from('scraper_runs')
      .update(payload)
      .eq('id', id);
    if (error) throw new Error(`Failed to update scraper run: ${error.message}`);
  } else {
    const db = getAdapter();
    const sets = ['updated_at = ?'];
    const vals = [now];
    if (patch.status !== undefined) { sets.push('status = ?'); vals.push(patch.status); }
    if (patch.company !== undefined) { sets.push('company_json = ?'); vals.push(patch.company ? JSON.stringify(patch.company) : null); }
    if (patch.contacts !== undefined) { sets.push('contacts_json = ?'); vals.push(JSON.stringify(patch.contacts || [])); }
    if (patch.stats !== undefined) { sets.push('stats_json = ?'); vals.push(JSON.stringify(patch.stats || {})); }
    if (patch.errorMessage !== undefined) { sets.push('error_message = ?'); vals.push(patch.errorMessage); }
    if (patch.finishedAt !== undefined) { sets.push('finished_at = ?'); vals.push(patch.finishedAt); }
    vals.push(id);
    await db.run(`UPDATE scraper_runs SET ${sets.join(', ')} WHERE id = ?`, vals);
  }
}

async function listRuns({ scraperId = 'rocketreach', ownerId = null, limit = 50 } = {}) {
  await ensureScrapersSchema();
  const cap = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);

  // Exclude contacts_json in list query to keep list payloads lightweight & fast
  if (isSupabaseConfigured()) {
    let q = getSupabase()
      .from('scraper_runs')
      .select('id, scraper_id, owner_id, mode, query, params_json, status, company_json, stats_json, error_message, session_id, started_at, finished_at, created_at, updated_at')
      .eq('scraper_id', scraperId)
      .order('created_at', { ascending: false })
      .limit(cap);
    if (ownerId != null) q = q.eq('owner_id', Number(ownerId));
    const { data, error } = await q;
    if (error) throw new Error(`Failed to list runs: ${error.message}`);
    return (data || []).map(r => _normalizeRunRow(r, false));
  }

  const db = getAdapter();
  const rows = ownerId != null
    ? await db.all(
        `SELECT id, scraper_id, owner_id, mode, query, params_json, status, company_json, stats_json, error_message, session_id, started_at, finished_at, created_at, updated_at
         FROM scraper_runs WHERE scraper_id = ? AND owner_id = ? ORDER BY created_at DESC LIMIT ?`,
        [scraperId, Number(ownerId), cap]
      )
    : await db.all(
        `SELECT id, scraper_id, owner_id, mode, query, params_json, status, company_json, stats_json, error_message, session_id, started_at, finished_at, created_at, updated_at
         FROM scraper_runs WHERE scraper_id = ? ORDER BY created_at DESC LIMIT ?`,
        [scraperId, cap]
      );
  return (rows || []).map(r => _normalizeRunRow(r, false));
}

async function getRunById(id, includePayload = true) {
  await ensureScrapersSchema();
  if (!id) return null;

  if (isSupabaseConfigured()) {
    const cols = includePayload
      ? '*'
      : 'id, scraper_id, owner_id, mode, query, params_json, status, company_json, stats_json, error_message, session_id, started_at, finished_at, created_at, updated_at';
    const { data, error } = await getSupabase()
      .from('scraper_runs')
      .select(cols)
      .eq('id', String(id))
      .maybeSingle();
    if (error) throw new Error(`Failed to fetch run: ${error.message}`);
    return _normalizeRunRow(data, includePayload);
  }

  const db = getAdapter();
  const row = await db.get('SELECT * FROM scraper_runs WHERE id = ? LIMIT 1', [String(id)]);
  return _normalizeRunRow(row, includePayload);
}

async function deleteRunById(id) {
  await ensureScrapersSchema();
  if (isSupabaseConfigured()) {
    const { error } = await getSupabase().from('scraper_runs').delete().eq('id', String(id));
    if (error) throw new Error(`Failed to delete run: ${error.message}`);
    return true;
  }
  const db = getAdapter();
  await db.run('DELETE FROM scraper_runs WHERE id = ?', [String(id)]);
  return true;
}

// ─── Real-Time Socket Coordination (/scraper-worker <-> /admin) ─────────────

function getWorkerState() {
  return {
    ..._workerState,
    rocketreach: { ..._workerState.rocketreach },
  };
}

function broadcastToAdmins(event, payload) {
  if (!_io) return;
  try {
    _io.of('/admin').emit(event, payload);
  } catch {}
}

function sendBrowserInput(actionPayload = {}) {
  if (!_workerSocket || !_workerState.online) {
    return false;
  }
  try {
    _workerSocket.emit('worker:browser-input', actionPayload);
    return true;
  } catch {
    return false;
  }
}

function _applyWorkerTelemetry(data = {}) {
  _workerState.lastSeenAt = new Date().toISOString();
  if (data.hostname !== undefined) _workerState.hostname = String(data.hostname || '');
  if (data.platform !== undefined) _workerState.platform = String(data.platform || '');
  if (data.pythonVersion !== undefined) _workerState.pythonVersion = String(data.pythonVersion || '');
  if (data.scraperDir !== undefined) _workerState.scraperDir = String(data.scraperDir || '');
  if (data.scraperReady !== undefined) _workerState.scraperReady = Boolean(data.scraperReady);
  if (data.busy !== undefined) _workerState.busy = Boolean(data.busy);
  if (data.busyAction !== undefined) _workerState.busyAction = data.busyAction || null;
  if (data.activeRunId !== undefined) _workerState.activeRunId = data.activeRunId || null;
  if (data.rocketreach && typeof data.rocketreach === 'object') {
    _workerState.rocketreach = {
      ..._workerState.rocketreach,
      ...data.rocketreach,
    };
  }
}

function sendWorkerCommand(event, payload = {}, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    if (!_workerSocket || !_workerState.online) {
      return reject(new Error('Windows RDP Worker is offline. Check RDP Setup or click "Restart Worker".'));
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`RDP Worker timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    _workerSocket.emit(event, payload, (ack) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ack && ack.error) {
        return reject(new Error(ack.error));
      }
      resolve(ack || { ok: true });
    });
  });
}

function waitForWorkerOnline(timeoutMs = 14000) {
  if (_workerState.online) return Promise.resolve(getWorkerState());
  return new Promise((resolve) => {
    const start = Date.now();
    const iv = setInterval(() => {
      if (_workerState.online) {
        clearInterval(iv);
        return resolve(getWorkerState());
      }
      if (Date.now() - start >= timeoutMs) {
        clearInterval(iv);
        return resolve(null);
      }
    }, 500);
  });
}

function attachSocketIo(io) {
  _io = io;
  const workerNsp = io.of('/scraper-worker');

  workerNsp.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token
        || socket.handshake.headers?.['x-worker-token']
        || socket.handshake.query?.token;
      const valid = await verifyWorkerToken(String(token || ''));
      if (!valid) {
        return next(new Error('Invalid worker token'));
      }
      next();
    } catch (err) {
      next(new Error('Worker authentication failed'));
    }
  });

  workerNsp.on('connection', (socket) => {
    // Replace any stale connection cleanly
    if (_workerSocket && _workerSocket.id !== socket.id) {
      try { _workerSocket.disconnect(true); } catch {}
    }

    _workerSocket = socket;
    _workerState.online = true;
    _workerState.socketId = socket.id;
    _workerState.connectedAt = new Date().toISOString();
    _workerState.lastSeenAt = _workerState.connectedAt;
    _workerState.ip = String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();

    console.log(`🤖 [Scrapers] Windows RDP Worker connected (${_workerState.ip})`);
    broadcastToAdmins('scraper:status', getWorkerState());

    socket.on('worker:hello', (data = {}) => {
      _applyWorkerTelemetry(data);
      broadcastToAdmins('scraper:status', getWorkerState());
    });

    socket.on('worker:status', (data = {}) => {
      _applyWorkerTelemetry(data);
      broadcastToAdmins('scraper:status', getWorkerState());
    });

    socket.on('worker:log', (evt = {}) => {
      _workerState.lastSeenAt = new Date().toISOString();
      const { sessionId, runId, line, level } = evt;
      if (sessionId) {
        const sess = getSession(sessionId);
        if (sess) sessionEmit(sess, { type: 'log', message: String(line || ''), level: level || undefined });
      }
      broadcastToAdmins('scraper:log', { runId, sessionId, line: String(line || ''), level });
    });

    socket.on('worker:step', (evt = {}) => {
      const { sessionId, id, label, state } = evt;
      if (sessionId) {
        const sess = getSession(sessionId);
        if (sess) sessionEmit(sess, { type: 'step', id, label, state: state || 'running' });
      }
    });

    socket.on('worker:challenge', (evt = {}) => {
      const active = Boolean(evt.active);
      const msg = String(evt.message || (active ? 'Human check or sign-in needed on the RDP browser window.' : ''));
      _workerState.challengeActive = active;
      _workerState.challengeMessage = active ? msg : '';
      if (evt.sessionId && active) {
        const sess = getSession(evt.sessionId);
        if (sess) sessionEmit(sess, { type: 'log', message: `⚠ ${msg}`, level: 'warn' });
      }
      broadcastToAdmins('scraper:challenge', {
        active,
        runId: evt.runId || _workerState.activeRunId,
        kind: evt.kind || 'challenge',
        message: msg,
      });
      broadcastToAdmins('scraper:status', getWorkerState());
    });

    socket.on('worker:progress', (evt = {}) => {
      _workerState.lastSeenAt = new Date().toISOString();
      broadcastToAdmins('scraper:progress', evt);
    });

    socket.on('worker:browser-frame', (frame = {}) => {
      _workerState.lastSeenAt = new Date().toISOString();
      broadcastToAdmins('scraper:browser-frame', frame);
    });

    socket.on('worker:job-done', async (evt = {}) => {
      const { runId, sessionId, status = 'completed', summary, errorMessage, stats } = evt;
      _workerState.busy = false;
      _workerState.busyAction = null;
      _workerState.activeRunId = null;
      _workerState.challengeActive = false;
      _workerState.challengeMessage = '';
      if (evt.rocketreach) _applyWorkerTelemetry({ rocketreach: evt.rocketreach });

      const ok = status !== 'failed' && status !== 'error';
      if (runId) {
        try {
          const patch = {
            status: ok ? 'completed' : 'failed',
            finishedAt: new Date().toISOString(),
          };
          if (errorMessage) patch.errorMessage = String(errorMessage);
          if (stats && typeof stats === 'object') patch.stats = stats;
          await updateRunRecord(runId, patch);
          const updatedRun = await getRunById(runId, false);
          broadcastToAdmins('scraper:run-updated', { run: updatedRun });

          if (updatedRun && updatedRun.owner_id != null) {
            createNotification(_io, updatedRun.owner_id, {
              type: ok ? 'success' : 'error',
              category: 'system',
              severity: ok ? 'normal' : 'high',
              title: ok ? 'RocketReach Scrape Finished' : 'RocketReach Scrape Failed',
              message: summary || (ok
                ? `Collected ${updatedRun.stats.total_contacts} contacts for "${updatedRun.query}".`
                : (errorMessage || `Run for "${updatedRun.query}" stopped with an error.`)),
              link: '#/scrapers',
            }).catch(() => {});
          }
        } catch (err) {
          console.error('[scrapers] finalize run error:', err.message);
        }
      }

      if (sessionId) {
        const sess = getSession(sessionId);
        if (sess) {
          if (ok) {
            sessionEmit(sess, { type: 'done', ok: true, message: summary || 'Scrape completed', summary: summary || 'Scrape completed' });
          } else {
            sessionEmit(sess, { type: 'error', message: errorMessage || summary || 'Scrape failed' });
          }
        }
      }
      broadcastToAdmins('scraper:status', getWorkerState());
    });

    socket.on('disconnect', async () => {
      if (_workerSocket && _workerSocket.id === socket.id) {
        console.log('🔴 [Scrapers] Windows RDP Worker disconnected');
        const orphanedRunId = _workerState.activeRunId;
        _workerSocket = null;
        _workerState.online = false;
        _workerState.socketId = null;
        _workerState.busy = false;
        _workerState.busyAction = null;
        _workerState.activeRunId = null;
        _workerState.challengeActive = false;
        _workerState.challengeMessage = '';
        broadcastToAdmins('scraper:status', getWorkerState());

        if (orphanedRunId) {
          try {
            const existing = await getRunById(orphanedRunId, false);
            if (existing && (existing.status === 'running' || existing.status === 'stopping')) {
              await updateRunRecord(orphanedRunId, {
                status: existing.stats.total_contacts > 0 ? 'completed' : 'failed',
                errorMessage: 'RDP Worker disconnected mid-run (previously synced pages were kept).',
                finishedAt: new Date().toISOString(),
              });
              const refreshed = await getRunById(orphanedRunId, false);
              broadcastToAdmins('scraper:run-updated', { run: refreshed });
            }
          } catch {}
        }
      }
    });
  });
}

module.exports = {
  DEFAULT_BASE_DIR,
  DEFAULT_RR_REPO,
  maskSecret,
  ensureScrapersSchema,
  loadRdpSettings,
  saveRdpSettings,
  regenerateWorkerToken,
  verifyWorkerToken,
  issueSshBootstrapToken,
  getSshBootstrapMeta,
  recordSshBootstrapPing,
  computeStats,
  createRunRecord,
  updateRunRecord,
  listRuns,
  getRunById,
  deleteRunById,
  getWorkerState,
  sendWorkerCommand,
  sendBrowserInput,
  waitForWorkerOnline,
  broadcastToAdmins,
  attachSocketIo,
};
