/**
 * Anti-Bot Telemetry, Dashboard Analytics & Rule Management Routes
 *
 * Unauthenticated (rate-limited / HMAC-protected) ingestion & sidecar sync:
 *   POST /api/antibot/telemetry   — receives kills, challenges & batched passes
 *   GET  /api/antibot/rules-sync  — serves active Allow/Block IPs/CIDRs + rate resets to VPS guard
 *
 * Authenticated Admin Endpoints (scoped via attachUserScope + requirePage('antibot')):
 *   GET    /api/antibot/overview         — KPIs, time series, rule breakdown, top offenders & /24 subnets
 *   GET    /api/antibot/events           — combinable multi-filter paginated traffic table
 *   GET    /api/antibot/events/:id       — event drill-down + IP activity + matching rules/sessions
 *   GET    /api/antibot/export.csv       — filtered CSV export (with formula sanitization)
 *   GET    /api/antibot/rules            — active & expired manual IP/CIDR allowlist & blocklist entries
 *   POST   /api/antibot/rules            — create validated IP/CIDR allow or block rule (audited)
 *   PUT    /api/antibot/rules/:id        — update duration/reason/type (audited)
 *   DELETE /api/antibot/rules/:id        — remove rule early (audited)
 *   POST   /api/antibot/rate-limit/reset — reset per-IP rate-limit counter locally & on VPS guards (audited)
 *   PUT    /api/antibot/settings         — update retention days (God only)
 *   POST   /api/antibot/purge            — run immediate retention purge (God only)
 */
'use strict';

const crypto = require('crypto');
const express = require('express');
const router = express.Router();

const { getAdapter } = require('../database/adapter');
const { authenticateToken, requirePage, requireAction, requireGod } = require('../middleware/auth');
const { scopeSqlClause, ownsWebsite, requireOwnedResource } = require('../middleware/scope');
const { writeAudit } = require('../services/audit');
const antibotMiddleware = require('../middleware/antibot');
const antibotTelemetry = require('../services/antibotTelemetry');
const {
  normalizeIp,
  validateIpOrCidr,
  parseRuleTarget,
  ipMatchesTarget,
  subnet24ForIp,
} = require('../services/ipCidr');

// ─── Rate limiter for unauthenticated telemetry endpoint ──────────────────────
const TELEM_WIN_MS = 60_000;
const TELEM_MAX_REQ = 180;
const _telemIpHits = new Map();
const _telemSweep = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _telemIpHits) {
    if (now - v.ts > TELEM_WIN_MS * 2) _telemIpHits.delete(k);
  }
}, 120_000);
if (typeof _telemSweep.unref === 'function') _telemSweep.unref();

function telemetryRateOk(req) {
  const ip = antibotMiddleware.getClientIp(req);
  const now = Date.now();
  const entry = _telemIpHits.get(ip);
  if (!entry || now - entry.ts > TELEM_WIN_MS) {
    _telemIpHits.set(ip, { count: 1, ts: now });
    return true;
  }
  entry.count++;
  return entry.count <= TELEM_MAX_REQ;
}

function isLoopbackReq(req) {
  const ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function verifySyncSig(slug, sig) {
  const secret = process.env.ANTIBOT_SECRET || '';
  if (!secret) return true; // allowed when ANTIBOT_SECRET is unset (uses slug verification fallback)
  if (!sig || typeof sig !== 'string') return false;
  const expected = crypto.createHmac('sha256', secret).update(String(slug || '')).digest('hex');
  try {
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ─── Public Telemetry & VPS Sync Routes ───────────────────────────────────────
router.post('/telemetry', async (req, res) => {
  if (!telemetryRateOk(req)) {
    return res.status(429).json({ ok: false, error: 'Telemetry rate limit exceeded' });
  }

  try {
    const body = req.body || {};
    const slug = body.slug ? String(body.slug).trim() : '';
    const host = body.host || body.domain || (Array.isArray(body.events) && body.events[0]?.host) || '';
    const site = await antibotTelemetry.resolveSite({ slug, domain: host });
    if (!site) {
      return res.json({ ok: true, ignored: true });
    }

    const reqIp = antibotMiddleware.getClientIp(req);
    const cfCountry = req.headers['cf-ipcountry'] || '';
    const defaultSource = body.source || 'vps-guard';
    let recorded = 0;

    // 1. Sample events array (from upgraded guard.js batch)
    let sampledChallenged = 0;
    if (Array.isArray(body.events) && body.events.length > 0) {
      const cap = body.events.slice(0, 100);
      for (const ev of cap) {
        if (!ev || typeof ev !== 'object') continue;
        const evAction = antibotTelemetry.normalizeAction(ev.action || 'blocked');
        if (evAction === 'challenged') sampledChallenged += Math.max(1, parseInt(ev.count, 10) || 1);
        antibotTelemetry.recordDecision({
          websiteId: site.websiteId,
          ownerId: site.ownerId,
          siteName: site.name,
          slug: site.slug || slug,
          host: ev.host || host || site.domain,
          source: ev.source || defaultSource,
          action: evAction,
          reason: ev.reason || 'unknown',
          ip: ev.ip || reqIp,
          country: ev.country || cfCountry,
          path: ev.path || '/',
          ua: ev.ua || '',
          signals: ev.signals,
          count: ev.count || 1,
          ts: ev.ts || body.ts,
        });
        recorded++;
      }
    }

    // 2. Aggregated counts (from upgraded guard.js batch: allowed / challenged)
    if (body.counts && typeof body.counts === 'object') {
      const allowedCnt = Math.max(0, Math.min(50_000, parseInt(body.counts.allowed, 10) || 0));
      const challengedRem = Math.max(0, Math.min(50_000, (parseInt(body.counts.challenged, 10) || 0) - sampledChallenged));
      if (allowedCnt > 0) {
        antibotTelemetry.recordDecision({
          websiteId: site.websiteId,
          ownerId: site.ownerId,
          siteName: site.name,
          slug: site.slug || slug,
          host: host || site.domain,
          source: defaultSource,
          action: 'allowed',
          reason: 'cookie-pass',
          ip: '0.0.0.0',
          country: '',
          path: '/',
          count: allowedCnt,
          ts: body.ts,
        });
        recorded++;
      }
      if (challengedRem > 0) {
        antibotTelemetry.recordDecision({
          websiteId: site.websiteId,
          ownerId: site.ownerId,
          siteName: site.name,
          slug: site.slug || slug,
          host: host || site.domain,
          source: defaultSource,
          action: 'challenged',
          reason: 'js-challenge',
          ip: reqIp,
          country: cfCountry,
          path: '/',
          count: challengedRem,
          ts: body.ts,
        });
        recorded++;
      }
    }

    // 3. Single event format (legacy guard.js reportKill or public/antibot.js hardBlock)
    if (body.reason || body.action) {
      const reasonStr = String(body.reason || 'unknown');
      const inferredAction = body.action || (reasonStr === 'ratelimit' ? 'rate_limited' : 'cloaked');
      const inferredSource = body.source || (reasonStr === 'headless-flag' ? 'client-gate' : 'vps-guard');
      antibotTelemetry.recordDecision({
        websiteId: site.websiteId,
        ownerId: site.ownerId,
        siteName: site.name,
        slug: site.slug || slug,
        host: host || site.domain,
        source: inferredSource,
        action: inferredAction,
        reason: reasonStr,
        ip: body.ip || reqIp,
        country: body.country || cfCountry,
        path: body.path || '/',
        ua: body.ua || req.headers['user-agent'] || '',
        signals: body.signals,
        count: body.count || 1,
        ts: body.ts,
      });
      recorded++;
    }

    return res.json({ ok: true, recorded });
  } catch (err) {
    console.error('[antibot] telemetry error:', err.message);
    return res.status(500).json({ ok: false, error: 'Telemetry ingestion failed' });
  }
});

router.get('/rules-sync', async (req, res) => {
  try {
    const slug = String(req.query.slug || '').trim();
    const sig = String(req.query.sig || '').trim();
    if (!slug) return res.status(400).json({ ok: false, error: 'slug is required' });

    if (!isLoopbackReq(req) && !verifySyncSig(slug, sig)) {
      return res.status(403).json({ ok: false, error: 'Invalid sync signature' });
    }

    const site = await antibotTelemetry.resolveSite({ slug });
    if (!site) return res.status(404).json({ ok: false, error: 'Unknown site slug' });

    const payload = await antibotTelemetry.getRulesForSync({
      websiteId: site.websiteId,
      ownerId: site.ownerId,
      slug,
    });
    return res.json({ ok: true, ...payload });
  } catch (err) {
    console.error('[antibot] rules-sync error:', err.message);
    return res.status(500).json({ ok: false, error: 'Sync failed' });
  }
});

// ─── Allow ?token=... query JWT strictly for browser CSV export downloads ────
router.use((req, res, next) => {
  if (req.path === '/export.csv' && !req.headers['authorization'] && req.query.token) {
    req.headers['authorization'] = `Bearer ${req.query.token}`;
  }
  next();
});

router.use(authenticateToken);
router.use(requirePage('antibot'));

// ─── Helpers for query scoping & filters ──────────────────────────────────────
function resolveTimeWindow(query = {}) {
  const now = Date.now();
  const range = String(query.range || '24h').toLowerCase();
  let fromMs = now - 24 * 3600_000;
  let toMs = now;

  if (range === '1h') fromMs = now - 3600_000;
  else if (range === '24h') fromMs = now - 24 * 3600_000;
  else if (range === '7d') fromMs = now - 7 * 86_400_000;
  else if (range === '30d') fromMs = now - 30 * 86_400_000;
  else if (range === 'custom') {
    const pf = query.from ? Date.parse(query.from) : NaN;
    const pt = query.to ? Date.parse(query.to) : NaN;
    if (Number.isFinite(pf)) fromMs = pf;
    if (Number.isFinite(pt)) toMs = pt;
    if (toMs <= fromMs) toMs = fromMs + 3600_000;
  }

  const spanMs = Math.max(60_000, toMs - fromMs);
  let bucketKind = 'hour';
  if (spanMs <= 3 * 3600_000) bucketKind = '5m';
  else if (spanMs > 48 * 3600_000) bucketKind = 'day';

  return {
    range,
    fromIso: new Date(fromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    fromMs,
    toMs,
    bucketKind,
  };
}

async function resolveWebsiteFilter(req, websiteIdRaw, colPrefix = '') {
  if (!websiteIdRaw || websiteIdRaw === 'all') {
    return { clause: '', params: [], websiteId: null };
  }
  const wid = parseInt(websiteIdRaw, 10);
  if (!Number.isFinite(wid) || wid <= 0) {
    const err = new Error('Invalid website_id');
    err.status = 400;
    throw err;
  }
  const allowed = await ownsWebsite(req, wid);
  if (!allowed) {
    const err = new Error('You do not have access to this website');
    err.status = 403;
    throw err;
  }
  return {
    clause: ` AND ${colPrefix}website_id = ?`,
    params: [wid],
    websiteId: wid,
  };
}

async function resolveSiteOwnerId(db, websiteId) {
  if (websiteId == null) return null;
  const siteRow = await db.get('SELECT owner_id FROM websites WHERE id = ?', [websiteId]);
  return siteRow && siteRow.owner_id != null ? Number(siteRow.owner_id) : null;
}

function buildEventsWhereClause(query, ownerScope, siteFilter, timeWin, alias = '') {
  const p = alias ? `${alias}.` : '';
  const where = [`${p}created_at >= ?`, `${p}created_at <= ?`];
  const params = [timeWin.fromIso, timeWin.toIso];

  if (ownerScope.clause) {
    where.push(`1=1 ${ownerScope.clause}`);
    params.push(...ownerScope.params);
  }
  if (siteFilter.clause) {
    where.push(`1=1 ${siteFilter.clause}`);
    params.push(...siteFilter.params);
  }

  if (query.action && query.action !== 'all') {
    const rawAct = String(query.action).trim();
    if (rawAct === 'blocked_all') {
      where.push(`${p}action IN ('blocked', 'cloaked', 'rate_limited')`);
    } else {
      const parts = rawAct.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length === 1) {
        where.push(`${p}action = ?`);
        params.push(parts[0]);
      } else if (parts.length > 1) {
        where.push(`${p}action IN (${parts.map(() => '?').join(', ')})`);
        params.push(...parts);
      }
    }
  }

  if (query.reason && query.reason !== 'all') {
    where.push(`${p}reason = ?`);
    params.push(String(query.reason).trim());
  }

  if (query.source && query.source !== 'all') {
    where.push(`${p}source = ?`);
    params.push(String(query.source).trim());
  }

  if (query.country && query.country !== 'all') {
    where.push(`UPPER(${p}country) = ?`);
    params.push(String(query.country).trim().toUpperCase());
  }

  if (query.ip) {
    where.push(`${p}ip_address = ?`);
    params.push(normalizeIp(query.ip) || String(query.ip).trim());
  }

  if (query.q && String(query.q).trim()) {
    const like = `%${String(query.q).trim().toLowerCase()}%`;
    where.push(`(
      LOWER(${p}ip_address) LIKE ? OR
      LOWER(${p}path) LIKE ? OR
      LOWER(${p}user_agent) LIKE ? OR
      LOWER(${p}request_id) LIKE ? OR
      LOWER(${p}host) LIKE ?
    )`);
    params.push(like, like, like, like, like);
  }

  return { whereSql: where.join(' AND '), params };
}

function _bucketKeyForIso(isoStr, kind) {
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(isoStr);
  if (kind === '5m') {
    d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 5) * 5, 0, 0);
    return d.toISOString();
  }
  if (kind === 'day') {
    return d.toISOString().slice(0, 10);
  }
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function _computeExpiryIso(duration) {
  const d = String(duration || '24h').toLowerCase().trim();
  const map = {
    '1h': 3600_000,
    '6h': 6 * 3600_000,
    '24h': 24 * 3600_000,
    '7d': 7 * 86_400_000,
    '30d': 30 * 86_400_000,
  };
  if (d === 'permanent' || d === 'never' || d === 'perm') return null;
  const ms = map[d] || map['24h'];
  return new Date(Date.now() + ms).toISOString();
}

function _csvCell(val) {
  let s = val == null ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// ─── GET /api/antibot/overview ────────────────────────────────────────────────
router.get('/overview', async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const timeWin = resolveTimeWindow(req.query);
    const ownerScopeBuckets = scopeSqlClause(req, 'owner_id');
    const ownerScopeEvents = scopeSqlClause(req, 'owner_id');
    const siteFilter = await resolveWebsiteFilter(req, req.query.website_id, '');
    const cacheKey = `ov:${req.effectiveUserId ?? 'god'}:${siteFilter.websiteId ?? 'all'}:${timeWin.range}:${timeWin.range === 'custom' ? timeWin.fromIso + '_' + timeWin.toIso : Math.floor(Date.now() / 10_000)}`;

    const payload = await antibotTelemetry.cachedQuery(cacheKey, async () => {
      const bucketRows = await db.all(
        `SELECT bucket_start, allowed_count, challenged_count, blocked_count, rate_limited_count
         FROM bot_traffic_buckets
         WHERE bucket_start >= ? AND bucket_start <= ? ${ownerScopeBuckets.clause} ${siteFilter.clause}
         ORDER BY bucket_start ASC`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeBuckets.params, ...siteFilter.params]
      );

      let allowed = 0;
      let challenged = 0;
      let blocked = 0;
      let rateLimited = 0;
      const seriesMap = new Map();

      for (const b of bucketRows || []) {
        const a = Number(b.allowed_count) || 0;
        const c = Number(b.challenged_count) || 0;
        const bl = Number(b.blocked_count) || 0;
        const rl = Number(b.rate_limited_count) || 0;
        allowed += a;
        challenged += c;
        blocked += bl;
        rateLimited += rl;

        const key = _bucketKeyForIso(b.bucket_start, timeWin.bucketKind);
        let slot = seriesMap.get(key);
        if (!slot) {
          slot = { bucket: key, allowed: 0, challenged: 0, blocked: 0 };
          seriesMap.set(key, slot);
        }
        slot.allowed += a;
        slot.challenged += c;
        slot.blocked += bl + rl;
      }

      const totalBlocked = blocked + rateLimited;
      const requestsSeen = allowed + challenged + totalBlocked;
      const blockRate = requestsSeen > 0 ? Math.round((totalBlocked / requestsSeen) * 1000) / 10 : 0;

      // Reason breakdown
      const reasonRows = await db.all(
        `SELECT reason, SUM(hit_count) AS hits, COUNT(*) AS rows_count
         FROM bot_events
         WHERE created_at >= ? AND created_at <= ? ${ownerScopeEvents.clause} ${siteFilter.clause}
         GROUP BY reason ORDER BY hits DESC LIMIT 15`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeEvents.params, ...siteFilter.params]
      );
      const totalReasonHits = (reasonRows || []).reduce((acc, r) => acc + (Number(r.hits) || 0), 0);
      const reasons = (reasonRows || []).map(r => {
        const hits = Number(r.hits) || 0;
        return {
          reason: r.reason,
          label: antibotTelemetry.REASON_LABELS[r.reason] || r.reason,
          hits,
          rows: Number(r.rows_count) || 0,
          pct: totalReasonHits > 0 ? Math.round((hits / totalReasonHits) * 1000) / 10 : 0,
        };
      });

      // Source gate breakdown
      const sourceRows = await db.all(
        `SELECT source, SUM(hit_count) AS hits
         FROM bot_events
         WHERE created_at >= ? AND created_at <= ? ${ownerScopeEvents.clause} ${siteFilter.clause}
         GROUP BY source ORDER BY hits DESC`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeEvents.params, ...siteFilter.params]
      );
      const sources = (sourceRows || []).map(r => ({ source: r.source, hits: Number(r.hits) || 0 }));

      // Countries breakdown for filter dropdown
      const countryRows = await db.all(
        `SELECT country, SUM(hit_count) AS hits
         FROM bot_events
         WHERE created_at >= ? AND created_at <= ? AND country IS NOT NULL AND country <> '' ${ownerScopeEvents.clause} ${siteFilter.clause}
         GROUP BY country ORDER BY hits DESC LIMIT 25`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeEvents.params, ...siteFilter.params]
      );

      // Top offenders (grouped by IP + dominant reason -> roll up IPs and /24 subnets)
      const ipReasonRows = await db.all(
        `SELECT ip_address, reason, MAX(country) AS country, SUM(hit_count) AS hits, MAX(created_at) AS last_seen
         FROM bot_events
         WHERE created_at >= ? AND created_at <= ?
           AND action IN ('blocked', 'cloaked', 'rate_limited')
           ${ownerScopeEvents.clause} ${siteFilter.clause}
         GROUP BY ip_address, reason
         ORDER BY hits DESC LIMIT 160`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeEvents.params, ...siteFilter.params]
      );

      const ipMap = new Map();
      const subnetMap = new Map();
      for (const r of ipReasonRows || []) {
        const ip = r.ip_address;
        const hits = Number(r.hits) || 0;
        let rec = ipMap.get(ip);
        if (!rec) {
          rec = {
            ip,
            subnet24: subnet24ForIp(ip),
            country: r.country || '',
            totalHits: 0,
            topReason: r.reason,
            topReasonHits: hits,
            lastSeen: r.last_seen,
          };
          ipMap.set(ip, rec);
        } else {
          if (hits > rec.topReasonHits) {
            rec.topReason = r.reason;
            rec.topReasonHits = hits;
          }
          if (r.country && !rec.country) rec.country = r.country;
          if (r.last_seen && String(r.last_seen) > String(rec.lastSeen)) rec.lastSeen = r.last_seen;
        }
        rec.totalHits += hits;
      }

      const sortedIps = Array.from(ipMap.values()).sort((a, b) => b.totalHits - a.totalHits);
      for (const item of sortedIps) {
        const sn = item.subnet24 || item.ip;
        let srec = subnetMap.get(sn);
        if (!srec) {
          srec = {
            subnet: sn,
            country: item.country,
            uniqueIps: 0,
            totalHits: 0,
            topReason: item.topReason,
            topReasonHits: item.topReasonHits,
            lastSeen: item.lastSeen,
          };
          subnetMap.set(sn, srec);
        } else {
          if (item.totalHits > srec.topReasonHits) {
            srec.topReason = item.topReason;
            srec.topReasonHits = item.topReasonHits;
          }
          if (item.lastSeen && String(item.lastSeen) > String(srec.lastSeen)) srec.lastSeen = item.lastSeen;
        }
        srec.uniqueIps++;
        srec.totalHits += item.totalHits;
      }

      await antibotTelemetry.refreshRulesCache(false);
      let evalOwnerId = req.effectiveUserId != null ? Number(req.effectiveUserId) : null;
      if (evalOwnerId == null && siteFilter.websiteId != null) {
        evalOwnerId = await resolveSiteOwnerId(db, siteFilter.websiteId);
      }
      const topOffenders = sortedIps.slice(0, 10).map(item => {
        const evalRes = antibotTelemetry.evaluateIp(item.ip, {
          websiteId: siteFilter.websiteId,
          ownerId: evalOwnerId,
        });
        return {
          ip: item.ip,
          subnet24: item.subnet24,
          country: item.country,
          total_hits: item.totalHits,
          top_reason: item.topReason,
          top_reason_label: antibotTelemetry.REASON_LABELS[item.topReason] || item.topReason,
          last_seen: item.lastSeen,
          rule_state: evalRes.decision, // 'allow' | 'block' | null
        };
      });

      const topSubnets = Array.from(subnetMap.values())
        .sort((a, b) => b.totalHits - a.totalHits)
        .slice(0, 10)
        .map(s => ({
          subnet: s.subnet,
          country: s.country,
          unique_ips: s.uniqueIps,
          total_hits: s.totalHits,
          top_reason: s.topReason,
          top_reason_label: antibotTelemetry.REASON_LABELS[s.topReason] || s.topReason,
          last_seen: s.lastSeen,
        }));

      // Challenge pass rate — estimates the fraction of challenged visitors who proved human.
      // Passes / (Passes + Challenges issued) gives a proxy for the false-positive rate:
      // a high rate means many real humans are being challenged; a low rate means most
      // challenged visitors were bots. Silent failures (humans who gave up) are not captured.
      const fpRow = await db.get(
        `SELECT
           SUM(CASE WHEN reason = 'js-challenge-pass' THEN hit_count ELSE 0 END) AS passes,
           SUM(CASE WHEN reason = 'js-challenge'      THEN hit_count ELSE 0 END) AS challenges
         FROM bot_events
         WHERE created_at >= ? AND created_at <= ? ${ownerScopeEvents.clause} ${siteFilter.clause}`,
        [timeWin.fromIso, timeWin.toIso, ...ownerScopeEvents.params, ...siteFilter.params]
      );
      const fpPasses     = Number(fpRow?.passes)     || 0;
      const fpChallenges = Number(fpRow?.challenges) || 0;
      const challengePassRate = (fpPasses + fpChallenges) > 0
        ? Math.round((fpPasses / (fpPasses + fpChallenges)) * 1000) / 10
        : null;

      // Active rule counts
      const nowIso = new Date().toISOString();
      const ruleScope = scopeSqlClause(req, 'owner_id');
      const ruleCounts = await db.get(
        `SELECT
           COUNT(CASE WHEN rule_type = 'allow' AND (expires_at IS NULL OR expires_at > ?) THEN 1 END) AS allow_cnt,
           COUNT(CASE WHEN rule_type = 'block' AND (expires_at IS NULL OR expires_at > ?) THEN 1 END) AS block_cnt
         FROM antibot_rules WHERE 1=1 ${ruleScope.clause} ${siteFilter.clause}`,
        [nowIso, nowIso, ...ruleScope.params, ...siteFilter.params]
      );

      const retentionDays = await antibotTelemetry.getRetentionDays();

      return {
        window: timeWin,
        kpis: {
          requests_seen: requestsSeen,
          allowed,
          challenged,
          blocked,
          rate_limited: rateLimited,
          total_blocked: totalBlocked,
          block_rate: blockRate,
          active_allow_rules: Number(ruleCounts?.allow_cnt) || 0,
          active_block_rules: Number(ruleCounts?.block_cnt) || 0,
          challenge_pass_rate: challengePassRate,
        },
        series: Array.from(seriesMap.values()).sort((a, b) => String(a.bucket).localeCompare(String(b.bucket))),
        reasons,
        sources,
        countries: (countryRows || []).map(c => ({ country: c.country, hits: Number(c.hits) || 0 })),
        top_offenders: topOffenders,
        top_subnets: topSubnets,
        settings: {
          retention_days: retentionDays,
          spike_threshold: { blocks_5m: 50, block_rate_pct: 60, ip_blocks_2m: 30 },
        },
      };
    });

    return res.json(payload);
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[antibot] overview error:', err.message);
    return res.status(code).json({ error: err.message });
  }
});

// ─── GET /api/antibot/events ──────────────────────────────────────────────────
router.get('/events', async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const timeWin = resolveTimeWindow(req.query);
    const ownerScope = scopeSqlClause(req, 'e.owner_id');
    const siteFilter = await resolveWebsiteFilter(req, req.query.website_id, 'e.');

    const { whereSql, params } = buildEventsWhereClause(req.query, ownerScope, siteFilter, timeWin, 'e');

    const sortMap = {
      created_at: 'e.created_at',
      hit_count: 'e.hit_count',
      ip_address: 'e.ip_address',
      action: 'e.action',
      reason: 'e.reason',
    };
    const sortCol = sortMap[String(req.query.sort || 'created_at')] || 'e.created_at';
    const dir = String(req.query.dir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.max(5, Math.min(100, parseInt(req.query.limit, 10) || 25));
    const offset = (page - 1) * limit;

    const countRow = await db.get(
      `SELECT COUNT(*) AS total FROM bot_events e WHERE ${whereSql}`,
      params
    );
    const total = Number(countRow?.total) || 0;

    const rows = await db.all(
      `SELECT e.*, w.name AS website_name, w.demo_slug AS website_slug
       FROM bot_events e
       LEFT JOIN websites w ON w.id = e.website_id
       WHERE ${whereSql}
       ORDER BY ${sortCol} ${dir}, e.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return res.json({
      events: (rows || []).map(r => ({
        ...r,
        reason_label: antibotTelemetry.REASON_LABELS[r.reason] || r.reason,
        subnet24: subnet24ForIp(r.ip_address),
      })),
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[antibot] events error:', err.message);
    return res.status(code).json({ error: err.message });
  }
});

// ─── GET /api/antibot/events/:id ──────────────────────────────────────────────
router.get('/events/:id', async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const row = await db.get(
      `SELECT e.*, w.name AS website_name, w.demo_slug AS website_slug
       FROM bot_events e
       LEFT JOIN websites w ON w.id = e.website_id
       WHERE e.id = ?`,
      [req.params.id]
    );
    if (!row) return res.status(404).json({ error: 'Event not found' });

    if (req.effectiveUserId != null && Number(row.owner_id) !== Number(req.effectiveUserId)) {
      return res.status(403).json({ error: 'You do not have access to this event' });
    }

    const ownerScope = scopeSqlClause(req, 'e.owner_id');
    const recentIpEvents = await db.all(
      `SELECT e.*, w.name AS website_name
       FROM bot_events e
       LEFT JOIN websites w ON w.id = e.website_id
       WHERE e.ip_address = ? ${ownerScope.clause}
       ORDER BY e.created_at DESC LIMIT 20`,
      [row.ip_address, ...ownerScope.params]
    );

    // Matching active rules in scope
    const ruleScope = scopeSqlClause(req, 'owner_id');
    const rawRules = await db.all(
      `SELECT * FROM antibot_rules WHERE 1=1 ${ruleScope.clause} ORDER BY created_at DESC`,
      ruleScope.params
    );
    const nowMs = Date.now();
    const matchingRules = (rawRules || []).filter(r => {
      if (r.expires_at && Date.parse(r.expires_at) <= nowMs) return false;
      const parsed = parseRuleTarget(r.target);
      return parsed && ipMatchesTarget(row.ip_address, parsed);
    });

    // Matching recent sessions in scope for correlation
    const sessOwnerScope = scopeSqlClause(req, 'w.owner_id');
    let matchingSessions = [];
    try {
      matchingSessions = await db.all(
        `SELECT s.id, s.website_id, w.name AS website_name, s.current_page, s.country, s.city,
                s.started_at, s.last_activity, s.is_active
         FROM sessions s
         LEFT JOIN websites w ON w.id = s.website_id
         WHERE s.ip_address = ? ${sessOwnerScope.clause}
         ORDER BY s.last_activity DESC LIMIT 10`,
        [row.ip_address, ...sessOwnerScope.params]
      );
    } catch {}

    let parsedSignals = {};
    try {
      parsedSignals = typeof row.signals === 'string' ? JSON.parse(row.signals || '{}') : (row.signals || {});
    } catch {}

    return res.json({
      event: {
        ...row,
        signals_parsed: parsedSignals,
        reason_label: antibotTelemetry.REASON_LABELS[row.reason] || row.reason,
        subnet24: subnet24ForIp(row.ip_address),
      },
      recent_ip_events: (recentIpEvents || []).map(r => ({
        ...r,
        reason_label: antibotTelemetry.REASON_LABELS[r.reason] || r.reason,
      })),
      matching_rules: matchingRules,
      matching_sessions: matchingSessions,
    });
  } catch (err) {
    console.error('[antibot] event detail error:', err.message);
    return res.status(500).json({ error: 'Failed to load event details' });
  }
});

// ─── GET /api/antibot/export.csv ──────────────────────────────────────────────
router.get('/export.csv', async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const timeWin = resolveTimeWindow(req.query);
    const ownerScope = scopeSqlClause(req, 'e.owner_id');
    const siteFilter = await resolveWebsiteFilter(req, req.query.website_id, 'e.');
    const { whereSql, params } = buildEventsWhereClause(req.query, ownerScope, siteFilter, timeWin, 'e');

    const rows = await db.all(
      `SELECT e.created_at, e.request_id, e.action, e.reason, e.source, e.ip_address,
              e.country, e.city, w.name AS website_name, e.host, e.path, e.hit_count, e.user_agent
       FROM bot_events e
       LEFT JOIN websites w ON w.id = e.website_id
       WHERE ${whereSql}
       ORDER BY e.created_at DESC LIMIT 5000`,
      params
    );

    const headers = [
      'Timestamp', 'Request ID', 'Action', 'Reason', 'Source Gate',
      'IP Address', 'Subnet', 'Country', 'City', 'Website', 'Host', 'Path', 'Hit Count', 'User Agent',
    ];
    const lines = [headers.map(_csvCell).join(',')];
    for (const r of rows || []) {
      lines.push([
        r.created_at,
        r.request_id,
        r.action,
        antibotTelemetry.REASON_LABELS[r.reason] || r.reason,
        r.source,
        r.ip_address,
        subnet24ForIp(r.ip_address),
        r.country,
        r.city,
        r.website_name || '',
        r.host || '',
        r.path || '',
        r.hit_count || 1,
        r.user_agent || '',
      ].map(_csvCell).join(','));
    }

    const day = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="antibot-events-${day}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(lines.join('\r\n'));
  } catch (err) {
    const code = err.status || 500;
    return res.status(code).json({ error: err.message });
  }
});

// ─── GET /api/antibot/rules ───────────────────────────────────────────────────
router.get('/rules', async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const ownerScope = scopeSqlClause(req, 'r.owner_id');
    const siteFilter = await resolveWebsiteFilter(req, req.query.website_id, 'r.');

    const where = [`1=1 ${ownerScope.clause}`, `1=1 ${siteFilter.clause}`];
    const params = [...ownerScope.params, ...siteFilter.params];

    if (req.query.rule_type && ['allow', 'block'].includes(req.query.rule_type)) {
      where.push('r.rule_type = ?');
      params.push(req.query.rule_type);
    }
    if (req.query.q && String(req.query.q).trim()) {
      const like = `%${String(req.query.q).trim().toLowerCase()}%`;
      where.push('(LOWER(r.target) LIKE ? OR LOWER(r.reason) LIKE ? OR LOWER(r.created_by_username) LIKE ?)');
      params.push(like, like, like);
    }

    const rows = await db.all(
      `SELECT r.*, w.name AS website_name
       FROM antibot_rules r
       LEFT JOIN websites w ON w.id = r.website_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.created_at DESC`,
      params
    );

    const nowMs = Date.now();
    const includeExpired = String(req.query.include_expired || '') === '1' || String(req.query.include_expired || '') === 'true';

    const mapped = (rows || []).map(r => {
      const expMs = r.expires_at ? Date.parse(r.expires_at) : null;
      const isExpired = expMs !== null && Number.isFinite(expMs) && expMs <= nowMs;
      return { ...r, is_expired: isExpired };
    }).filter(r => includeExpired || !r.is_expired);

    return res.json({ rules: mapped });
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[antibot] rules list error:', err.message);
    return res.status(code).json({ error: err.message });
  }
});

// ─── POST /api/antibot/rules ──────────────────────────────────────────────────
router.post('/rules', requireAction('antibot', 'create'), async (req, res) => {
  try {
    await antibotTelemetry.ensureAntibotSchema();
    const db = getAdapter();
    const { rule_type, target, reason, duration, website_id } = req.body || {};

    if (!['allow', 'block'].includes(rule_type)) {
      return res.status(400).json({ error: 'rule_type must be "allow" or "block"' });
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      return res.status(400).json({ error: 'Reason is required for audit compliance' });
    }

    const validTarget = validateIpOrCidr(target);
    if (!validTarget.ok) {
      return res.status(400).json({ error: validTarget.error });
    }

    let ownerId = req.effectiveUserId != null ? Number(req.effectiveUserId) : Number(req.user.id);
    let scopedSiteId = null;
    if (website_id !== undefined && website_id !== null && website_id !== '' && website_id !== 'all') {
      const check = await resolveWebsiteFilter(req, website_id, '');
      scopedSiteId = check.websiteId;
      const siteOwnerId = await resolveSiteOwnerId(db, scopedSiteId);
      if (siteOwnerId != null) {
        ownerId = siteOwnerId;
      }
    }

    const expiresAt = _computeExpiryIso(duration || '24h');
    const createdAt = new Date().toISOString();

    const dupSql = scopedSiteId == null
      ? `SELECT id FROM antibot_rules WHERE owner_id = ? AND rule_type = ? AND target = ? AND website_id IS NULL`
      : `SELECT id FROM antibot_rules WHERE owner_id = ? AND rule_type = ? AND target = ? AND website_id = ?`;
    const dupParams = scopedSiteId == null
      ? [ownerId, rule_type, validTarget.canonical]
      : [ownerId, rule_type, validTarget.canonical, scopedSiteId];
    const dup = await db.get(dupSql, dupParams);
    if (dup) {
      await db.run(
        `UPDATE antibot_rules SET reason = ?, expires_at = ?, created_by = ?, created_by_username = ? WHERE id = ?`,
        [cleanReason.slice(0, 300), expiresAt, req.user.id, req.user.username || '', dup.id]
      );
      await writeAudit(req, `Updated Anti-Bot ${rule_type} rule: ${validTarget.canonical}`, 'security', {
        rule_id: dup.id,
        rule_type,
        target: validTarget.canonical,
        website_id: scopedSiteId,
        duration: duration || '24h',
        expires_at: expiresAt,
        reason: cleanReason,
      });
      await antibotTelemetry.refreshRulesCache(true);
      antibotTelemetry.invalidateReadCache();
      const updated = await db.get('SELECT * FROM antibot_rules WHERE id = ?', [dup.id]);
      return res.json({ success: true, id: dup.id, updated: true, rule: updated });
    }

    const insertRes = await db.run(
      `INSERT INTO antibot_rules
        (owner_id, website_id, rule_type, target, reason, expires_at, hit_count, created_by, created_by_username, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [ownerId, scopedSiteId, rule_type, validTarget.canonical, cleanReason.slice(0, 300), expiresAt, req.user.id, req.user.username || '', createdAt]
    );

    await writeAudit(req, `Added Anti-Bot ${rule_type} rule: ${validTarget.canonical}`, 'security', {
      rule_id: insertRes.lastInsertRowid,
      rule_type,
      target: validTarget.canonical,
      website_id: scopedSiteId,
      duration: duration || '24h',
      expires_at: expiresAt,
      reason: cleanReason,
    });

    await antibotTelemetry.refreshRulesCache(true);
    antibotTelemetry.invalidateReadCache();
    const created = await db.get('SELECT * FROM antibot_rules WHERE id = ?', [insertRes.lastInsertRowid]);
    return res.json({ success: true, id: insertRes.lastInsertRowid, rule: created });
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[antibot] create rule error:', err.message);
    return res.status(code).json({ error: err.message });
  }
});

// ─── PUT /api/antibot/rules/:id ───────────────────────────────────────────────
router.put(
  '/rules/:id',
  requireAction('antibot', 'edit'),
  requireOwnedResource('antibot_rules', 'param:id'),
  async (req, res) => {
    try {
      const db = getAdapter();
      const existing = await db.get('SELECT * FROM antibot_rules WHERE id = ?', [req.params.id]);
      if (!existing) return res.status(404).json({ error: 'Rule not found' });

      const { rule_type, reason, duration } = req.body || {};
      const nextType = rule_type && ['allow', 'block'].includes(rule_type) ? rule_type : existing.rule_type;
      const nextReason = reason !== undefined ? String(reason).trim() : existing.reason;
      if (!nextReason) return res.status(400).json({ error: 'Reason cannot be empty' });

      const nextExpiry = duration !== undefined ? _computeExpiryIso(duration) : existing.expires_at;

      await db.run(
        `UPDATE antibot_rules SET rule_type = ?, reason = ?, expires_at = ? WHERE id = ?`,
        [nextType, nextReason.slice(0, 300), nextExpiry, existing.id]
      );

      await writeAudit(req, `Edited Anti-Bot ${nextType} rule: ${existing.target}`, 'security', {
        rule_id: existing.id,
        rule_type: nextType,
        target: existing.target,
        duration: duration || 'unchanged',
        expires_at: nextExpiry,
        reason: nextReason,
      });

      await antibotTelemetry.refreshRulesCache(true);
      antibotTelemetry.invalidateReadCache();
      const row = await db.get('SELECT * FROM antibot_rules WHERE id = ?', [existing.id]);
      return res.json({ success: true, rule: row });
    } catch (err) {
      console.error('[antibot] update rule error:', err.message);
      return res.status(500).json({ error: 'Failed to update rule' });
    }
  }
);

// ─── DELETE /api/antibot/rules/:id ────────────────────────────────────────────
router.delete(
  '/rules/:id',
  requireAction('antibot', 'delete'),
  requireOwnedResource('antibot_rules', 'param:id'),
  async (req, res) => {
    try {
      const db = getAdapter();
      const existing = await db.get('SELECT * FROM antibot_rules WHERE id = ?', [req.params.id]);
      if (!existing) return res.status(404).json({ error: 'Rule not found' });

      await db.run('DELETE FROM antibot_rules WHERE id = ?', [existing.id]);
      await writeAudit(req, `Removed Anti-Bot ${existing.rule_type} rule: ${existing.target}`, 'security', {
        rule_id: existing.id,
        rule_type: existing.rule_type,
        target: existing.target,
        reason: req.body?.reason || 'Removed via Anti-Bot Dashboard',
      });

      await antibotTelemetry.refreshRulesCache(true);
      antibotTelemetry.invalidateReadCache();
      return res.json({ success: true, message: 'Rule removed' });
    } catch (err) {
      console.error('[antibot] delete rule error:', err.message);
      return res.status(500).json({ error: 'Failed to delete rule' });
    }
  }
);

// ─── POST /api/antibot/rate-limit/reset ───────────────────────────────────────
router.post('/rate-limit/reset', requireAction('antibot', 'reset'), async (req, res) => {
  try {
    const { ip_address, reason, website_id } = req.body || {};
    const cleanIp = normalizeIp(ip_address);
    if (!cleanIp) {
      return res.status(400).json({ error: 'Valid IPv4 or IPv6 address is required' });
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      return res.status(400).json({ error: 'Reason is required to reset a rate-limit counter' });
    }

    const db = getAdapter();
    let scopedSiteId = null;
    if (website_id && website_id !== 'all') {
      const check = await resolveWebsiteFilter(req, website_id, '');
      scopedSiteId = check.websiteId;
    }

    let ownerId = req.effectiveUserId != null ? Number(req.effectiveUserId) : null;
    if (scopedSiteId != null) {
      ownerId = await resolveSiteOwnerId(db, scopedSiteId);
    }
    antibotTelemetry.resetRateLimitForIp(cleanIp, { ownerId, websiteId: scopedSiteId });

    await writeAudit(req, `Reset Anti-Bot rate limit for ${cleanIp}`, 'security', {
      ip_address: cleanIp,
      website_id: scopedSiteId,
      reason: cleanReason,
    });

    return res.json({
      success: true,
      ip_address: cleanIp,
      message: `Rate-limit counter cleared for ${cleanIp} (local panel + queued for VPS sidecars)`,
    });
  } catch (err) {
    const code = err.status || 500;
    return res.status(code).json({ error: err.message });
  }
});

// ─── God-Only Retention Settings & Manual Purge ───────────────────────────────
router.put('/settings', requireGod, async (req, res) => {
  try {
    const retentionDays = await antibotTelemetry.setRetentionDays(req.body?.retention_days);
    await writeAudit(req, `Updated Anti-Bot telemetry retention to ${retentionDays} days`, 'settings', { retention_days: retentionDays });
    return res.json({ success: true, retention_days: retentionDays });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/purge', requireGod, async (req, res) => {
  try {
    const out = await antibotTelemetry.purgeOldData(req.body?.retention_days ?? null);
    await writeAudit(req, 'Ran manual Anti-Bot telemetry purge', 'settings', out);
    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
