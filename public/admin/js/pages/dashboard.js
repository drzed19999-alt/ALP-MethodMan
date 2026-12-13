/**
 * ALP - Command Center
 * Live ops dashboard: sessions, servers, alerts, captures, funnel, geo, deploys.
 */
const DashboardPage = (() => {
  let refreshTimer = null;
  let vpsTimer = null;
  let abPulseRefreshTimer = null;
  let currentRange = 'today';
  let socketHandlers = [];
  let lastSessionsChartData = [];
  let lastAntibotCounts = { seen: 0, blocked: 0, challenged: 0, allowed: 0 };
  let themeChangeHandler = null;

  const COUNTRY_FLAG = (cc) => {
    if (!cc || cc.length !== 2) return '🌐';
    const base = 127397;
    return String.fromCodePoint(...cc.toUpperCase().split('').map(c => c.charCodeAt(0) + base));
  };

  function parseDate(dateStr) {
    if (!dateStr) return new Date();
    if (typeof dateStr === 'string' && !dateStr.includes('T') && !dateStr.includes('Z') && !dateStr.includes('+')) {
      return new Date(dateStr.trim().replace(' ', 'T') + 'Z');
    }
    return new Date(dateStr);
  }

  function timeAgo(dateStr) {
    const now = Date.now();
    const then = parseDate(dateStr).getTime();
    const diff = Math.max(0, now - then);
    const s = Math.floor(diff / 1000);
    if (s < 5) return 'just now';
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    return `${d}d ago`;
  }

  function formatDuration(ms) {
    if (!ms || ms < 1000) return '0s';
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }

  function sessionDurationMs(s) {
    if (!s) return 0;
    const start = parseDate(s.started_at || s.created_at).getTime();
    const end = parseDate(s.last_activity || s.started_at || s.created_at).getTime();
    return Math.max(0, end - start);
  }

  function animateCounter(el, target, suffix = '') {
    if (!el) return;
    const duration = 900;
    const start = parseInt(String(el.textContent).replace(/[^0-9-]/g, ''), 10) || 0;
    const diff = target - start;
    if (diff === 0) { el.textContent = target.toLocaleString() + suffix; return; }
    const startTime = performance.now();
    function step(now) {
      const elapsed = now - startTime;
      const p = Math.min(elapsed / duration, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      const cur = Math.round(start + diff * ease);
      el.textContent = cur.toLocaleString() + suffix;
      if (p < 1) requestAnimationFrame(step);
      else {
        el.classList.remove('count-bump');
        void el.offsetWidth;
        el.classList.add('count-bump');
      }
    }
    requestAnimationFrame(step);
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
  }

  // --- Render ---
  function render() {
    const user = window.ALPAuth && window.ALPAuth.getUser ? window.ALPAuth.getUser() : null;
    const name = user ? user.username : 'Admin';
    return `
      <div class="dashboard-page">
        <div class="page-header cc-fade-in">
          <div>
            <div class="ph" style="--ph-accent:#D4AF37;--ph-glow:rgba(212,175,55,0.6)">
              <div class="ph-eyebrow"><span class="ph-eyebrow-dot"></span>COMMAND CENTER · LIVE</div>
              <h1 class="ph-title"><span class="ph-title-glyph">⌘</span><span class="ph-title-text">Welcome back, ${escapeHtml(name)}</span></h1>
              <p class="ph-sub">Live ops view: sessions, servers, threats and captures</p>
            </div>
          </div>
          <div class="header-actions">
            <select id="dashboard-range-select" class="range-select">
              <option value="today">Today</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
            <div class="live-indicator"><span class="pulse-dot"></span>Live</div>
          </div>
        </div>

        <!-- Server health strip -->
        <div class="server-strip cc-slide-up" id="server-strip">
          <div class="server-strip-label">Servers</div>
          <div class="server-strip-track" id="server-strip-track">
            <div class="server-strip-empty">Loading…</div>
          </div>
          <a href="#/vps" class="server-strip-more">All servers →</a>
        </div>

        <!-- Stats Grid -->
        <div class="stats-grid">
          ${statCard('stat-active-sessions','Active Sessions','#10b981','#059669', iconUsers())}
          ${statCard('stat-page-views','Page Views','#D4AF37','#B8962E', iconEye('#0a0a0a'))}
          ${statCard('stat-avg-duration','Avg. Duration','#f59e0b','#d97706', iconClock())}
          ${statCard('stat-active-websites','Active Scam Pages','#3b82f6','#2563eb', iconGlobe())}
        </div>

        <!-- Infrastructure -->
        <div class="infra-section cc-slide-up">
          <div class="infra-header"><span class="infra-title">Websites &amp; Infrastructure</span></div>
          <div class="infra-grid">
            ${infraTile('infra-live','#10b981','Live Sites')}
            ${infraTile('infra-offline','#ef4444','Offline')}
            ${infraTile('infra-total','#6366f1','Total Sites')}
            ${infraTile('infra-domains','#D4AF37','Active Domains')}
            ${infraTile('infra-pages','#3b82f6','Demo Pages')}
            ${infraTile('infra-bots','#0088cc','Telegram Bots')}
            ${infraTile('infra-vps','#8b5cf6','Total VPS')}
            ${infraTile('infra-vps-attached','#22d3ee','Attached VPS')}
          </div>
        </div>

        <!-- Alerts + Funnel -->
        <div class="ops-row cc-slide-up">
          <div class="alerts-card">
            <div class="card-header"><h3>Needs Attention</h3><span class="badge" id="alerts-badge">0</span></div>
            <div class="alerts-grid" id="alerts-grid"></div>
          </div>
          <div class="funnel-card">
            <div class="card-header"><h3>Today's Funnel</h3><span class="badge" id="funnel-conv">0%</span></div>
            <div class="funnel-bars" id="funnel-bars"></div>
          </div>
        </div>

        <!-- Anti-Bot Shield Overview -->
        <section class="antibot-section cc-slide-up" id="cc-antibot-section" style="display:none;">
          <div class="cc-ab-hdr">
            <div class="cc-ab-hdr-left">
              <span class="cc-ab-title">🛡️ Anti-Bot Shield</span>
              <span class="badge" id="cc-ab-range-lbl">Today</span>
              <div class="cc-ab-sources" id="cc-ab-sources"></div>
            </div>
            <div class="cc-ab-hdr-right">
              <a href="#/antibot" class="cc-ab-rl-pill" id="cc-ab-rl-pill" style="display:none;">0 rate-limited</a>
              <a href="#/antibot?tab=rules" class="cc-ab-rules-pill" id="cc-ab-rules-link">0 allow · 0 block</a>
              <a href="#/antibot" class="view-all">Full Shield →</a>
            </div>
          </div>

          <div class="cc-ab-kpis">
            ${antibotKpiTile('cc-ab-seen', '#60a5fa', 'Requests Seen')}
            ${antibotKpiTile('cc-ab-blocked', '#ef4444', 'Cloaked / Blocked')}
            ${antibotKpiTile('cc-ab-challenged', '#f59e0b', 'JS Challenged')}
            ${antibotKpiTile('cc-ab-allowed', '#10b981', 'Allowed Passes')}
            ${antibotKpiTile('cc-ab-rate', '#8b5cf6', 'Block Rate', '0%')}
          </div>

          <div class="cc-ab-grid">
            <div class="cc-ab-panel">
              <div class="cc-ab-panel-hdr">
                <h4>Recent Mitigations</h4>
                <a href="#/antibot" class="cc-ab-sub-link">Inspect log →</a>
              </div>
              <div class="cc-ab-recent-list" id="cc-ab-recent-list">
                <div class="empty-state">No bot mitigations recorded in this range</div>
              </div>
            </div>

            <div class="cc-ab-panel">
              <div class="cc-ab-panel-hdr">
                <h4>Top Signals &amp; Threat IPs</h4>
                <a href="#/antibot?tab=rules" class="cc-ab-sub-link">Manage rules →</a>
              </div>
              <div class="cc-ab-intel-split">
                <div class="cc-ab-subblock">
                  <div class="cc-ab-sub-title">Triggered Rules</div>
                  <div class="cc-ab-reasons-list" id="cc-ab-reasons-list">
                    <div class="empty-state cc-ab-empty-sm">No triggers yet</div>
                  </div>
                </div>
                <div class="cc-ab-subblock">
                  <div class="cc-ab-sub-title">Top Offending IPs</div>
                  <div class="cc-ab-offenders-list" id="cc-ab-offenders-list">
                    <div class="empty-state cc-ab-empty-sm">No offending IPs yet</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Charts -->
        <div class="charts-row cc-slide-up">
          <div class="chart-card large">
            <div class="chart-header"><h3>Sessions Over Time</h3></div>
            <div class="chart-body"><canvas id="sessions-chart"></canvas></div>
          </div>
          <div class="chart-card">
            <div class="chart-header"><h3>Top Countries Today</h3></div>
            <div class="chart-body chart-body-geo"><div class="geo-list" id="geo-list"></div></div>
          </div>
        </div>

        <!-- Captures + Deploys -->
        <div class="ops-row cc-slide-up">
          <div class="captures-card">
            <div class="card-header">
              <h3>Recent Captures</h3>
              <a href="#/captured-data" class="view-all">View all →</a>
            </div>
            <div class="captures-list" id="captures-list">
              <div class="empty-state">Waiting for captures…</div>
            </div>
          </div>
          <div class="deploys-card">
            <div class="card-header"><h3>Ops Today</h3><span class="badge" id="deploys-badge">0</span></div>
            <div class="ops-stack" id="ops-stack"></div>
          </div>
        </div>

        <!-- Activity & Sessions -->
        <div class="bottom-row cc-slide-up">
          <div class="activity-card">
            <div class="card-header"><h3>Live Activity</h3><span class="badge" id="activity-count">0 events</span></div>
            <div class="activity-list" id="activity-feed">
              <div class="empty-state" id="activity-empty">No recent activity</div>
            </div>
          </div>
          <div class="sessions-card">
            <div class="card-header"><h3>Recent Sessions</h3><a href="#/sessions" class="view-all">View all →</a></div>
            <div class="sessions-list" id="recent-sessions">
              <div class="empty-state" id="sessions-empty">No recent sessions</div>
            </div>
          </div>
        </div>
      </div>

      ${styles()}
    `;
  }

  function statCard(id, label, c1, c2, icon) {
    return `
      <div class="stat-card">
        <div class="stat-icon" style="background:linear-gradient(135deg, ${c1}, ${c2});">${icon}</div>
        <div class="stat-content">
          <div class="stat-label">${label}</div>
          <div class="stat-value" id="${id}">0</div>
        </div>
      </div>`;
  }
  function infraTile(id, color, label) {
    return `
      <div class="infra-tile">
        <div class="infra-dot" style="background:${color}"></div>
        <div class="infra-tile-value" id="${id}">—</div>
        <div class="infra-tile-label">${label}</div>
      </div>`;
  }
  function antibotKpiTile(id, color, label, initial = '0') {
    return `
      <div class="infra-tile cc-ab-kpi">
        <div class="infra-dot" style="background:${color}"></div>
        <div class="infra-tile-value" id="${id}">${initial}</div>
        <div class="infra-tile-label">${label}</div>
      </div>`;
  }
  function iconUsers()  { return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>`; }
  function iconEye(c)   { return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`; }
  function iconClock()  { return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`; }
  function iconGlobe()  { return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>`; }

  // --- Data loading ---
  async function loadDashboard(silent) {
    try {
      const qs = currentRange ? `?range=${encodeURIComponent(currentRange)}` : '';
      const data = await window.ALPApi._request('GET', `/api/analytics/dashboard${qs}`, null, { silent: !!silent });
      if (!data) return;
      updateStats(data);
      renderAlerts(data);
      renderFunnel(data.funnel || {});
      renderAntibotSection(data.antibot);
      renderCountries(data.topCountries || []);
      renderCaptures(data.recentCaptures || []);
      renderOpsToday(data);
      renderActivityFeed(data.activityFeed || []);
      renderRecentSessions(data.recentSessions || []);
    } catch (err) {
      console.error('[CC] loadDashboard failed:', err);
    }
  }

  async function loadServers(silent) {
    try {
      const data = await window.ALPApi._request('GET', '/api/vps-dashboard/metrics', null, { silent: !!silent });
      renderServerStrip((data && data.vps) || []);
    } catch (err) {
      const track = document.getElementById('server-strip-track');
      if (track) track.innerHTML = `<div class="server-strip-empty">Server metrics unavailable</div>`;
    }
  }

  function updateStats(data) {
    const s = data.stats || {};
    animateCounter(document.getElementById('stat-active-sessions'), s.activeSessions || 0);
    animateCounter(document.getElementById('stat-page-views'),     s.pageViewsToday || 0);
    const dEl = document.getElementById('stat-avg-duration');
    if (dEl) { dEl.textContent = formatDuration(s.avgDuration || 0); dEl.classList.remove('count-bump'); void dEl.offsetWidth; dEl.classList.add('count-bump'); }
    animateCounter(document.getElementById('stat-active-websites'), s.activeWebsites || 0);

    animateCounter(document.getElementById('infra-live'),          s.liveWebsites        || 0);
    animateCounter(document.getElementById('infra-offline'),       s.offlineWebsites     || 0);
    animateCounter(document.getElementById('infra-total'),         s.totalWebsites       || 0);
    animateCounter(document.getElementById('infra-domains'),       s.activeCustomDomains || 0);
    animateCounter(document.getElementById('infra-pages'),         s.totalDemoPages      || 0);
    animateCounter(document.getElementById('infra-bots'),          s.tgBotsCount         || 0);
    animateCounter(document.getElementById('infra-vps'),           s.totalVpses          || 0);
    animateCounter(document.getElementById('infra-vps-attached'),  s.attachedVpses       || 0);

    lastSessionsChartData = data.sessionsChart || [];
    createSessionsChart(lastSessionsChartData);
  }

  // --- Server health strip ---
  function serverHealth(v) {
    if (!v.reachable) return { color: '#ef4444', label: 'DOWN' };
    const cpu = Number(v.cpu_percent) || 0;
    const mem = Number(v.mem_percent) || 0;
    const disk = Number(v.disk_percent) || 0;
    const worst = Math.max(cpu, mem, disk);
    if (worst >= 90) return { color: '#ef4444', label: `${Math.round(worst)}%` };
    if (worst >= 75) return { color: '#f59e0b', label: `${Math.round(worst)}%` };
    return { color: '#10b981', label: 'HEALTHY' };
  }
  function renderServerStrip(vpsList) {
    const track = document.getElementById('server-strip-track');
    if (!track) return;
    if (!vpsList.length) { track.innerHTML = `<div class="server-strip-empty">No servers registered</div>`; return; }
    track.innerHTML = vpsList.map((v, idx) => {
      const h = serverHealth(v);
      const name = escapeHtml(v.label || v.host || 'VPS');
      const cpu = Math.round(Number(v.cpu_percent) || 0);
      const mem = Math.round(Number(v.mem_percent) || 0);
      const disk = Math.round(Number(v.disk_percent) || 0);
      const tip = v.reachable
        ? `${name} · CPU ${cpu}% · MEM ${mem}% · DISK ${disk}%`
        : `${name} · unreachable`;
      return `
        <a href="#/vps" class="server-pill" style="--pill-color:${h.color};animation-delay:${idx * 60}ms;" title="${tip}">
          <span class="server-dot" style="background:${h.color};box-shadow:0 0 8px ${h.color}"></span>
          <span class="server-pill-name">${name}</span>
          <span class="server-pill-badge">${h.label}</span>
        </a>`;
    }).join('');
  }

  // --- Alerts ---
  function renderAlerts(data) {
    const grid = document.getElementById('alerts-grid');
    const badge = document.getElementById('alerts-badge');
    if (!grid) return;
    const s = data.stats || {};
    const items = [
      { label: 'Flagged Domains', value: s.flaggedDomains || 0, color: '#ef4444', link: '#/domains' },
      { label: 'Domains Down',    value: s.downDomains    || 0, color: '#f59e0b', link: '#/domains' },
      { label: 'Sites Offline',   value: s.offlineWebsites|| 0, color: '#94a3b8', link: '#/demo-pages' },
      { label: 'Bots Blocked',    value: s.botsBlockedToday|| 0, color: '#8b5cf6', link: '#/antibot', valueId: 'alert-bots-blocked-value' },
    ];
    const total = items.reduce((n, i) => n + (i.value || 0), 0);
    if (badge) { badge.textContent = String(total); badge.classList.toggle('badge-danger', total > 0); }
    grid.innerHTML = items.map((i, idx) => `
      <a href="${i.link}" class="alert-tile ${i.value > 0 ? 'alert-active' : ''}" style="--tile-color:${i.color};animation-delay:${idx * 60}ms">
        <div class="alert-value" ${i.valueId ? `id="${i.valueId}"` : ''} data-target="${i.value}">${i.value}</div>
        <div class="alert-label">${i.label}</div>
      </a>`).join('');
    // Animate each value
    grid.querySelectorAll('.alert-value').forEach(el => {
      el.textContent = '0';
      animateCounter(el, parseInt(el.dataset.target || '0', 10));
    });
  }

  // --- Funnel ---
  function renderFunnel(f) {
    const container = document.getElementById('funnel-bars');
    const conv = document.getElementById('funnel-conv');
    if (!container) return;
    const visitors = f.visitors || 0;
    const login    = f.reachedLogin || 0;
    const captured = f.captured || 0;
    const exited   = f.reachedExit || 0;
    const max = Math.max(1, visitors, login, captured, exited);
    const stages = [
      { label: 'Visitors',    n: visitors, color: '#3b82f6' },
      { label: 'On Login',    n: login,    color: '#D4AF37' },
      { label: 'Captured',    n: captured, color: '#10b981' },
      { label: 'Reached Exit',n: exited,   color: '#8b5cf6' },
    ];
    container.innerHTML = stages.map((s, i) => {
      const pct = Math.round((s.n / max) * 100);
      return `
        <div class="funnel-row" style="animation-delay:${i * 80}ms">
          <div class="funnel-label">${s.label}</div>
          <div class="funnel-track"><div class="funnel-fill" style="--f-color:${s.color};width:0" data-w="${pct}%"></div></div>
          <div class="funnel-count" data-n="${s.n}">0</div>
        </div>`;
    }).join('');
    requestAnimationFrame(() => {
      container.querySelectorAll('.funnel-fill').forEach(el => { el.style.width = el.dataset.w; });
      container.querySelectorAll('.funnel-count').forEach(el => { animateCounter(el, parseInt(el.dataset.n || '0', 10)); });
    });
    if (conv) {
      const pct = visitors ? Math.round((captured / visitors) * 100) : 0;
      conv.textContent = `${pct}% conv`;
    }
  }

  // --- Top Countries ---
  function renderCountries(rows) {
    const el = document.getElementById('geo-list');
    if (!el) return;
    if (!rows.length) { el.innerHTML = `<div class="empty-state">No visitors today</div>`; return; }
    const max = Math.max(1, ...rows.map(r => r.count));
    el.innerHTML = rows.map((r, i) => `
      <div class="geo-row" style="animation-delay:${i * 60}ms">
        <div class="geo-flag">${COUNTRY_FLAG(r.country)}</div>
        <div class="geo-cc">${escapeHtml(r.country || '??')}</div>
        <div class="geo-bar-wrap"><div class="geo-bar" style="width:0" data-w="${Math.round((r.count / max) * 100)}%"></div></div>
        <div class="geo-count">${r.count.toLocaleString()}</div>
      </div>`).join('');
    requestAnimationFrame(() => {
      el.querySelectorAll('.geo-bar').forEach(bar => { bar.style.width = bar.dataset.w; });
    });
  }

  // --- Recent captures ---
  function renderCaptures(rows) {
    const list = document.getElementById('captures-list');
    if (!list) return;
    if (!rows.length) { list.innerHTML = `<div class="empty-state">Waiting for captures…</div>`; return; }
    list.innerHTML = rows.map((r, i) => {
      const fields = (r.fields || []).slice(0, 4).map(f => `<span class="capture-field">${escapeHtml(f)}</span>`).join('');
      const more = r.fields && r.fields.length > 4 ? `<span class="capture-field">+${r.fields.length - 4}</span>` : '';
      const color = r.website_color || '#D4AF37';
      const site = escapeHtml(r.website_name || 'Unknown');
      const page = escapeHtml(r.page || '');
      return `
        <a href="#/sessions?id=${r.session_id}" class="capture-row" style="animation-delay:${i * 60}ms">
          <div class="capture-dot" style="background:${color};box-shadow:0 0 10px ${color}"></div>
          <div class="capture-content">
            <div class="capture-title">${site} <span class="capture-page">${page}</span></div>
            <div class="capture-fields">${fields}${more}</div>
          </div>
          <div class="capture-time">${timeAgo(r.timestamp)}</div>
        </a>`;
    }).join('');
  }

  // --- Anti-Bot Shield ---
  const AB_ACTION_META = {
    cloaked:      { label: 'Cloaked',      cls: 'cc-ab-badge--danger',  icon: '🕶️' },
    blocked:      { label: 'Blocked',      cls: 'cc-ab-badge--danger',  icon: '⛔' },
    rate_limited: { label: 'Rate Limited', cls: 'cc-ab-badge--amber',   icon: '⏱️' },
    challenged:   { label: 'Challenged',   cls: 'cc-ab-badge--info',    icon: '🔍' },
    allowed:      { label: 'Allowed',      cls: 'cc-ab-badge--success', icon: '✅' },
  };
  const AB_SOURCE_LABELS = {
    'vps-guard':   'VPS Sidecar',
    'client-gate': 'JS Fingerprint',
    'panel-gate':  'Panel Gate',
  };
  const AB_RANGE_LABELS = {
    today: 'Today',
    yesterday: 'Yesterday',
    '7d': 'Last 7 Days',
    '30d': 'Last 30 Days',
    '90d': 'Last 90 Days',
  };

  function renderAntibotEventRow(ev, isNew = false) {
    const am = AB_ACTION_META[ev.action] || AB_ACTION_META.blocked;
    const targetHref = ev.id
      ? `#/antibot?event=${encodeURIComponent(String(ev.id))}`
      : `#/antibot?q=${encodeURIComponent(ev.ip_address || '')}`;
    const siteLabel = ev.website_name || ev.host || 'Unknown site';
    const hits = Number(ev.hit_count) || 1;
    return `
      <a href="${targetHref}" class="cc-ab-event-row ${isNew ? 'cc-ab-event-new' : ''}">
        <span class="cc-ab-badge ${am.cls}">${am.icon} ${am.label}</span>
        <div class="cc-ab-event-main">
          <div class="cc-ab-event-top">
            <span class="cc-ab-ip">${COUNTRY_FLAG(ev.country)} ${escapeHtml(ev.ip_address || '—')}</span>
            <span class="cc-ab-site">${escapeHtml(siteLabel)}</span>
            ${ev.path ? `<span class="cc-ab-path" title="${escapeHtml(ev.path)}">${escapeHtml(ev.path)}</span>` : ''}
          </div>
          <div class="cc-ab-event-meta">
            <span class="cc-ab-reason-chip">${escapeHtml(ev.reason_label || ev.reason || 'bot-rule')}</span>
            <span>${escapeHtml(AB_SOURCE_LABELS[ev.source] || ev.source || 'guard')}</span>
          </div>
        </div>
        <div class="cc-ab-event-right">
          ${hits > 1 ? `<span class="cc-ab-hits">${hits.toLocaleString()}×</span>` : ''}
          <span class="cc-ab-time">${timeAgo(ev.created_at)}</span>
        </div>
      </a>`;
  }

  function renderAntibotSection(ab) {
    const section = document.getElementById('cc-antibot-section');
    if (!section) return;
    if (!ab || ab.permitted === false) {
      section.style.display = 'none';
      return;
    }
    section.style.display = '';

    const k = ab.kpis || {};
    lastAntibotCounts = {
      seen: Number(k.requests_seen) || 0,
      blocked: Number(k.total_blocked) || 0,
      challenged: Number(k.challenged) || 0,
      allowed: Number(k.allowed) || 0,
    };

    const rangeEl = document.getElementById('cc-ab-range-lbl');
    if (rangeEl) rangeEl.textContent = AB_RANGE_LABELS[ab.range] || 'Today';

    const srcEl = document.getElementById('cc-ab-sources');
    if (srcEl) {
      const srcs = ab.sources || [];
      srcEl.innerHTML = srcs.length
        ? srcs.map(s => `<span class="cc-ab-src-pill">${escapeHtml(AB_SOURCE_LABELS[s.source] || s.source)}: <strong>${Number(s.hits || 0).toLocaleString()}</strong></span>`).join('')
        : '<span class="cc-ab-src-pill cc-ab-src-pill--muted">All 3 gates listening</span>';
    }

    const rulesEl = document.getElementById('cc-ab-rules-link');
    if (rulesEl) {
      rulesEl.textContent = `${Number(k.active_allow_rules || 0).toLocaleString()} allow · ${Number(k.active_block_rules || 0).toLocaleString()} block`;
    }

    const rlEl = document.getElementById('cc-ab-rl-pill');
    if (rlEl) {
      const rlCnt = Number(k.active_rate_limits) || 0;
      if (rlCnt > 0) {
        rlEl.style.display = '';
        rlEl.textContent = `⏱️ ${rlCnt} rate-limited`;
      } else {
        rlEl.style.display = 'none';
      }
    }

    animateCounter(document.getElementById('cc-ab-seen'),       lastAntibotCounts.seen);
    animateCounter(document.getElementById('cc-ab-blocked'),    lastAntibotCounts.blocked);
    animateCounter(document.getElementById('cc-ab-challenged'), lastAntibotCounts.challenged);
    animateCounter(document.getElementById('cc-ab-allowed'),    lastAntibotCounts.allowed);
    const rateEl = document.getElementById('cc-ab-rate');
    if (rateEl) {
      rateEl.textContent = `${k.block_rate ?? 0}%`;
    }

    const recentEl = document.getElementById('cc-ab-recent-list');
    if (recentEl) {
      const recents = ab.recent_events || [];
      recentEl.innerHTML = recents.length
        ? recents.map(ev => renderAntibotEventRow(ev, false)).join('')
        : '<div class="empty-state">No bot mitigations recorded in this range</div>';
    }

    const reasonsEl = document.getElementById('cc-ab-reasons-list');
    if (reasonsEl) {
      const reasons = ab.reasons || [];
      reasonsEl.innerHTML = reasons.length
        ? reasons.map(r => `
            <a href="#/antibot?reason=${encodeURIComponent(r.reason)}" class="cc-ab-reason-row" title="Filter Anti-Bot log by ${escapeHtml(r.label)}">
              <div class="cc-ab-reason-top">
                <span class="cc-ab-reason-name">${escapeHtml(r.label)}</span>
                <span class="cc-ab-reason-stat">${Number(r.hits || 0).toLocaleString()} · ${r.pct ?? 0}%</span>
              </div>
              <div class="cc-ab-reason-track">
                <div class="cc-ab-reason-fill" style="width:${Math.min(100, Math.max(4, Number(r.pct) || 0))}%"></div>
              </div>
            </a>`).join('')
        : '<div class="empty-state cc-ab-empty-sm">No triggered reasons in this range</div>';
    }

    const offEl = document.getElementById('cc-ab-offenders-list');
    if (offEl) {
      const offs = ab.top_offenders || [];
      offEl.innerHTML = offs.length
        ? offs.map(o => {
            const stateBadge = o.rule_state === 'allow'
              ? '<span class="cc-ab-badge cc-ab-badge--success">Allowlisted</span>'
              : o.rule_state === 'block'
              ? '<span class="cc-ab-badge cc-ab-badge--danger">Blocked Rule</span>'
              : '';
            return `
              <a href="#/antibot?q=${encodeURIComponent(o.ip)}" class="cc-ab-off-row">
                <div class="cc-ab-off-left">
                  <div class="cc-ab-ip">${COUNTRY_FLAG(o.country)} ${escapeHtml(o.ip)} ${stateBadge}</div>
                  <div class="cc-ab-off-sub">${escapeHtml(o.top_reason_label || o.top_reason || '')} · ${timeAgo(o.last_seen)}</div>
                </div>
                <span class="cc-ab-hits">${Number(o.total_hits || 0).toLocaleString()}×</span>
              </a>`;
          }).join('')
        : '<div class="empty-state cc-ab-empty-sm">No offending IPs in this range</div>';
    }
  }

  // --- Ops today ---
  function renderOpsToday(data) {
    const stack = document.getElementById('ops-stack');
    const badge = document.getElementById('deploys-badge');
    if (!stack) return;
    const s = data.stats || {};
    const rows = [
      { label: 'Deploys',       n: s.deploysToday     || 0, icon: '🚀', color: '#3b82f6' },
      { label: 'Captures',      n: s.capturesToday    || 0, icon: '📝', color: '#10b981' },
      { label: 'Bots Blocked',  n: s.botsBlockedToday || 0, icon: '🛡️', color: '#8b5cf6', link: '#/antibot', countId: 'ops-bots-blocked-count' },
      { label: 'Page Views',    n: s.pageViewsToday   || 0, icon: '👁', color: '#D4AF37' },
    ];
    const total = rows.reduce((n, r) => n + (r.n || 0), 0);
    if (badge) badge.textContent = String(total);
    stack.innerHTML = rows.map((r, i) => {
      const inner = `
        <div class="ops-emoji" style="background:${r.color}22;color:${r.color}">${r.icon}</div>
        <div class="ops-label">${r.label}</div>
        <div class="ops-count" ${r.countId ? `id="${r.countId}"` : ''} data-n="${r.n}">0</div>`;
      return r.link
        ? `<a href="${r.link}" class="ops-row-item ops-row-link" style="animation-delay:${i * 60}ms">${inner}</a>`
        : `<div class="ops-row-item" style="animation-delay:${i * 60}ms">${inner}</div>`;
    }).join('');
    stack.querySelectorAll('.ops-count').forEach(el => { animateCounter(el, parseInt(el.dataset.n || '0', 10)); });
  }

  // --- Activity feed (fixed to use real API fields) ---
  function renderActivityItem(item) {
    const icon = item.icon || '•';
    const msg  = item.message || item.type || 'Activity';
    const t    = timeAgo(item.timestamp || item.created_at);
    return `
      <div class="activity-item">
        <div class="activity-item-icon" aria-hidden="true">${escapeHtml(icon)}</div>
        <div class="activity-item-content">
          <div class="activity-item-title">${escapeHtml(msg)}</div>
        </div>
        <div class="activity-item-time">${t}</div>
      </div>`;
  }
  function renderActivityFeed(items) {
    const c = document.getElementById('activity-feed');
    const empty = document.getElementById('activity-empty');
    const badge = document.getElementById('activity-count');
    if (!c) return;
    if (!items || !items.length) {
      if (empty) empty.style.display = 'block';
      if (badge) badge.textContent = '0 events';
      return;
    }
    if (empty) empty.style.display = 'none';
    c.innerHTML = items.map(renderActivityItem).join('');
    if (badge) badge.textContent = `${items.length} events`;
  }
  function addActivityItem(item) {
    const c = document.getElementById('activity-feed');
    const empty = document.getElementById('activity-empty');
    if (!c) return;
    if (empty) empty.style.display = 'none';
    const wrap = document.createElement('div');
    wrap.innerHTML = renderActivityItem(item);
    const el = wrap.firstElementChild;
    if (!el) return;
    el.classList.add('activity-item-new');
    c.insertBefore(el, c.firstChild);
    while (c.querySelectorAll('.activity-item').length > 25) {
      c.removeChild(c.lastElementChild);
    }
    const badge = document.getElementById('activity-count');
    if (badge) badge.textContent = `${c.querySelectorAll('.activity-item').length} events`;
  }

  // --- Recent sessions (fixed field names, computed duration, real meta) ---
  function sessionAvatarColor(seed) {
    const colors = ['#10b981', '#3b82f6', '#f59e0b', '#6366f1', '#ec4899', '#8b5cf6', '#22d3ee'];
    const s = String(seed || '');
    const h = s.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    return colors[h % colors.length];
  }
  function renderRecentSessions(sessions) {
    const c = document.getElementById('recent-sessions');
    const empty = document.getElementById('sessions-empty');
    if (!c) return;
    if (!sessions.length) { if (empty) empty.style.display = 'block'; return; }
    if (empty) empty.style.display = 'none';
    c.innerHTML = sessions.map((s, i) => {
      const color = sessionAvatarColor(s.visitor_id || s.id);
      const label = (s.ip_address || s.visitor_id || 'Anon').slice(0, 18);
      const site = s.website_name || 'Unknown site';
      const meta = [
        s.country ? `${COUNTRY_FLAG(s.country)} ${s.country}` : '',
        s.browser || '',
        formatDuration(sessionDurationMs(s)),
        timeAgo(s.last_activity || s.started_at)
      ].filter(Boolean).join(' · ');
      const activeDot = s.is_active ? `<span class="live-dot" title="Active now"></span>` : '';
      return `
        <div class="recent-session-item" style="animation-delay:${i * 60}ms" onclick="window.location.hash='#/sessions?id=${s.id}'">
          <div class="session-avatar" style="background:${color}">${escapeHtml(label.slice(0, 2).toUpperCase())}</div>
          <div class="session-info">
            <div class="session-info-visitor">${activeDot}${escapeHtml(label)} · <span class="dim">${escapeHtml(site)}</span></div>
            <div class="session-info-meta">${escapeHtml(meta)}</div>
          </div>
        </div>`;
    }).join('');
  }

  // --- Charts ---
  function createSessionsChart(data) {
    const canvas = document.getElementById('sessions-chart');
    if (!canvas || !window.Chart) return;
    if (window.dashboardSessionsChart) window.dashboardSessionsChart.destroy();
    const styles = getComputedStyle(document.documentElement);
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const accent = styles.getPropertyValue('--accent-primary').trim() || (isLight ? '#0F172A' : '#D4AF37');
    const tickColor = styles.getPropertyValue('--text-muted').trim() || (isLight ? '#64748b' : '#94a3b8');
    const gridColor = isLight ? 'rgba(15,23,42,0.08)' : 'rgba(148,163,184,0.14)';
    const labels = data.map(d => d.label || d.time || '');
    const values = data.map(d => d.value || d.count || 0);
    window.dashboardSessionsChart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'Sessions',
          data: values,
          borderColor: accent,
          backgroundColor: (ctx) => {
            const g = ctx.chart.ctx.createLinearGradient(0, 0, 0, 180);
            g.addColorStop(0, isLight ? 'rgba(15,23,42,0.14)' : 'rgba(212,175,55,0.35)');
            g.addColorStop(1, isLight ? 'rgba(15,23,42,0)'    : 'rgba(212,175,55,0)');
            return g;
          },
          borderWidth: 2, fill: true, tension: 0.4, pointRadius: 0, pointHoverRadius: 4,
          pointHoverBackgroundColor: accent
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        animation: { duration: 900, easing: 'easeOutCubic' },
        plugins: { legend: { display: false }, tooltip: { mode: 'index', intersect: false } },
        scales: {
          y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: tickColor, font: { size: 10 } } },
          x: { grid: { display: false }, ticks: { color: tickColor, font: { size: 10 } } }
        }
      }
    });
  }

  // --- Socket wiring ---
  // Note: global ALPToast in app.js already handles admin:notification / admin:session:new
  // so we don't bind those here to avoid double-toasting. We only add dashboard-specific
  // live reactions: activity feed prepend + counter bump on new sessions.
  function bindSockets() {
    if (!window.ALPSocket || !window.ALPSocket.on) return;
    const on = (evt, fn) => { window.ALPSocket.on(evt, fn); socketHandlers.push([evt, fn]); };
    on('admin:session:new', (s) => {
      const el = document.getElementById('stat-active-sessions');
      if (el) {
        const cur = parseInt(String(el.textContent).replace(/[^0-9]/g,''), 10) || 0;
        animateCounter(el, cur + 1);
      }
      addActivityItem({
        icon: '👤',
        message: `New visitor on ${s.website_name || 'Site'} · ${s.ip_address || 'unknown'}${s.country ? ' · ' + s.country : ''}`,
        timestamp: new Date().toISOString()
      });
    });
    on('admin:session:end', () => {
      const el = document.getElementById('stat-active-sessions');
      if (el) {
        const cur = parseInt(String(el.textContent).replace(/[^0-9]/g,''), 10) || 0;
        animateCounter(el, Math.max(0, cur - 1));
      }
    });
    on('admin:notification', (n) => {
      if (!n) return;
      // Add to live activity feed (global handler shows the toast)
      const iconMap = { alert:'⚠️', warning:'⚠', success:'✓', info:'ℹ', error:'✕' };
      addActivityItem({
        icon: iconMap[n.type] || '•',
        message: `${n.title ? n.title + ' — ' : ''}${n.message || ''}`,
        timestamp: n.created_at || new Date().toISOString()
      });
      // Bump captures counter if it's a credential-capture notification
      if (n.title === 'Credentials Captured') {
        loadDashboard();
        // Once the captures card re-renders, the newest row is at the top.
        // Give it the drop-in glow animation to draw the eye.
        setTimeout(() => {
          const first = document.querySelector('#captures-list .capture-row');
          if (first) {
            first.classList.add('alp-capture-new');
            setTimeout(() => first.classList.remove('alp-capture-new'), 2500);
          }
        }, 250);
      }
    });

    on('admin:antibot:pulse', (p) => {
      if (!p) return;
      const asUser = localStorage.getItem('alp_as_user');
      if (asUser && p.ownerId && Number(p.ownerId) !== Number(asUser)) return;

      const sec = document.getElementById('cc-antibot-section');
      if (!sec || sec.style.display === 'none') return;

      const cnt = Math.max(1, Number(p.count) || 1);
      lastAntibotCounts.seen += cnt;
      if (p.action === 'allowed') {
        lastAntibotCounts.allowed += cnt;
      } else if (p.action === 'challenged') {
        lastAntibotCounts.challenged += cnt;
      } else {
        lastAntibotCounts.blocked += cnt;
        const alertEl = document.getElementById('alert-bots-blocked-value');
        if (alertEl) {
          const cur = parseInt(String(alertEl.textContent).replace(/[^0-9]/g, ''), 10) || 0;
          alertEl.textContent = (cur + cnt).toLocaleString();
          alertEl.closest('.alert-tile')?.classList.add('alert-active');
        }
        const opsEl = document.getElementById('ops-bots-blocked-count');
        if (opsEl) {
          const cur = parseInt(String(opsEl.textContent).replace(/[^0-9]/g, ''), 10) || 0;
          opsEl.textContent = (cur + cnt).toLocaleString();
        }
      }

      const setNum = (id, n) => {
        const el = document.getElementById(id);
        if (el) el.textContent = Number(n || 0).toLocaleString();
      };
      setNum('cc-ab-seen', lastAntibotCounts.seen);
      setNum('cc-ab-blocked', lastAntibotCounts.blocked);
      setNum('cc-ab-challenged', lastAntibotCounts.challenged);
      setNum('cc-ab-allowed', lastAntibotCounts.allowed);
      const rateEl = document.getElementById('cc-ab-rate');
      if (rateEl) {
        const rate = lastAntibotCounts.seen > 0
          ? Math.round((lastAntibotCounts.blocked / lastAntibotCounts.seen) * 1000) / 10
          : 0;
        rateEl.textContent = `${rate}%`;
      }

      if (p.action !== 'allowed') {
        const recentEl = document.getElementById('cc-ab-recent-list');
        if (recentEl) {
          const empty = recentEl.querySelector('.empty-state');
          if (empty) recentEl.innerHTML = '';
          const wrap = document.createElement('div');
          wrap.innerHTML = renderAntibotEventRow({
            id: null,
            action: p.action || 'blocked',
            reason: p.reason || 'bot-rule',
            reason_label: p.reason || 'Triggered Rule',
            ip_address: p.ip || '',
            country: p.country || '',
            hit_count: cnt,
            created_at: new Date(p.ts || Date.now()).toISOString(),
            source: 'live',
          }, true);
          const row = wrap.firstElementChild;
          if (row) {
            recentEl.insertBefore(row, recentEl.firstChild);
            while (recentEl.querySelectorAll('.cc-ab-event-row').length > 6) {
              recentEl.removeChild(recentEl.lastElementChild);
            }
          }
        }
      }

      if (!abPulseRefreshTimer) {
        abPulseRefreshTimer = setTimeout(() => {
          abPulseRefreshTimer = null;
          loadDashboard();
        }, 3500);
      }
    });
  }
  function unbindSockets() {
    if (!window.ALPSocket || !window.ALPSocket.off) return;
    for (const [evt, fn] of socketHandlers) window.ALPSocket.off(evt, fn);
    socketHandlers = [];
  }

  // --- Init ---
  async function init() {
    const rangeSelect = document.getElementById('dashboard-range-select');
    if (rangeSelect) {
      rangeSelect.value = currentRange;
      rangeSelect.addEventListener('change', (e) => { currentRange = e.target.value; loadDashboard(); });
    }
    await Promise.all([loadDashboard(), loadServers()]);
    bindSockets();
    if (themeChangeHandler) window.removeEventListener('alp:theme-change', themeChangeHandler);
    themeChangeHandler = () => {
      if (document.getElementById('sessions-chart')) createSessionsChart(lastSessionsChartData);
    };
    window.addEventListener('alp:theme-change', themeChangeHandler);
    refreshTimer = setInterval(() => loadDashboard(true), 30000);
    vpsTimer     = setInterval(() => loadServers(true), 45000);
  }

  function cleanup() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (vpsTimer)     { clearInterval(vpsTimer);     vpsTimer     = null; }
    if (abPulseRefreshTimer) { clearTimeout(abPulseRefreshTimer); abPulseRefreshTimer = null; }
    if (themeChangeHandler) { window.removeEventListener('alp:theme-change', themeChangeHandler); themeChangeHandler = null; }
    if (window.dashboardSessionsChart) { window.dashboardSessionsChart.destroy(); window.dashboardSessionsChart = null; }
    unbindSockets();
  }

  // --- Styles ---
  function styles() {
    return `<style>
      .dashboard-page { max-width: 1400px; margin: 0 auto; box-sizing: border-box; }

      /* Header */
      .dashboard-page .page-header { display:flex; align-items:flex-start; justify-content:space-between; margin-bottom:20px; gap:16px; flex-wrap:wrap; }
      .dashboard-page .header-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .dashboard-page .range-select {
        height:32px; padding:0 30px 0 10px;
        background-color:var(--bg-input); border:1px solid var(--border-primary);
        border-radius:6px; color:var(--text-primary); font-size:12px; font-weight:500;
        cursor:pointer; outline:none; transition:border-color .2s;
        appearance:none; -webkit-appearance:none;
        background-image:url("data:image/svg+xml,%3Csvg width='10' height='6' viewBox='0 0 10 6' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%2394a3b8' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E");
        background-repeat:no-repeat; background-position:right 10px center;
      }
      .dashboard-page .range-select:hover { border-color:var(--border-hover); }
      .dashboard-page .range-select:focus { border-color:var(--border-focus); box-shadow:0 0 0 3px var(--accent-primary-ring); }
      .dashboard-page .live-indicator { display:flex; align-items:center; gap:6px; height:32px; padding:0 12px; background:rgba(16,185,129,.1); border:1px solid rgba(16,185,129,.22); border-radius:6px; font-size:12px; font-weight:600; color:#10b981; flex-shrink:0; }
      .dashboard-page .pulse-dot { width:5px; height:5px; background:#10b981; border-radius:50%; animation: ccPulse 2s ease-in-out infinite; }
      @keyframes ccPulse { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:.5;transform:scale(1.4)} }

      /* Entrance animations */
      @keyframes ccFadeIn { from{opacity:0} to{opacity:1} }
      @keyframes ccSlideUp { from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:translateY(0)} }
      @keyframes ccPop { 0%{opacity:0;transform:scale(.95)} 100%{opacity:1;transform:scale(1)} }
      .dashboard-page .cc-fade-in { animation: ccFadeIn .5s ease both; }
      .dashboard-page .cc-slide-up { animation: ccSlideUp .55s cubic-bezier(.2,.9,.3,1) both; }
      .dashboard-page .cc-slide-up:nth-of-type(1) { animation-delay:.05s }
      .dashboard-page .cc-slide-up:nth-of-type(2) { animation-delay:.1s }
      .dashboard-page .cc-slide-up:nth-of-type(3) { animation-delay:.15s }
      .dashboard-page .cc-slide-up:nth-of-type(4) { animation-delay:.2s }
      .dashboard-page .cc-slide-up:nth-of-type(5) { animation-delay:.25s }
      .dashboard-page .cc-slide-up:nth-of-type(6) { animation-delay:.3s }

      /* Server strip */
      .dashboard-page .server-strip { display:flex; align-items:center; gap:12px; padding:10px 14px; margin-bottom:14px; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; box-shadow:var(--shadow-card); overflow:hidden; min-width:0; }
      .dashboard-page .server-strip-label { font-size:11px; font-weight:700; color:var(--text-muted); text-transform:uppercase; letter-spacing:.06em; flex-shrink:0; }
      .dashboard-page .server-strip-track { display:flex; align-items:center; gap:8px; flex:1; min-width:0; overflow-x:auto; -webkit-overflow-scrolling:touch; scrollbar-width:thin; padding:2px 0; }
      .dashboard-page .server-strip-track::-webkit-scrollbar { height:3px; }
      .dashboard-page .server-strip-track::-webkit-scrollbar-thumb { background:var(--border-hover); border-radius:2px; }
      .dashboard-page .server-strip-empty { font-size:12px; color:var(--text-muted); padding:4px 8px; }
      .dashboard-page .server-strip-more { font-size:12px; font-weight:600; color:var(--accent-primary); text-decoration:none; flex-shrink:0; white-space:nowrap; }
      .dashboard-page .server-strip-more:hover { color:var(--accent-primary-hover); }
      .dashboard-page .server-pill { display:inline-flex; align-items:center; gap:6px; padding:5px 10px; background:var(--bg-tertiary); border:1px solid var(--pill-color); border-color:color-mix(in oklab, var(--pill-color) 38%, transparent); border-radius:20px; font-size:11px; font-weight:600; color:var(--text-primary); flex-shrink:0; transition:all .2s; animation: ccPop .4s cubic-bezier(.2,.9,.3,1) both; text-decoration:none; cursor:pointer; }
      .dashboard-page .server-pill:hover { transform:translateY(-1px); border-color:var(--pill-color); }
      .dashboard-page .server-dot { width:6px; height:6px; border-radius:50%; animation: dotPulse 2.2s ease-in-out infinite; }
      @keyframes dotPulse { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:.6;transform:scale(1.25)} }
      .dashboard-page .server-pill-name { color:var(--text-primary); max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .server-pill-badge { font-size:10px; color:var(--pill-color); font-weight:700; letter-spacing:.03em; }

      /* Stats grid */
      .dashboard-page .stats-grid { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:14px; margin-bottom:18px; }
      .dashboard-page .stat-card { min-width:0; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; display:flex; gap:12px; align-items:flex-start; transition:all .2s; box-shadow:var(--shadow-card); animation: ccSlideUp .5s cubic-bezier(.2,.9,.3,1) both; }
      .dashboard-page .stat-card:nth-child(1) { animation-delay:.05s } .dashboard-page .stat-card:nth-child(2){ animation-delay:.1s } .dashboard-page .stat-card:nth-child(3){ animation-delay:.15s } .dashboard-page .stat-card:nth-child(4){ animation-delay:.2s }
      .dashboard-page .stat-card:hover { border-color:var(--border-hover); transform:translateY(-2px); box-shadow:var(--shadow-card-lift), 0 0 0 1px var(--border-subtle); }
      .dashboard-page .stat-icon { width:36px; height:36px; border-radius:8px; display:flex; align-items:center; justify-content:center; flex-shrink:0; }
      .dashboard-page .stat-content { flex:1; min-width:0; }
      .dashboard-page .stat-label { font-size:10px; font-weight:600; color:var(--text-muted); margin-bottom:4px; letter-spacing:.03em; text-transform:uppercase; }
      .dashboard-page .stat-value { font-size:22px; font-weight:700; color:var(--text-primary); line-height:1; }
      @keyframes countBump { 0%{transform:scale(1)} 40%{transform:scale(1.06)} 100%{transform:scale(1)} }
      .dashboard-page .count-bump { animation: countBump .55s cubic-bezier(.2,.9,.3,1); transform-origin:left center; display:inline-block; }

      /* Infra */
      .dashboard-page .infra-section { margin-bottom:18px; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; box-shadow:var(--shadow-card); transition:border-color .2s; }
      .dashboard-page .infra-section:hover { border-color:var(--border-hover); }
      .dashboard-page .infra-header { margin-bottom:12px; padding-bottom:9px; border-bottom:1px solid var(--border-subtle); }
      .dashboard-page .infra-title { font-size:11px; font-weight:700; color:var(--accent-primary); text-transform:uppercase; letter-spacing:.06em; }
      .dashboard-page .infra-grid { display:grid; grid-template-columns:repeat(8, minmax(0, 1fr)); gap:10px; }
      .dashboard-page .infra-tile { position:relative; text-align:center; padding:12px 8px 10px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:8px; transition:all .2s; overflow:hidden; min-width:0; }
      .dashboard-page .infra-tile:hover { border-color:var(--border-hover); background:var(--accent-primary-muted); transform:translateY(-1px); }
      .dashboard-page .infra-tile::after { content:''; position:absolute; inset:0; background:linear-gradient(120deg, transparent 40%, var(--accent-primary-muted) 50%, transparent 60%); transform:translateX(-100%); pointer-events:none; }
      .dashboard-page .infra-tile:hover::after { animation: sheen 1s ease-out; }
      @keyframes sheen { to{ transform: translateX(100%); } }
      .dashboard-page .infra-dot { width:5px; height:5px; border-radius:50%; position:absolute; top:8px; right:8px; opacity:.85; }
      .dashboard-page .infra-tile-value { font-size:22px; font-weight:700; color:var(--text-primary); line-height:1; margin-bottom:5px; letter-spacing:-.02em; }
      .dashboard-page .infra-tile-label { font-size:10px; font-weight:600; color:var(--text-muted); text-transform:uppercase; letter-spacing:.04em; }

      /* Ops row */
      .dashboard-page .ops-row { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:14px; margin-bottom:18px; }
      .dashboard-page .alerts-card,
      .dashboard-page .funnel-card,
      .dashboard-page .captures-card,
      .dashboard-page .deploys-card {
        min-width:0; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; box-shadow:var(--shadow-card); transition:all .2s; min-height:200px;
      }
      .dashboard-page .alerts-card:hover,
      .dashboard-page .funnel-card:hover,
      .dashboard-page .captures-card:hover,
      .dashboard-page .deploys-card:hover { border-color:var(--border-hover); box-shadow:var(--shadow-card-lift); }

      /* Alerts */
      .dashboard-page .alerts-grid { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:10px; }
      .dashboard-page .alert-tile { display:flex; flex-direction:column; align-items:center; padding:16px 8px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:8px; text-decoration:none; color:inherit; transition:all .2s; animation: ccPop .45s cubic-bezier(.2,.9,.3,1) both; position:relative; overflow:hidden; min-width:0; }
      .dashboard-page .alert-tile:hover { transform:translateY(-2px); border-color:var(--tile-color); background:color-mix(in oklab, var(--tile-color) 10%, var(--bg-tertiary)); }
      .dashboard-page .alert-tile.alert-active { border-color:color-mix(in oklab, var(--tile-color) 45%, transparent); }
      .dashboard-page .alert-tile.alert-active::before { content:''; position:absolute; top:0; left:0; right:0; height:2px; background:var(--tile-color); animation: alertBar 2s ease-in-out infinite; }
      @keyframes alertBar { 0%,100%{opacity:1} 50%{opacity:.4} }
      .dashboard-page .alert-value { font-size:26px; font-weight:800; color:var(--text-primary); line-height:1; margin-bottom:6px; }
      .dashboard-page .alert-tile.alert-active .alert-value { color:var(--tile-color); }
      .dashboard-page .alert-label { font-size:10px; font-weight:600; color:var(--text-muted); text-transform:uppercase; letter-spacing:.05em; text-align:center; }
      .dashboard-page .badge-danger { color:#fff !important; background:#ef4444 !important; border-color:#ef4444 !important; }

      /* Funnel */
      .dashboard-page .funnel-bars { display:flex; flex-direction:column; gap:10px; margin-top:4px; }
      .dashboard-page .funnel-row { display:grid; grid-template-columns:90px minmax(0, 1fr) 60px; align-items:center; gap:10px; animation: ccSlideUp .5s both; }
      .dashboard-page .funnel-label { font-size:11px; color:var(--text-muted); font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .funnel-track { height:14px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:7px; overflow:hidden; }
      .dashboard-page .funnel-fill { height:100%; background:linear-gradient(90deg, var(--f-color) 0%, color-mix(in oklab, var(--f-color) 65%, transparent) 100%); border-radius:7px; transition:width .8s cubic-bezier(.2,.9,.3,1); box-shadow:0 0 8px color-mix(in oklab, var(--f-color) 35%, transparent); }
      .dashboard-page .funnel-count { font-size:14px; font-weight:700; color:var(--text-primary); text-align:right; font-variant-numeric:tabular-nums; }

      /* Charts */
      .dashboard-page .charts-row { display:grid; grid-template-columns:minmax(0, 2fr) minmax(0, 1fr); gap:14px; margin-bottom:18px; }
      .dashboard-page .chart-card { min-width:0; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; transition:all .2s; box-shadow:var(--shadow-card); }
      .dashboard-page .chart-card:hover { border-color:var(--border-hover); box-shadow:var(--shadow-card-lift); }
      .dashboard-page .chart-header { margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid var(--border-subtle); }
      .dashboard-page .chart-header h3 { font-size:13px; font-weight:600; color:var(--accent-primary); margin:0; letter-spacing:.02em; }
      .dashboard-page .chart-body { height:200px; position:relative; }
      .dashboard-page .chart-body-geo { height:auto; min-height:180px; }

      /* Geo list */
      .dashboard-page .geo-list { display:flex; flex-direction:column; gap:8px; padding:4px 0; }
      .dashboard-page .geo-row { display:grid; grid-template-columns:24px 30px minmax(0, 1fr) 40px; align-items:center; gap:8px; animation: ccSlideUp .4s both; }
      .dashboard-page .geo-flag { font-size:16px; text-align:center; }
      .dashboard-page .geo-cc { font-size:11px; font-weight:600; color:var(--text-muted); letter-spacing:.05em; }
      .dashboard-page .geo-bar-wrap { height:8px; background:var(--bg-tertiary); border-radius:4px; overflow:hidden; }
      .dashboard-page .geo-bar { height:100%; background:linear-gradient(90deg, var(--accent-primary), var(--accent-primary-muted)); border-radius:4px; transition:width .8s cubic-bezier(.2,.9,.3,1); }
      .dashboard-page .geo-count { font-size:12px; font-weight:700; color:var(--text-primary); text-align:right; font-variant-numeric:tabular-nums; }

      /* Captures */
      .dashboard-page .captures-list { display:flex; flex-direction:column; gap:6px; max-height:240px; overflow-y:auto; }
      .dashboard-page .captures-list::-webkit-scrollbar { width:4px; } .dashboard-page .captures-list::-webkit-scrollbar-thumb { background:var(--border-hover); border-radius:2px; }
      .dashboard-page .capture-row { display:flex; align-items:center; gap:10px; padding:10px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:8px; text-decoration:none; color:inherit; transition:all .2s; animation: ccSlideUp .4s both; }
      .dashboard-page .capture-row:hover { border-color:rgba(16,185,129,.35); background:rgba(16,185,129,.06); transform:translateX(2px); }
      .dashboard-page .capture-dot { width:8px; height:8px; border-radius:50%; flex-shrink:0; animation: dotPulse 2s ease-in-out infinite; }
      .dashboard-page .capture-content { flex:1; min-width:0; }
      .dashboard-page .capture-title { font-size:12px; font-weight:600; color:var(--text-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .capture-page { color:var(--text-muted); font-weight:500; margin-left:4px; font-size:11px; }
      .dashboard-page .capture-fields { display:flex; flex-wrap:wrap; gap:4px; margin-top:4px; }
      .dashboard-page .capture-field { font-size:10px; font-weight:600; padding:2px 6px; background:rgba(16,185,129,.12); border:1px solid rgba(16,185,129,.25); color:#10b981; border-radius:4px; text-transform:lowercase; letter-spacing:.02em; }
      [data-theme='light'] .dashboard-page .capture-field { color:#059669; }
      .dashboard-page .capture-time { font-size:11px; color:var(--text-muted); flex-shrink:0; }

      /* Ops stack */
      .dashboard-page .ops-stack { display:flex; flex-direction:column; gap:8px; }
      .dashboard-page .ops-row-item { display:flex; align-items:center; gap:12px; padding:10px 12px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:8px; animation: ccSlideUp .4s both; transition:all .2s; }
      .dashboard-page .ops-row-item:hover { transform:translateX(2px); border-color:var(--border-hover); }
      .dashboard-page .ops-emoji { width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center; font-size:15px; flex-shrink:0; }
      .dashboard-page .ops-label { flex:1; font-size:12px; color:var(--text-primary); font-weight:500; }
      .dashboard-page .ops-count { font-size:16px; font-weight:700; color:var(--text-primary); font-variant-numeric:tabular-nums; }

      /* Bottom row */
      .dashboard-page .bottom-row { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:14px; }
      .dashboard-page .activity-card,
      .dashboard-page .sessions-card { min-width:0; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; min-height:240px; box-shadow:var(--shadow-card); transition:border-color .2s, box-shadow .2s, transform .2s; }
      .dashboard-page .activity-card:hover,
      .dashboard-page .sessions-card:hover { border-color:var(--border-gold); box-shadow:var(--shadow-card-lift); transform:translateY(-2px); }
      .dashboard-page .card-header { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid var(--border-subtle); }
      .dashboard-page .card-header h3 { font-size:13px; font-weight:600; color:var(--accent-primary); margin:0; letter-spacing:.02em; }
      .dashboard-page .badge { font-size:11px; font-weight:600; color:var(--accent-primary); background:var(--accent-primary-muted); border:1px solid var(--border-primary); padding:3px 8px; border-radius:5px; transition:all .3s; }
      .dashboard-page .view-all { font-size:12px; font-weight:600; color:var(--accent-primary); text-decoration:none; }
      .dashboard-page .view-all:hover { color:var(--accent-primary-hover); }
      .dashboard-page .activity-list,
      .dashboard-page .sessions-list { max-height:280px; overflow-y:auto; }
      .dashboard-page .activity-list::-webkit-scrollbar,
      .dashboard-page .sessions-list::-webkit-scrollbar { width:4px; }
      .dashboard-page .activity-list::-webkit-scrollbar-thumb,
      .dashboard-page .sessions-list::-webkit-scrollbar-thumb { background:var(--border-hover); border-radius:2px; }
      .dashboard-page .empty-state { text-align:center; padding:40px 16px; color:var(--text-muted); font-size:12px; }

      .dashboard-page .activity-item { display:flex; align-items:center; gap:10px; padding:8px; border-radius:6px; margin-bottom:6px; transition:all .2s; border-left:2px solid transparent; }
      .dashboard-page .activity-item:hover { background:var(--accent-primary-muted); border-left-color:var(--border-hover); padding-left:6px; }
      .dashboard-page .activity-item-icon { flex-shrink:0; font-size:14px; width:22px; text-align:center; }
      .dashboard-page .activity-item-content { flex:1; min-width:0; }
      .dashboard-page .activity-item-title { font-size:12px; font-weight:500; color:var(--text-primary); word-break:break-word; }
      .dashboard-page .activity-item-time { font-size:11px; color:var(--text-muted); flex-shrink:0; }
      @keyframes newItemFlash { 0%{background:rgba(16,185,129,.18); border-left-color:#10b981} 100%{background:transparent; border-left-color:transparent} }
      .dashboard-page .activity-item-new { animation: newItemFlash 2.4s ease-out both; }

      .dashboard-page .recent-session-item { display:flex; align-items:center; gap:10px; padding:8px; border-radius:6px; margin-bottom:6px; cursor:pointer; transition:all .2s; animation: ccSlideUp .4s both; }
      .dashboard-page .recent-session-item:hover { background:var(--accent-primary-muted); transform:translateX(2px); }
      .dashboard-page .session-avatar { width:32px; height:32px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:11px; font-weight:600; color:white; flex-shrink:0; }
      .dashboard-page .session-info { flex:1; min-width:0; }
      .dashboard-page .session-info-visitor { font-size:12px; font-weight:500; color:var(--text-primary); margin-bottom:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:6px; }
      .dashboard-page .session-info-meta { font-size:11px; color:var(--text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .dashboard-page .dim { color:var(--text-muted); font-weight:500; }
      .dashboard-page .live-dot { width:6px; height:6px; border-radius:50%; background:#10b981; box-shadow:0 0 8px #10b981; animation: dotPulse 1.5s ease-in-out infinite; display:inline-block; flex-shrink:0; }
      .dashboard-page .ops-row-link { text-decoration:none; color:inherit; cursor:pointer; }
      .dashboard-page .ops-row-link:hover { border-color:rgba(139,92,246,.45); }

      /* Anti-Bot Shield section */
      .dashboard-page .antibot-section { margin-bottom:18px; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:10px; padding:14px; box-shadow:var(--shadow-card); transition:border-color .2s; }
      .dashboard-page .antibot-section:hover { border-color:var(--border-hover); }
      .dashboard-page .cc-ab-hdr { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; padding-bottom:10px; margin-bottom:12px; border-bottom:1px solid var(--border-subtle); }
      .dashboard-page .cc-ab-hdr-left { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
      .dashboard-page .cc-ab-title { font-size:12px; font-weight:700; color:var(--accent-primary); text-transform:uppercase; letter-spacing:.06em; }
      .dashboard-page .cc-ab-sources { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .dashboard-page .cc-ab-src-pill { font-size:11px; color:var(--text-secondary); background:var(--bg-tertiary); border:1px solid var(--border-subtle); padding:2px 8px; border-radius:999px; }
      .dashboard-page .cc-ab-src-pill--muted { color:var(--text-muted); }
      .dashboard-page .cc-ab-hdr-right { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .dashboard-page .cc-ab-rules-pill,
      .dashboard-page .cc-ab-rl-pill { font-size:11px; font-weight:600; text-decoration:none; padding:3px 9px; border-radius:6px; border:1px solid var(--border-primary); background:var(--bg-tertiary); color:var(--text-primary); transition:all .2s; }
      .dashboard-page .cc-ab-rules-pill:hover { border-color:var(--accent-primary); color:var(--accent-primary); }
      .dashboard-page .cc-ab-rl-pill { background:rgba(245,158,11,.12); border-color:rgba(245,158,11,.35); color:#fbbf24; }
      .dashboard-page .cc-ab-kpis { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:10px; margin-bottom:12px; }
      .dashboard-page .cc-ab-kpi .infra-tile-value { font-size:20px; }
      .dashboard-page .cc-ab-grid { display:grid; grid-template-columns:minmax(0, 1.15fr) minmax(0, 1fr); gap:12px; }
      .dashboard-page .cc-ab-panel { min-width:0; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:8px; padding:12px; display:flex; flex-direction:column; }
      .dashboard-page .cc-ab-panel-hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; }
      .dashboard-page .cc-ab-panel-hdr h4 { margin:0; font-size:12px; font-weight:700; color:var(--text-primary); letter-spacing:.02em; }
      .dashboard-page .cc-ab-sub-link { font-size:11px; font-weight:600; color:var(--accent-primary); text-decoration:none; }
      .dashboard-page .cc-ab-sub-link:hover { color:var(--accent-primary-hover); }
      .dashboard-page .cc-ab-recent-list { display:flex; flex-direction:column; gap:6px; max-height:270px; overflow-y:auto; }
      .dashboard-page .cc-ab-event-row { display:flex; align-items:center; gap:9px; padding:8px 9px; background:var(--bg-secondary); border:1px solid var(--border-subtle); border-radius:7px; text-decoration:none; color:inherit; transition:all .2s; min-width:0; }
      .dashboard-page .cc-ab-event-row:hover { border-color:var(--border-hover); transform:translateX(2px); }
      .dashboard-page .cc-ab-event-new { animation: newItemFlash 2.2s ease-out both; }
      .dashboard-page .cc-ab-event-main { flex:1; min-width:0; }
      .dashboard-page .cc-ab-event-top { display:flex; align-items:center; gap:6px; font-size:12px; flex-wrap:wrap; }
      .dashboard-page .cc-ab-ip { font-family:var(--font-mono, monospace); font-size:11.5px; font-weight:700; color:var(--text-primary); display:inline-flex; align-items:center; gap:5px; }
      .dashboard-page .cc-ab-site { font-size:11px; font-weight:600; color:var(--text-secondary); }
      .dashboard-page .cc-ab-path { font-size:10.5px; color:var(--text-muted); max-width:170px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .cc-ab-event-meta { display:flex; align-items:center; gap:6px; margin-top:3px; font-size:10.5px; color:var(--text-muted); flex-wrap:wrap; }
      .dashboard-page .cc-ab-reason-chip { background:rgba(148,163,184,.12); color:var(--text-secondary); padding:1px 6px; border-radius:4px; font-weight:600; }
      .dashboard-page .cc-ab-event-right { display:flex; flex-direction:column; align-items:flex-end; gap:2px; flex-shrink:0; }
      .dashboard-page .cc-ab-hits { font-family:var(--font-mono, monospace); font-size:11px; font-weight:700; color:var(--text-primary); }
      .dashboard-page .cc-ab-time { font-size:10.5px; color:var(--text-muted); }
      .dashboard-page .cc-ab-badge { display:inline-flex; align-items:center; gap:4px; font-size:10px; font-weight:700; padding:2px 7px; border-radius:999px; border:1px solid transparent; flex-shrink:0; white-space:nowrap; }
      .dashboard-page .cc-ab-badge--danger  { background:rgba(239,68,68,.12); color:#f87171; border-color:rgba(239,68,68,.3); }
      .dashboard-page .cc-ab-badge--amber   { background:rgba(245,158,11,.12); color:#fbbf24; border-color:rgba(245,158,11,.3); }
      .dashboard-page .cc-ab-badge--info    { background:rgba(59,130,246,.12); color:#60a5fa; border-color:rgba(59,130,246,.3); }
      .dashboard-page .cc-ab-badge--success { background:rgba(16,185,129,.12); color:#34d399; border-color:rgba(16,185,129,.3); }
      [data-theme='light'] .dashboard-page .cc-ab-badge--danger  { background:#FEE2E2; color:#B91C1C; border-color:#FCA5A5; }
      [data-theme='light'] .dashboard-page .cc-ab-badge--amber   { background:#FEF3C7; color:#B45309; border-color:#FCD34D; }
      [data-theme='light'] .dashboard-page .cc-ab-badge--info    { background:#DBEAFE; color:#1D4ED8; border-color:#93C5FD; }
      [data-theme='light'] .dashboard-page .cc-ab-badge--success { background:#D1FAE5; color:#047857; border-color:#6EE7B7; }
      [data-theme='light'] .dashboard-page .cc-ab-rl-pill { background:#FEF3C7; color:#B45309; border-color:#FCD34D; }
      .dashboard-page .cc-ab-intel-split { display:flex; flex-direction:column; gap:12px; }
      .dashboard-page .cc-ab-sub-title { font-size:10.5px; font-weight:700; color:var(--text-muted); text-transform:uppercase; letter-spacing:.05em; margin-bottom:6px; }
      .dashboard-page .cc-ab-reasons-list { display:flex; flex-direction:column; gap:6px; }
      .dashboard-page .cc-ab-reason-row { display:block; text-decoration:none; color:inherit; padding:4px 6px; border-radius:6px; transition:background .15s; }
      .dashboard-page .cc-ab-reason-row:hover { background:var(--accent-primary-muted); }
      .dashboard-page .cc-ab-reason-top { display:flex; align-items:center; justify-content:space-between; font-size:11.5px; margin-bottom:4px; gap:8px; }
      .dashboard-page .cc-ab-reason-name { font-weight:600; color:var(--text-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .cc-ab-reason-stat { font-size:11px; color:var(--text-muted); flex-shrink:0; font-variant-numeric:tabular-nums; }
      .dashboard-page .cc-ab-reason-track { height:5px; border-radius:999px; background:var(--bg-secondary); overflow:hidden; }
      .dashboard-page .cc-ab-reason-fill { height:100%; border-radius:999px; background:linear-gradient(90deg, #8b5cf6, #ef4444); }
      .dashboard-page .cc-ab-offenders-list { display:flex; flex-direction:column; gap:6px; }
      .dashboard-page .cc-ab-off-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; background:var(--bg-secondary); border:1px solid var(--border-subtle); border-radius:6px; text-decoration:none; color:inherit; transition:border-color .15s; }
      .dashboard-page .cc-ab-off-row:hover { border-color:var(--border-hover); }
      .dashboard-page .cc-ab-off-left { min-width:0; }
      .dashboard-page .cc-ab-off-sub { font-size:10.5px; color:var(--text-muted); margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dashboard-page .cc-ab-empty-sm { padding:16px 8px; }

      /* Responsive */
      @media (max-width: 1200px) {
        .dashboard-page .infra-grid { grid-template-columns:repeat(4, minmax(0, 1fr)); }
      }
      @media (max-width: 1024px) {
        .dashboard-page .stats-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .dashboard-page .ops-row,
        .dashboard-page .charts-row,
        .dashboard-page .bottom-row,
        .dashboard-page .cc-ab-grid { grid-template-columns:1fr; }
        .dashboard-page .infra-grid { grid-template-columns:repeat(4, minmax(0, 1fr)); }
        .dashboard-page .cc-ab-kpis { grid-template-columns:repeat(3, minmax(0, 1fr)); }
        .dashboard-page .alerts-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 768px) {
        .dashboard-page { max-width:100%; }
        .dashboard-page .page-header { flex-direction:column; }
        .dashboard-page .header-actions { width:100%; justify-content:space-between; }
        .dashboard-page .range-select { flex:1; min-width:140px; }
        .dashboard-page .stats-grid { gap:10px; }
        .dashboard-page .infra-grid { gap:8px; }
        .dashboard-page .cc-ab-kpis { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
        .dashboard-page .infra-tile { padding:10px 6px 8px; }
        .dashboard-page .infra-tile-value { font-size:18px; }
        .dashboard-page .infra-tile-label { font-size:9px; }
        .dashboard-page .funnel-row { grid-template-columns:76px minmax(0, 1fr) 44px; gap:6px; }
        .dashboard-page .alerts-grid { gap:8px; }
        .dashboard-page .alert-tile { padding:12px 6px; }
        .dashboard-page .alert-value { font-size:20px; }
      }
      @media (max-width: 480px) {
        .dashboard-page .stats-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
        .dashboard-page .stat-card { padding:12px 10px; gap:8px; }
        .dashboard-page .stat-icon { width:30px; height:30px; }
        .dashboard-page .stat-value { font-size:18px; }
        .dashboard-page .infra-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .dashboard-page .cc-ab-kpis { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .dashboard-page .cc-ab-event-row { flex-wrap:wrap; }
        .dashboard-page .alerts-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .dashboard-page .funnel-row { grid-template-columns:72px minmax(0, 1fr) 40px; gap:6px; }
        .dashboard-page .funnel-label { font-size:10px; }
        .dashboard-page .server-strip { padding:8px 10px; gap:8px; }
        .dashboard-page .server-strip-label { display:none; }
      }

      @media (prefers-reduced-motion: reduce) {
        .dashboard-page .cc-fade-in,
        .dashboard-page .cc-slide-up,
        .dashboard-page .stat-card,
        .dashboard-page .server-pill,
        .dashboard-page .alert-tile,
        .dashboard-page .funnel-row,
        .dashboard-page .geo-row,
        .dashboard-page .capture-row,
        .dashboard-page .ops-row-item,
        .dashboard-page .cc-ab-event-new,
        .dashboard-page .recent-session-item { animation:none !important; }
        .dashboard-page .funnel-fill,
        .dashboard-page .geo-bar { transition:none !important; }
        .dashboard-page .pulse-dot,
        .dashboard-page .server-dot,
        .dashboard-page .capture-dot,
        .dashboard-page .live-dot { animation:none !important; }
      }
    </style>`;
  }

  return { render, init, cleanup, destroy: cleanup };
})();
