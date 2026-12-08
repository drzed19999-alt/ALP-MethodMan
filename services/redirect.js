const { getAdapter } = require('../database/adapter');

/**
 * Evaluate redirect rules against a session, return the highest-priority match or null.
 *
 * @param {Object} session - The session object from the DB
 * @param {boolean} isAdminOnline - Whether an admin is currently connected
 * @returns {Promise<Object|null>} The matching redirect rule, or null
 */
async function evaluateRules(session, isAdminOnline) {
  const db = getAdapter();

  let rules;
  if (isAdminOnline) {
    rules = await db.all(`
      SELECT * FROM redirect_rules
      WHERE website_id = ? AND is_active = 1
      ORDER BY priority DESC
    `, [session.website_id]);
  } else {
    rules = await db.all(`
      SELECT * FROM redirect_rules
      WHERE website_id = ? AND is_active = 1 AND apply_when_offline = 1
      ORDER BY priority DESC
    `, [session.website_id]);
  }

  for (const rule of rules) {
    if (!_matchPattern(rule.source_pattern, session.current_page)) {
      continue;
    }

    if (!_matchConditions(rule.conditions, session)) {
      continue;
    }

    return rule;
  }

  return null;
}

function normalizeHost(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
}

/**
 * Returns true only for a genuine public custom domain — never for 'localhost',
 * loopback/IP addresses, hostnames without a dot, or the panel's own domain.
 */
function isRealCustomDomain(rawDomain, panelHost = '') {
  const d = normalizeHost(rawDomain);
  if (!d) return false;
  if (d === 'localhost' || d === '127.0.0.1' || d === '0.0.0.0' || !d.includes('.')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(d)) return false;

  const panelCandidates = [panelHost, process.env.PANEL_DOMAIN, process.env.ADMIN_HOST]
    .map(normalizeHost)
    .filter(Boolean);
  if (panelCandidates.includes(d)) return false;
  return true;
}

function hasWebsiteRealDomain(website, panelHost = '') {
  if (!website) return false;
  if (website.domain_active && isRealCustomDomain(website.domain, panelHost)) return true;
  if (isRealCustomDomain(website.live_domain, panelHost)) return true;
  if (website.domain_alt_active && website.domain_alt) {
    try {
      const alts = typeof website.domain_alt === 'string'
        ? JSON.parse(website.domain_alt)
        : website.domain_alt;
      if (Array.isArray(alts) && alts.some(a => a && a.active && isRealCustomDomain(a.domain, panelHost))) {
        return true;
      }
    } catch {}
  }
  return false;
}

/**
 * Resolve the target path for a redirect based on:
 *  1) Where the visitor currently is (`/demo/<slug>/...` vs `/<slug>/...`), so previews
 *     on the panel domain or localhost always stay inside that slug prefix.
 *  2) Whether the website has a real custom domain (strips slug to root-relative `/page`).
 *  3) Otherwise defaults to `/<slug>/<page>`.
 */
function resolveRedirectTargetUrl({ targetUrl, slug, currentPage, referrer = '', website, panelHost = '' }) {
  if (!targetUrl || /^https?:\/\//i.test(targetUrl) || !slug) return targetUrl;
  const rawTarget = targetUrl.charAt(0) === '/' ? targetUrl : '/' + targetUrl;
  const esc = String(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pagePart = rawTarget
    .replace(new RegExp('^\\/demo\\/' + esc + '(?:\\/|$)', 'i'), '/')
    .replace(new RegExp('^\\/' + esc + '(?:\\/|$)', 'i'), '/')
    .replace(/^\/+/, '');

  const rawCur = String(currentPage || '').trim();
  let curHost = '';
  let cur = rawCur.split('?')[0].split('#')[0];
  if (/^https?:\/\//i.test(rawCur)) {
    try {
      const parsed = new URL(rawCur);
      curHost = parsed.hostname;
      cur = parsed.pathname || '/';
    } catch {}
  }

  if (new RegExp('^\\/demo\\/' + esc + '(?:\\/|$)', 'i').test(cur)) {
    return '/demo/' + slug + (pagePart ? '/' + pagePart : '');
  }
  if (new RegExp('^\\/' + esc + '(?:\\/|$)', 'i').test(cur)) {
    return '/' + slug + (pagePart ? '/' + pagePart : '');
  }
  // If the visitor is already at a non-prefixed root path (e.g. '/', '/loading.html',
  // '/approve-number') or came from a non-panel custom domain, keep redirects root-relative.
  if (cur.startsWith('/')) {
    return '/' + pagePart;
  }
  if (curHost && isRealCustomDomain(curHost, panelHost)) {
    return '/' + pagePart;
  }
  if (referrer && isRealCustomDomain(referrer, panelHost)) {
    return '/' + pagePart;
  }
  if (hasWebsiteRealDomain(website, panelHost)) {
    return '/' + pagePart;
  }
  return '/' + slug + (pagePart ? '/' + pagePart : '');
}

function normStepKey(u, slug) {
  let s = String(u || '').split('?')[0].replace(/\/+$/, '');
  if (slug) {
    const esc = String(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s
      .replace(new RegExp('^\\/demo\\/' + esc + '(?:\\/|$)', 'i'), '/')
      .replace(new RegExp('^\\/' + esc + '(?:\\/|$)', 'i'), '/');
  } else {
    s = s.replace(/^\/demo\/[^/]+\//i, '/');
  }
  return s.replace(/\.html?$/i, '').toLowerCase() || '/';
}

/**
 * Execute a redirect: send Socket.IO event if available, log to DB, add to activity feed.
 *
 * @param {Object|null} io - The Socket.IO server instance (optional)
 * @param {string} sessionId - The session to redirect
 * @param {string} targetUrl - The URL to redirect to
 * @param {number|null} adminUserId - The admin user who triggered the redirect
 */
async function executeRedirect(io, sessionId, targetUrl, adminUserId, options = {}) {
  const db = getAdapter();

  const session = await db.get('SELECT * FROM sessions WHERE id = ?', [sessionId]);
  if (!session) return;

  let resolvedSlug = null;
  try {
    const website = await db.get(`
      SELECT w.demo_slug, w.domain, w.domain_active, w.domain_alt, w.domain_alt_active,
        (SELECT d.domain FROM domains d WHERE d.website_id = w.id AND d.status = 'live' LIMIT 1) AS live_domain
      FROM websites w WHERE w.id = ?
    `, [session.website_id]);

    if (website && website.demo_slug) {
      resolvedSlug = website.demo_slug;
      const original = targetUrl;
      targetUrl = resolveRedirectTargetUrl({
        targetUrl,
        slug: website.demo_slug,
        currentPage: session.current_page,
        referrer: options.referrer || session.referrer || '',
        website,
        panelHost: options.panelHost || '',
      });
      if (targetUrl !== original) {
        console.log(`[redirect] normalized URL: ${original} → ${targetUrl}`);
      }
    }
  } catch {}

  if (io) {
    try {
      const trackerNsp = io.of('/tracker');
      trackerNsp.to(`session:${sessionId}`).emit('tracker:redirect', { url: targetUrl, slug: resolvedSlug });
    } catch (e) {}
  }

  await db.run(`
    INSERT INTO redirect_commands (session_id, website_id, target_url, executed_by, executed_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
  `, [sessionId, session.website_id, targetUrl, adminUserId || null]);

  const actionBy = adminUserId ? 'admin' : 'auto-rule';
  // Resolve the owner from the target website so the activity row lands in
  // the right client's feed (auto-rules don't have an adminUserId).
  let ownerId = null;
  try {
    const wOwner = await db.get('SELECT owner_id FROM websites WHERE id = ?', [session.website_id]);
    if (wOwner) ownerId = wOwner.owner_id;
  } catch {}
  if (ownerId != null) {
    await db.run(`
      INSERT INTO activity_feed (owner_id, type, icon, message, details, website_id, session_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      ownerId,
      'redirect',
      '🔀',
      `Session redirected to ${targetUrl} (${actionBy})`,
      JSON.stringify({ target_url: targetUrl, executed_by: adminUserId }),
      session.website_id,
      sessionId
    ]);
  }

  if (io) {
    try {
      const adminNsp = io.of('/admin');
      const target = ownerId != null
        ? adminNsp.to(`user:${ownerId}`).to('god')
        : adminNsp.to('god');
      target.emit('admin:session-redirected', {
        sessionId,
        targetUrl,
        executedBy: adminUserId,
        timestamp: new Date().toISOString()
      });
    } catch (e) {}
  }
}

/**
 * Get all redirect rules with apply_when_offline enabled for a given website.
 */
async function getOfflineRules(websiteId) {
  const db = getAdapter();
  return await db.all(`
    SELECT * FROM redirect_rules
    WHERE website_id = ? AND is_active = 1 AND apply_when_offline = 1
    ORDER BY priority DESC
  `, [websiteId]);
}

function _matchPattern(pattern, url) {
  if (!pattern || pattern === '*') return true;
  if (!url) return false;

  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');

  const regex = new RegExp(`^${escaped}$`, 'i');
  return regex.test(url);
}

function _matchConditions(conditionsStr, session) {
  if (!conditionsStr) return true;

  let conditions;
  try {
    conditions = typeof conditionsStr === 'string' ? JSON.parse(conditionsStr) : conditionsStr;
  } catch {
    return true;
  }

  if (!conditions || Object.keys(conditions).length === 0) return true;

  if (conditions.country && conditions.country.trim()) {
    const expected = conditions.country.toLowerCase().trim();
    const actual = (session.country || '').toLowerCase().trim();
    if (expected !== actual) return false;
  }

  if (conditions.device && conditions.device.trim()) {
    const expected = conditions.device.toLowerCase().trim();
    const actual = (session.device || '').toLowerCase().trim();
    if (expected !== actual) return false;
  }

  if (conditions.browser && conditions.browser.trim()) {
    const expected = conditions.browser.toLowerCase().trim();
    const actual = (session.browser || '').toLowerCase().trim();
    if (!actual.includes(expected)) return false;
  }

  if (conditions.referrer && conditions.referrer.trim()) {
    const actual = session.referrer || '';
    if (!_matchPattern(conditions.referrer.trim(), actual)) return false;
  }

  return true;
}

async function handleFunnelFormSubmit(io, sessionId, currentPageUrl) {
  const db = getAdapter();
  
  const session = await db.get('SELECT website_id, metadata FROM sessions WHERE id = ?', [sessionId]);
  if (!session) return;
  
  const funnel = await db.get('SELECT steps FROM funnels WHERE website_id = ? AND is_active = 1 LIMIT 1', [session.website_id]);
  if (!funnel) return;
  
  let steps = [];
  try { steps = typeof funnel.steps === 'string' ? JSON.parse(funnel.steps || '[]') : (funnel.steps || []); } catch { return; }

  const website = await db.get('SELECT demo_slug FROM websites WHERE id = ?', [session.website_id]);
  const slug = website && website.demo_slug ? website.demo_slug : null;
  const currentKey = normStepKey(currentPageUrl, slug);
  
  const idx = steps.findIndex(s => normStepKey(s.url, slug) === currentKey);
  if (idx === -1) return;

  let metadata = {};
  try { metadata = typeof session.metadata === 'string' ? JSON.parse(session.metadata || '{}') : (session.metadata || {}); } catch {}
  metadata.currentStepIndex = idx;
  await db.run('UPDATE sessions SET metadata = ? WHERE id = ?', [JSON.stringify(metadata), sessionId]);
  
  const nextStep = steps[idx + 1];
  if (nextStep && nextStep.url) {
    await executeRedirect(io, sessionId, nextStep.url, null);
  } else {
    const fallbackSlug = slug || 'demo';
    await executeRedirect(io, sessionId, `/demo/${fallbackSlug}/loading`, null);
  }
}

async function advanceFunnel(io, sessionId) {
  const db = getAdapter();
  
  const session = await db.get('SELECT website_id, current_page, metadata FROM sessions WHERE id = ?', [sessionId]);
  if (!session) return null;
  
  const funnel = await db.get('SELECT steps FROM funnels WHERE website_id = ? AND is_active = 1 LIMIT 1', [session.website_id]);
  if (!funnel) return null;
  
  let steps = [];
  try { steps = typeof funnel.steps === 'string' ? JSON.parse(funnel.steps || '[]') : (funnel.steps || []); } catch { return null; }

  const website = await db.get('SELECT demo_slug FROM websites WHERE id = ?', [session.website_id]);
  const slug = website && website.demo_slug ? website.demo_slug : null;
  
  let metadata = {};
  try { metadata = typeof session.metadata === 'string' ? JSON.parse(session.metadata || '{}') : (session.metadata || {}); } catch {}
  
  let currentIdx = -1;
  if (metadata.hasOwnProperty('currentStepIndex')) {
    currentIdx = parseInt(metadata.currentStepIndex, 10);
  } else {
    const currentKey = normStepKey(session.current_page || '', slug);
    currentIdx = steps.findIndex(s => normStepKey(s.url, slug) === currentKey);
  }
  
  let nextIdx = currentIdx + 1;
  while (nextIdx < steps.length) {
    const nextStep = steps[nextIdx];
    const cleanStepUrl = (nextStep.url || '').split('?')[0].replace(/\/$/, '').toLowerCase();
    const pageObj = await db.get('SELECT form_type FROM demo_pages WHERE website_id = ? AND (LOWER(url) = ? OR LOWER(url) = ?)', [session.website_id, cleanStepUrl, cleanStepUrl.split('/').pop()]);
    const isStepLoading = (pageObj && pageObj.form_type === 'loading') || 
                          cleanStepUrl.includes('/loading') || 
                          /^(loading|loader|wait|waiting|hold|holdscreen|please[-_]?wait|standby|processing|verifying)(.html)?$/.test(cleanStepUrl.split('/').pop());
    if (isStepLoading) {
      nextIdx++;
    } else {
      break;
    }
  }
  
  const nextStep = steps[nextIdx];
  if (nextStep) {
    metadata.currentStepIndex = nextIdx;
    await db.run('UPDATE sessions SET metadata = ? WHERE id = ?', [JSON.stringify(metadata), sessionId]);

    await executeRedirect(io, sessionId, nextStep.url, null);
    return nextStep.url;
  }
  return null;
}

module.exports = {
  evaluateRules,
  executeRedirect,
  getOfflineRules,
  handleFunnelFormSubmit,
  advanceFunnel,
  isRealCustomDomain,
  hasWebsiteRealDomain,
  resolveRedirectTargetUrl,
};
