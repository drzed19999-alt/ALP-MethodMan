/**
 * ALP - Anti-Bot Shield Dashboard
 * Native telemetry, trend analysis, top offenders, event drill-down,
 * and audited Allowlist / Blocklist / Rate-Limit controls.
 */
const AntiBotPage = (() => {
  'use strict';

  const esc = (s) => {
    if (window.AlpUtil?.escapeHtml) return window.AlpUtil.escapeHtml(s);
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  };

  // ── Page State ─────────────────────────────────────────────────────────────
  let _activeTab = 'overview'; // 'overview' | 'rules'
  let _selectedSite = '';
  let _range = '24h';
  let _customFrom = '';
  let _customTo = '';
  let _pausedLive = false;
  let _offendersView = 'ips'; // 'ips' | 'subnets'

  // Combinable Traffic Table Filters
  let _fAction = 'all';
  let _fReason = 'all';
  let _fSource = 'all';
  let _fCountry = 'all';
  let _fQuery = '';
  let _sortCol = 'created_at';
  let _sortDir = 'desc';
  let _page = 1;
  const _limit = 25;

  // Rules Tab State
  let _rulesTypeFilter = 'all';
  let _rulesIncludeExpired = false;
  let _rulesQuery = '';

  // Cached Data
  let _websites = [];
  let _overviewData = null;
  let _eventsData = null;
  let _rulesData = [];
  let _chartInstance = null;
  let _socketHandler = null;
  let _pulseTimer = null;
  let _searchDebounce = null;
  let _rulesSearchDebounce = null;
  let _autoRefreshTimer = null;
  let _destroyed = false;

  const ACTION_META = {
    cloaked:      { label: 'Cloaked',      cls: 'ab-badge--danger',  icon: '🕶️' },
    blocked:      { label: 'Blocked',      cls: 'ab-badge--danger',  icon: '⛔' },
    rate_limited: { label: 'Rate Limited', cls: 'ab-badge--amber',   icon: '⏱️' },
    challenged:   { label: 'Challenged',   cls: 'ab-badge--info',    icon: '🔍' },
    allowed:      { label: 'Allowed',      cls: 'ab-badge--success', icon: '✅' },
  };

  const SOURCE_LABELS = {
    'vps-guard':   'VPS Sidecar',
    'client-gate': 'JS Fingerprint',
    'panel-gate':  'Panel Gate',
  };

  function timeAgo(iso) {
    if (!iso) return '—';
    if (window.SessionTemplates?.timeAgo) return window.SessionTemplates.timeAgo(iso);
    const diff = Math.max(0, Date.now() - Date.parse(iso));
    const s = Math.floor(diff / 1000);
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  function formatCountdown(expiresIso, isExpired) {
    if (!expiresIso) return '<span class="ab-exp-perm">Permanent</span>';
    if (isExpired) return '<span class="ab-exp-done">Expired</span>';
    const ms = Date.parse(expiresIso) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return '<span class="ab-exp-done">Expired</span>';
    const mins = Math.floor(ms / 60_000);
    if (mins < 60) return `${Math.max(1, mins)}m left`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h ${mins % 60}m left`;
    return `${Math.floor(hrs / 24)}d ${hrs % 24}h left`;
  }

  function countryHtml(code) {
    if (!code) return '<span title="Unknown">🌐</span>';
    if (window.SessionTemplates?.countryFlag) return `${window.SessionTemplates.countryFlag(code)} <span>${esc(code)}</span>`;
    return esc(code);
  }

  function canAct(action) {
    if (!window.ALPAuth) return true;
    if (window.ALPAuth.isGod?.()) return true;
    return window.ALPAuth.canAct ? window.ALPAuth.canAct('antibot', action) : true;
  }

  function buildScopeParams() {
    const p = { range: _range };
    if (_selectedSite) p.website_id = _selectedSite;
    if (_range === 'custom') {
      if (_customFrom) p.from = new Date(_customFrom).toISOString();
      if (_customTo) p.to = new Date(_customTo).toISOString();
    }
    return p;
  }

  // ── Render Shell ───────────────────────────────────────────────────────────
  function render() {
    const isGod = !!window.ALPAuth?.isGod?.();
    const canCreate = canAct('create');
    const canReset = canAct('reset');

    return `
      <div class="antibot-page page-enter">
        <div class="page-header ab-hdr">
          <div>
            <div class="ph" style="--ph-accent:#10b981;--ph-glow:rgba(16,185,129,0.5)">
              <div class="ph-eyebrow">
                <span class="ph-eyebrow-dot"></span>DEFENSE · TELEMETRY &amp; ACCESS CONTROL
              </div>
              <h1 class="ph-title">
                <span class="ph-title-glyph">🛡️</span>
                <span class="ph-title-text">Anti-Bot Shield</span>
              </h1>
              <p class="ph-sub">Live bot mitigation visibility across VPS sidecar, JS fingerprint, and panel gates</p>
            </div>
          </div>

          <div class="ab-hdr-actions">
            <button type="button" class="btn btn-outline btn-sm ab-live-btn${_pausedLive ? ' is-paused' : ''}" id="ab-live-toggle" title="Toggle live counter auto-refresh">
              <span class="ab-live-dot"></span>
              <span id="ab-live-txt">${_pausedLive ? 'Live Paused' : 'Live Sync'}</span>
            </button>
            ${isGod ? `
              <div class="ab-retention-wrap" title="Raw bot_events & bucket auto-purge retention window">
                <label for="ab-retention-sel">Retention</label>
                <select id="ab-retention-sel" class="form-select ab-retention-sel">
                  <option value="7">7d</option>
                  <option value="14">14d</option>
                  <option value="30" selected>30d</option>
                  <option value="60">60d</option>
                  <option value="90">90d</option>
                </select>
                <button type="button" class="btn btn-outline btn-sm" id="ab-purge-btn" title="Purge expired telemetry immediately">Purge</button>
              </div>
            ` : ''}
            ${canReset ? `
              <button type="button" class="btn btn-secondary btn-sm" id="ab-reset-rl-btn">⏱️ Reset Rate Limit</button>
            ` : ''}
            ${canCreate ? `
              <button type="button" class="btn btn-primary btn-sm" id="ab-add-rule-btn">+ Allow / Block IP</button>
            ` : ''}
          </div>
        </div>

        <!-- Tabs + Scope Bar -->
        <div class="ab-control-bar">
          <div class="ab-subtabs" role="tablist">
            <button type="button" class="ab-subtab active" data-tab="overview">📊 Overview &amp; Traffic</button>
            <button type="button" class="ab-subtab" data-tab="rules">🔒 Allowlist &amp; Blocklist <span class="ab-tab-pill" id="ab-rules-pill">0</span></button>
          </div>

          <div class="ab-scope-controls">
            <div class="ab-site-wrap">
              <span class="ab-ctrl-lbl">Site:</span>
              <div id="ab-website-container"></div>
            </div>
            <div class="ab-range-pills" id="ab-range-pills">
              <button type="button" class="ab-range-btn" data-range="1h">1h</button>
              <button type="button" class="ab-range-btn active" data-range="24h">24h</button>
              <button type="button" class="ab-range-btn" data-range="7d">7d</button>
              <button type="button" class="ab-range-btn" data-range="30d">30d</button>
              <button type="button" class="ab-range-btn" data-range="custom">Custom</button>
            </div>
            <div class="ab-custom-dates" id="ab-custom-dates" style="display:none;">
              <input type="datetime-local" id="ab-date-from" class="form-input ab-dt-input" />
              <span>→</span>
              <input type="datetime-local" id="ab-date-to" class="form-input ab-dt-input" />
              <button type="button" class="btn btn-primary btn-sm" id="ab-apply-custom">Apply</button>
            </div>
          </div>
        </div>

        <!-- TAB 1: Overview & Traffic -->
        <div id="ab-panel-overview" class="ab-panel">
          <div id="ab-kpis-mount" class="ab-kpis-mount"></div>

          <div class="ab-chart-card">
            <div class="ab-card-hdr">
              <div>
                <h3 class="ab-card-title">Traffic &amp; Mitigation Trend</h3>
                <p class="ab-card-sub">Blocked / Cloaked vs Challenged vs Allowed across selected window</p>
              </div>
              <div class="ab-legend-inline">
                <span class="ab-leg-item"><i style="background:#ef4444"></i>Blocked / Cloaked</span>
                <span class="ab-leg-item"><i style="background:#f59e0b"></i>Challenged</span>
                <span class="ab-leg-item"><i style="background:#10b981"></i>Allowed</span>
              </div>
            </div>
            <div class="ab-chart-canvas-wrap">
              <canvas id="ab-trend-chart"></canvas>
            </div>
          </div>

          <div class="ab-intel-grid">
            <div class="ab-intel-card">
              <div class="ab-card-hdr">
                <div>
                  <h3 class="ab-card-title">Rule / Reason Breakdown</h3>
                  <p class="ab-card-sub">Click any reason row to filter the traffic log below</p>
                </div>
              </div>
              <div id="ab-reasons-list" class="ab-reasons-list"></div>
            </div>

            <div class="ab-intel-card">
              <div class="ab-card-hdr">
                <div>
                  <h3 class="ab-card-title">Top Offenders</h3>
                  <p class="ab-card-sub">Highest blocked / cloaked sources in active window</p>
                </div>
                <div class="ab-mini-toggle" id="ab-offenders-toggle">
                  <button type="button" class="ab-mini-btn active" data-view="ips">IPs</button>
                  <button type="button" class="ab-mini-btn" data-view="subnets">/24 Subnets</button>
                </div>
              </div>
              <div id="ab-offenders-list" class="ab-offenders-list"></div>
            </div>
          </div>

          <!-- Traffic Log Table -->
          <div class="ab-table-card">
            <div class="ab-card-hdr ab-table-hdr">
              <div>
                <h3 class="ab-card-title">Mitigation &amp; Challenge Log</h3>
                <p class="ab-card-sub" id="ab-events-subtitle">Combine filters below · click any row for full IP &amp; signal drill-down</p>
              </div>
              <div class="ab-table-actions">
                <button type="button" class="btn btn-outline btn-sm" id="ab-clear-filters-btn">Reset Filters</button>
                <button type="button" class="btn btn-secondary btn-sm" id="ab-export-csv-btn">⬇ Export CSV</button>
              </div>
            </div>

            <div class="ab-filter-row">
              <select id="ab-f-action" class="form-select ab-f-select" title="Filter by action">
                <option value="all">All Actions</option>
                <option value="blocked_all">All Mitigated (Block/Cloak/Rate)</option>
                <option value="cloaked">🕶️ Cloaked</option>
                <option value="blocked">⛔ Blocked</option>
                <option value="rate_limited">⏱️ Rate Limited</option>
                <option value="challenged">🔍 Challenged</option>
                <option value="allowed">✅ Allowed</option>
              </select>

              <select id="ab-f-reason" class="form-select ab-f-select" title="Filter by triggering rule/reason">
                <option value="all">All Reasons</option>
                <option value="bot-ua">Known Bot / Scanner UA</option>
                <option value="datacenter-ip">Datacenter / Cloud IP</option>
                <option value="cf-bypass">Cloudflare Bypass</option>
                <option value="honeypot">Honeypot Trap</option>
                <option value="ratelimit">Rate Limit Exceeded</option>
                <option value="headless-flag">Headless Browser Signal</option>
                <option value="js-challenge">JS Challenge Issued</option>
                <option value="manual-block">Manual Blocklist Rule</option>
                <option value="manual-allow">Manual Allowlist Bypass</option>
              </select>

              <select id="ab-f-source" class="form-select ab-f-select" title="Filter by detection layer">
                <option value="all">All Gates</option>
                <option value="vps-guard">VPS Sidecar</option>
                <option value="client-gate">JS Fingerprint</option>
                <option value="panel-gate">Panel Gate</option>
              </select>

              <select id="ab-f-country" class="form-select ab-f-select" title="Filter by country">
                <option value="all">All Countries</option>
              </select>

              <div class="ab-f-search-wrap">
                <input type="text" id="ab-f-query" class="form-input ab-f-search" placeholder="Search IP, path, host, UA or req ID…" />
              </div>
            </div>

            <div class="ab-table-scroll">
              <table class="ab-table">
                <thead>
                  <tr>
                    <th class="ab-th-sort" data-sort="created_at">Time ↕</th>
                    <th class="ab-th-sort" data-sort="action">Action ↕</th>
                    <th class="ab-th-sort" data-sort="ip_address">IP &amp; Geo ↕</th>
                    <th>Site &amp; Path</th>
                    <th class="ab-th-sort" data-sort="reason">Rule / Reason ↕</th>
                    <th>Gate</th>
                    <th class="ab-th-sort" data-sort="hit_count">Hits ↕</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody id="ab-events-tbody">
                  <tr><td colspan="8" class="ab-empty-cell">Loading telemetry…</td></tr>
                </tbody>
              </table>
            </div>

            <div class="ab-pagination" id="ab-pagination"></div>
          </div>
        </div>

        <!-- TAB 2: Allowlist & Blocklist Rules -->
        <div id="ab-panel-rules" class="ab-panel" style="display:none;">
          <div class="ab-table-card">
            <div class="ab-card-hdr ab-table-hdr">
              <div>
                <h3 class="ab-card-title">Manual IP &amp; CIDR Rules</h3>
                <p class="ab-card-sub">Allowlist rules take priority over heuristics and Blocklist rules · synced locally &amp; to VPS sidecars every 30s</p>
              </div>
              ${canCreate ? `<button type="button" class="btn btn-primary btn-sm" id="ab-rules-add-btn">+ Add IP / CIDR Rule</button>` : ''}
            </div>

            <div class="ab-rules-toolbar">
              <div class="ab-mini-toggle" id="ab-rules-type-tabs">
                <button type="button" class="ab-mini-btn active" data-type="all">All</button>
                <button type="button" class="ab-mini-btn" data-type="allow">✅ Allowlist</button>
                <button type="button" class="ab-mini-btn" data-type="block">⛔ Blocklist</button>
              </div>

              <div class="ab-rules-right">
                ${window.AlpCheckbox ? window.AlpCheckbox.render({ id: 'ab-rules-expired-cb', label: 'Show expired rules', checked: false, size: 'sm' }) : ''}
                <input type="text" id="ab-rules-search" class="form-input ab-rules-search" placeholder="Search IP, CIDR or reason…" />
              </div>
            </div>

            <div class="ab-table-scroll">
              <table class="ab-table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Target (IP / CIDR)</th>
                    <th>Scope</th>
                    <th>Reason</th>
                    <th>Added By</th>
                    <th>Matched Hits</th>
                    <th>Expires</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody id="ab-rules-tbody">
                  <tr><td colspan="8" class="ab-empty-cell">Loading rules…</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <!-- Event Drill-Down Slide-Over Drawer -->
      <div id="ab-drawer-backdrop" class="ab-drawer-backdrop" style="display:none;">
        <div class="ab-drawer" role="dialog" aria-modal="true" aria-label="Anti-Bot Event Inspector">
          <div class="ab-drawer-hdr">
            <div>
              <div class="ab-drawer-eyebrow">TELEMETRY DRILL-DOWN</div>
              <h3 class="ab-drawer-title" id="ab-drawer-title">Inspecting Event</h3>
            </div>
            <button type="button" class="alp-mx" id="ab-drawer-close" aria-label="Close drawer">&times;</button>
          </div>
          <div class="ab-drawer-body" id="ab-drawer-body"></div>
        </div>
      </div>

      ${renderStyles()}
    `;
  }

  function renderStyles() {
    return `<style>
      .antibot-page { max-width: 1460px; margin: 0 auto; min-width: 0; }
      .antibot-page .ab-hdr { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-bottom:20px; }
      .antibot-page .ab-hdr-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .antibot-page .ab-live-btn { display:inline-flex; align-items:center; gap:7px; }
      .antibot-page .ab-live-dot { width:8px; height:8px; border-radius:50%; background:#10b981; box-shadow:0 0 8px rgba(16,185,129,.7); animation:abPulse 1.6s infinite; }
      .antibot-page .ab-live-btn.is-paused .ab-live-dot { background:#94a3b8; box-shadow:none; animation:none; }
      @keyframes abPulse { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:.45; transform:scale(.85); } }

      .antibot-page .ab-retention-wrap { display:inline-flex; align-items:center; gap:6px; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:9px; padding:3px 6px 3px 10px; }
      .antibot-page .ab-retention-wrap label { font-size:11px; font-weight:600; color:var(--text-muted); margin:0; }
      .antibot-page .ab-retention-sel { height:28px; width:auto; min-width:64px; padding:0 24px 0 8px !important; font-size:12px; }

      .antibot-page .ab-control-bar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:18px; padding:12px 16px; background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:12px; }
      .antibot-page .ab-subtabs { display:flex; gap:6px; flex-wrap:wrap; }
      .antibot-page .ab-subtab { display:inline-flex; align-items:center; gap:7px; padding:7px 14px; border-radius:8px; border:1px solid transparent; background:transparent; color:var(--text-secondary); font-size:12.5px; font-weight:600; cursor:pointer; font-family:inherit; transition:all .15s; }
      .antibot-page .ab-subtab:hover { color:var(--text-primary); background:var(--bg-hover); }
      .antibot-page .ab-subtab.active { background:color-mix(in oklab, var(--accent-primary) 14%, transparent); color:var(--accent-primary); border-color:color-mix(in oklab, var(--accent-primary) 28%, transparent); }
      .antibot-page .ab-tab-pill { padding:1px 7px; border-radius:999px; font-size:11px; font-weight:700; background:rgba(255,255,255,0.08); color:var(--text-primary); }

      .antibot-page .ab-scope-controls { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .antibot-page .ab-site-wrap { display:flex; align-items:center; gap:8px; }
      .antibot-page .ab-ctrl-lbl { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--text-muted); }
      .antibot-page .ab-range-pills { display:flex; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:8px; padding:3px; gap:3px; }
      .antibot-page .ab-range-btn { padding:5px 11px; border:none; border-radius:6px; background:transparent; color:var(--text-secondary); font-size:12px; font-weight:600; cursor:pointer; font-family:inherit; transition:all .15s; }
      .antibot-page .ab-range-btn.active { background:var(--accent-primary); color:var(--text-inverse); }
      .antibot-page .ab-custom-dates { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .antibot-page .ab-dt-input { height:32px; width:auto; font-size:11.5px; padding:0 8px; }

      .antibot-page .ab-kpis-mount { margin-bottom:18px; }
      .antibot-page .ab-chart-card,
      .antibot-page .ab-intel-card,
      .antibot-page .ab-table-card { background:var(--bg-secondary); border:1px solid var(--border-primary); border-radius:14px; padding:18px; margin-bottom:18px; box-shadow:var(--shadow-card); min-width:0; }
      .antibot-page .ab-card-hdr { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:14px; }
      .antibot-page .ab-card-title { margin:0; font-size:14.5px; font-weight:700; color:var(--text-primary); }
      .antibot-page .ab-card-sub { margin:3px 0 0; font-size:12px; color:var(--text-muted); }
      .antibot-page .ab-legend-inline { display:flex; gap:14px; flex-wrap:wrap; align-items:center; font-size:11.5px; color:var(--text-secondary); }
      .antibot-page .ab-leg-item { display:inline-flex; align-items:center; gap:6px; }
      .antibot-page .ab-leg-item i { width:10px; height:10px; border-radius:3px; display:inline-block; }
      .antibot-page .ab-chart-canvas-wrap { position:relative; height:250px; width:100%; }

      .antibot-page .ab-intel-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:18px; margin-bottom:0; }
      .antibot-page .ab-reasons-list { display:flex; flex-direction:column; gap:10px; }
      .antibot-page .ab-reason-row { width:100%; text-align:left; background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:9px; padding:9px 12px; cursor:pointer; transition:border-color .15s, background .15s; font-family:inherit; color:inherit; }
      .antibot-page .ab-reason-row:hover { border-color:var(--accent-primary); background:var(--bg-hover); }
      .antibot-page .ab-reason-top { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px; font-size:12.5px; }
      .antibot-page .ab-reason-name { font-weight:600; color:var(--text-primary); }
      .antibot-page .ab-reason-stat { font-family:var(--font-mono); font-size:11.5px; color:var(--text-secondary); }
      .antibot-page .ab-reason-bar { height:6px; border-radius:999px; background:rgba(255,255,255,0.06); overflow:hidden; }
      .antibot-page .ab-reason-fill { height:100%; border-radius:999px; background:linear-gradient(90deg, #10b981, #D4AF37); }

      .antibot-page .ab-mini-toggle { display:inline-flex; background:var(--bg-tertiary); border:1px solid var(--border-primary); border-radius:8px; padding:2px; gap:2px; }
      .antibot-page .ab-mini-btn { border:none; background:transparent; color:var(--text-secondary); font-size:11.5px; font-weight:600; padding:5px 10px; border-radius:6px; cursor:pointer; font-family:inherit; }
      .antibot-page .ab-mini-btn.active { background:var(--accent-primary); color:var(--text-inverse); }

      .antibot-page .ab-offenders-list { display:flex; flex-direction:column; gap:8px; }
      .antibot-page .ab-off-row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 12px; border-radius:9px; background:var(--bg-tertiary); border:1px solid var(--border-subtle); flex-wrap:wrap; }
      .antibot-page .ab-off-main { min-width:0; flex:1 1 180px; }
      .antibot-page .ab-off-ip { font-family:var(--font-mono); font-size:12.5px; font-weight:700; color:var(--text-primary); display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
      .antibot-page .ab-off-meta { font-size:11px; color:var(--text-muted); margin-top:3px; display:flex; gap:8px; flex-wrap:wrap; }
      .antibot-page .ab-off-actions { display:flex; align-items:center; gap:5px; flex-shrink:0; }

      .antibot-page .ab-filter-row { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px; }
      .antibot-page .ab-f-select { width:auto; min-width:135px; height:36px; font-size:12.5px; flex:0 1 auto; }
      .antibot-page .ab-f-search-wrap { flex:1 1 220px; min-width:180px; }
      .antibot-page .ab-f-search { height:36px; font-size:12.5px; }
      .antibot-page .ab-table-actions { display:flex; gap:8px; flex-wrap:wrap; }

      .antibot-page .ab-table-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; border:1px solid var(--border-subtle); border-radius:10px; }
      .antibot-page .ab-table { width:100%; border-collapse:collapse; min-width:760px; }
      .antibot-page .ab-table th { text-align:left; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--text-muted); background:var(--bg-tertiary); padding:10px 12px; border-bottom:1px solid var(--border-primary); white-space:nowrap; }
      .antibot-page .ab-th-sort { cursor:pointer; user-select:none; }
      .antibot-page .ab-th-sort:hover { color:var(--text-primary); }
      .antibot-page .ab-table td { padding:10px 12px; font-size:12.5px; color:var(--text-primary); border-bottom:1px solid var(--border-subtle); vertical-align:middle; }
      .antibot-page .ab-event-row { cursor:pointer; transition:background .12s; }
      .antibot-page .ab-event-row:hover { background:var(--bg-hover); }
      .antibot-page .ab-empty-cell { text-align:center !important; padding:34px 16px !important; color:var(--text-muted) !important; font-size:13px; }
      .antibot-page .ab-mono { font-family:var(--font-mono); font-size:12px; }
      .antibot-page .ab-path-cell { max-width:210px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:var(--font-mono); font-size:11.5px; color:var(--text-secondary); }

      .antibot-page .ab-badge { display:inline-flex; align-items:center; gap:4px; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700; white-space:nowrap; border:1px solid transparent; }
      .ab-badge--danger  { background:rgba(239,68,68,0.12); color:#f87171; border-color:rgba(239,68,68,0.28); }
      .ab-badge--amber   { background:rgba(245,158,11,0.12); color:#fbbf24; border-color:rgba(245,158,11,0.28); }
      .ab-badge--info    { background:rgba(59,130,246,0.12); color:#60a5fa; border-color:rgba(59,130,246,0.28); }
      .ab-badge--success { background:rgba(16,185,129,0.12); color:#34d399; border-color:rgba(16,185,129,0.28); }
      .ab-badge--muted   { background:var(--bg-tertiary); color:var(--text-muted); border-color:var(--border-primary); }

      .antibot-page .ab-pagination { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-top:14px; font-size:12px; color:var(--text-secondary); flex-wrap:wrap; }
      .antibot-page .ab-rules-toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:14px; }
      .antibot-page .ab-rules-right { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
      .antibot-page .ab-rules-search { height:34px; width:240px; max-width:100%; font-size:12.5px; }
      .antibot-page .ab-exp-perm { color:var(--color-warning); font-weight:600; font-size:11.5px; }
      .antibot-page .ab-exp-done { color:var(--text-muted); text-decoration:line-through; font-size:11.5px; }

      /* Drill-Down Drawer */
      .ab-drawer-backdrop { position:fixed; inset:0; background:rgba(0,0,0,0.62); backdrop-filter:blur(4px); z-index:calc(var(--z-modal, 600) - 10); display:flex; justify-content:flex-end; }
      .ab-drawer { width:min(540px, 100vw); height:100%; background:var(--bg-elevated, var(--bg-secondary)); border-left:1px solid var(--border-primary); display:flex; flex-direction:column; box-shadow:-18px 0 50px rgba(0,0,0,0.55); animation:abSlideIn .22s ease; }
      @keyframes abSlideIn { from { transform:translateX(32px); opacity:0; } to { transform:translateX(0); opacity:1; } }
      .ab-drawer-hdr { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:18px 20px; border-bottom:1px solid var(--border-primary); }
      .ab-drawer-eyebrow { font-size:10px; font-weight:700; letter-spacing:.08em; color:var(--accent-primary); margin-bottom:2px; }
      .ab-drawer-title { margin:0; font-size:16px; font-weight:700; color:var(--text-primary); }
      .ab-drawer-body { flex:1; overflow-y:auto; padding:18px 20px; display:flex; flex-direction:column; gap:16px; }
      .ab-drawer-section { background:var(--bg-tertiary); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px; }
      .ab-drawer-sec-title { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; color:var(--text-muted); margin-bottom:8px; }
      .ab-drawer-ua { font-family:var(--font-mono); font-size:11.5px; color:var(--text-secondary); word-break:break-all; background:rgba(0,0,0,0.18); padding:8px 10px; border-radius:7px; }
      .ab-drawer-actions { display:flex; gap:8px; flex-wrap:wrap; }
      .ab-sig-chip { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:6px; font-size:11px; font-family:var(--font-mono); margin:2px 4px 2px 0; background:rgba(255,255,255,0.05); border:1px solid var(--border-primary); }
      .ab-sig-chip.is-flag { background:rgba(239,68,68,0.12); border-color:rgba(239,68,68,0.3); color:#f87171; font-weight:700; }

      [data-theme='light'] .ab-badge--danger  { background:#FEE2E2; color:#B91C1C; border-color:#FCA5A5; }
      [data-theme='light'] .ab-badge--amber   { background:#FEF3C7; color:#B45309; border-color:#FCD34D; }
      [data-theme='light'] .ab-badge--info    { background:#DBEAFE; color:#1D4ED8; border-color:#93C5FD; }
      [data-theme='light'] .ab-badge--success { background:#D1FAE5; color:#047857; border-color:#6EE7B7; }
      [data-theme='light'] .ab-drawer-ua      { background:#F1F5F9; color:#334155; }
      [data-theme='light'] .ab-reason-bar     { background:#E2E8F0; }

      @media (max-width: 960px) {
        .antibot-page .ab-intel-grid { grid-template-columns:1fr; }
      }
      @media (max-width: 640px) {
        .antibot-page .ab-chart-canvas-wrap { height:200px; }
        .antibot-page .ab-f-select { flex:1 1 45%; min-width:120px; }
        .antibot-page .ab-f-search-wrap { flex:1 1 100%; }
      }
    </style>`;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  async function init(queryParams = {}) {
    _destroyed = false;
    _activeTab = queryParams.tab === 'rules' ? 'rules' : 'overview';
    _fAction = 'all';
    _fReason = queryParams.reason ? String(queryParams.reason).trim() : 'all';
    _fSource = 'all';
    _fCountry = 'all';
    _fQuery = queryParams.q ? String(queryParams.q).trim() : '';
    _page = 1;
    if (['1h', '24h', '7d', '30d'].includes(queryParams.range)) {
      _range = queryParams.range;
    }

    wireStaticEvents();
    const rSel = document.getElementById('ab-f-reason');
    if (rSel) {
      if (_fReason !== 'all' && !Array.from(rSel.options).some(o => o.value === _fReason)) {
        const opt = document.createElement('option');
        opt.value = _fReason;
        opt.textContent = _fReason;
        rSel.appendChild(opt);
      }
      rSel.value = _fReason;
    }
    const qEl = document.getElementById('ab-f-query');
    if (qEl) qEl.value = _fQuery;
    document.querySelectorAll('.ab-range-btn').forEach(b => b.classList.toggle('active', b.dataset.range === _range));

    switchTab(_activeTab, /* skipLoad */ true);

    await loadWebsites();
    await loadActiveTab();

    if (queryParams.event && _activeTab === 'overview') {
      openEventDrawer(queryParams.event);
    }

    // Live Socket.IO counter/refresh hook
    if (window.ALPSocket) {
      _socketHandler = () => {
        if (_destroyed || _pausedLive) return;
        if (_range !== '1h' && _range !== '24h') return;
        if (_pulseTimer) return;
        _pulseTimer = setTimeout(() => {
          _pulseTimer = null;
          if (!_destroyed && !_pausedLive && _activeTab === 'overview') {
            loadOverview(true);
            loadEvents(true);
          }
        }, 4000);
      };
      window.ALPSocket.on('admin:antibot:pulse', _socketHandler);
    }

    _autoRefreshTimer = setInterval(() => {
      if (_destroyed || _pausedLive) return;
      if (_activeTab === 'overview') {
        loadOverview(true);
      }
    }, 30_000);
  }

  function destroy() {
    _destroyed = true;
    if (_chartInstance) {
      try { _chartInstance.destroy(); } catch {}
      _chartInstance = null;
    }
    if (_pulseTimer) { clearTimeout(_pulseTimer); _pulseTimer = null; }
    if (_searchDebounce) { clearTimeout(_searchDebounce); _searchDebounce = null; }
    if (_rulesSearchDebounce) { clearTimeout(_rulesSearchDebounce); _rulesSearchDebounce = null; }
    if (_autoRefreshTimer) { clearInterval(_autoRefreshTimer); _autoRefreshTimer = null; }
    if (_socketHandler && window.ALPSocket) {
      window.ALPSocket.off('admin:antibot:pulse', _socketHandler);
      _socketHandler = null;
    }
    closeDrawer();
  }

  // ── UI Wiring ──────────────────────────────────────────────────────────────
  function wireStaticEvents() {
    document.querySelectorAll('.ab-subtab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('.ab-range-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        _range = btn.dataset.range;
        document.querySelectorAll('.ab-range-btn').forEach(b => b.classList.toggle('active', b === btn));
        const customEl = document.getElementById('ab-custom-dates');
        if (customEl) customEl.style.display = _range === 'custom' ? 'flex' : 'none';
        if (_range !== 'custom') {
          _page = 1;
          loadActiveTab();
        }
      });
    });

    document.getElementById('ab-apply-custom')?.addEventListener('click', () => {
      _customFrom = document.getElementById('ab-date-from')?.value || '';
      _customTo = document.getElementById('ab-date-to')?.value || '';
      if (!_customFrom || !_customTo) {
        window.showToast?.('Select both start and end date/time', 'warning');
        return;
      }
      _page = 1;
      loadActiveTab();
    });

    document.getElementById('ab-live-toggle')?.addEventListener('click', () => {
      _pausedLive = !_pausedLive;
      const btn = document.getElementById('ab-live-toggle');
      const txt = document.getElementById('ab-live-txt');
      if (btn) btn.classList.toggle('is-paused', _pausedLive);
      if (txt) txt.textContent = _pausedLive ? 'Live Paused' : 'Live Sync';
    });

    document.getElementById('ab-add-rule-btn')?.addEventListener('click', () => openRuleModal());
    document.getElementById('ab-rules-add-btn')?.addEventListener('click', () => openRuleModal());
    document.getElementById('ab-reset-rl-btn')?.addEventListener('click', () => openRateResetModal());

    // God retention controls
    document.getElementById('ab-retention-sel')?.addEventListener('change', async (e) => {
      try {
        const res = await window.ALPApi.updateAntibotSettings({ retention_days: e.target.value });
        window.showToast?.(`Telemetry retention updated to ${res.retention_days} days`, 'success');
      } catch (err) {
        window.showToast?.(err.message || 'Failed to update retention', 'error');
      }
    });

    document.getElementById('ab-purge-btn')?.addEventListener('click', async () => {
      const days = document.getElementById('ab-retention-sel')?.value || 30;
      const ok = await window.AlpConfirm?.warn?.({
        title: 'Purge Expired Anti-Bot Telemetry?',
        body: `This permanently removes raw bot events and minute buckets older than ${days} days.`,
        confirmLabel: 'Purge Now',
      });
      if (!ok) return;
      try {
        const res = await window.ALPApi.purgeAntibotEvents(days);
        window.showToast?.(`Purged ${res.deletedEvents || 0} old events & ${res.deletedBuckets || 0} buckets`, 'success');
        loadActiveTab();
      } catch (err) {
        window.showToast?.(err.message || 'Purge failed', 'error');
      }
    });

    // Top offenders toggle (IPs vs /24 Subnets)
    document.querySelectorAll('#ab-offenders-toggle .ab-mini-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        _offendersView = btn.dataset.view;
        document.querySelectorAll('#ab-offenders-toggle .ab-mini-btn').forEach(b => b.classList.toggle('active', b === btn));
        renderOffenders();
      });
    });

    // Combinable Traffic Filters
    document.getElementById('ab-f-action')?.addEventListener('change', (e) => { _fAction = e.target.value; _page = 1; loadEvents(); });
    document.getElementById('ab-f-reason')?.addEventListener('change', (e) => { _fReason = e.target.value; _page = 1; loadEvents(); });
    document.getElementById('ab-f-source')?.addEventListener('change', (e) => { _fSource = e.target.value; _page = 1; loadEvents(); });
    document.getElementById('ab-f-country')?.addEventListener('change', (e) => { _fCountry = e.target.value; _page = 1; loadEvents(); });
    document.getElementById('ab-f-query')?.addEventListener('input', (e) => {
      _fQuery = e.target.value;
      clearTimeout(_searchDebounce);
      _searchDebounce = setTimeout(() => { _page = 1; loadEvents(); }, 280);
    });

    document.getElementById('ab-clear-filters-btn')?.addEventListener('click', () => {
      _fAction = 'all'; _fReason = 'all'; _fSource = 'all'; _fCountry = 'all'; _fQuery = ''; _page = 1;
      ['ab-f-action', 'ab-f-reason', 'ab-f-source', 'ab-f-country'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = 'all';
      });
      const qEl = document.getElementById('ab-f-query');
      if (qEl) qEl.value = '';
      loadEvents();
    });

    document.getElementById('ab-export-csv-btn')?.addEventListener('click', () => {
      const url = window.ALPApi.getAntibotExportUrl({
        ...buildScopeParams(),
        action: _fAction !== 'all' ? _fAction : undefined,
        reason: _fReason !== 'all' ? _fReason : undefined,
        source: _fSource !== 'all' ? _fSource : undefined,
        country: _fCountry !== 'all' ? _fCountry : undefined,
        q: _fQuery.trim() || undefined,
      });
      window.open(url, '_blank', 'noopener');
    });

    // Sortable headers
    document.querySelectorAll('.ab-th-sort').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (_sortCol === col) _sortDir = _sortDir === 'desc' ? 'asc' : 'desc';
        else { _sortCol = col; _sortDir = 'desc'; }
        _page = 1;
        loadEvents();
      });
    });

    // Rules tab filters
    document.querySelectorAll('#ab-rules-type-tabs .ab-mini-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        _rulesTypeFilter = btn.dataset.type;
        document.querySelectorAll('#ab-rules-type-tabs .ab-mini-btn').forEach(b => b.classList.toggle('active', b === btn));
        loadRules();
      });
    });

    document.getElementById('ab-rules-expired-cb')?.addEventListener('change', (e) => {
      _rulesIncludeExpired = !!e.target.checked;
      loadRules();
    });

    document.getElementById('ab-rules-search')?.addEventListener('input', (e) => {
      _rulesQuery = e.target.value;
      clearTimeout(_rulesSearchDebounce);
      _rulesSearchDebounce = setTimeout(loadRules, 250);
    });

    // Drawer close
    document.getElementById('ab-drawer-close')?.addEventListener('click', closeDrawer);
    document.getElementById('ab-drawer-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'ab-drawer-backdrop') closeDrawer();
    });
  }

  function switchTab(tab, skipLoad = false) {
    _activeTab = tab === 'rules' ? 'rules' : 'overview';
    document.querySelectorAll('.ab-subtab').forEach(b => b.classList.toggle('active', b.dataset.tab === _activeTab));
    const ov = document.getElementById('ab-panel-overview');
    const ru = document.getElementById('ab-panel-rules');
    if (ov) ov.style.display = _activeTab === 'overview' ? '' : 'none';
    if (ru) ru.style.display = _activeTab === 'rules' ? '' : 'none';
    if (!skipLoad) loadActiveTab();
  }

  async function loadActiveTab() {
    if (_activeTab === 'rules') {
      await Promise.all([loadRules(), loadOverview(true)]);
    } else {
      await Promise.all([loadOverview(), loadEvents()]);
    }
  }

  async function loadWebsites() {
    try {
      const res = await window.ALPApi.getWebsites();
      _websites = res.websites || res || [];
      if (window.ALPWebsiteSelect) {
        window.ALPWebsiteSelect.create({
          containerId: 'ab-website-container',
          hiddenInputId: 'ab-website-hidden',
          websites: _websites,
          placeholder: 'All Websites',
          selectedValue: _selectedSite,
          onChange: (val) => {
            _selectedSite = val || '';
            _page = 1;
            loadActiveTab();
          },
        });
      }
    } catch {}
  }

  // ── Overview, KPIs, Chart & Intel Cards ────────────────────────────────────
  async function loadOverview(silent = false) {
    try {
      const data = await window.ALPApi.getAntibotOverview(buildScopeParams());
      if (_destroyed || !data) return;
      _overviewData = data;

      const totalRules = (data.kpis?.active_allow_rules || 0) + (data.kpis?.active_block_rules || 0);
      const pill = document.getElementById('ab-rules-pill');
      if (pill) pill.textContent = String(totalRules);

      const retSel = document.getElementById('ab-retention-sel');
      if (retSel && data.settings?.retention_days) {
        retSel.value = String(data.settings.retention_days);
      }

      renderKpis(data.kpis || {});
      renderChart(data.series || []);
      renderReasons(data.reasons || []);
      renderOffenders();
      populateCountryOptions(data.countries || []);
    } catch (err) {
      if (!silent) window.showToast?.(err.message || 'Failed to load Anti-Bot overview', 'error');
    }
  }

  function renderKpis(k) {
    const mount = document.getElementById('ab-kpis-mount');
    if (!mount) return;
    const cards = [
      { label: 'Requests Seen',     value: (k.requests_seen || 0).toLocaleString(), color: '#60a5fa', sub: `${(k.active_allow_rules || 0)} allow · ${(k.active_block_rules || 0)} block rules` },
      { label: 'Cloaked / Blocked', value: (k.total_blocked || 0).toLocaleString(), color: '#ef4444', sub: `${(k.rate_limited || 0).toLocaleString()} rate-limited` },
      { label: 'JS Challenged',     value: (k.challenged || 0).toLocaleString(),    color: '#f59e0b', sub: 'Interstitial browser checks' },
      { label: 'Allowed Passes',    value: (k.allowed || 0).toLocaleString(),       color: '#10b981', sub: 'Clean cookie / manual allow' },
      { label: 'Block Rate',        value: `${k.block_rate ?? 0}%`,                 color: '#8b5cf6', sub: 'Mitigated share of traffic' },
    ];
    if (window.AlpStats?.render) {
      mount.innerHTML = window.AlpStats.render(cards, { minWidth: 165 });
    } else {
      mount.innerHTML = cards.map(c => `<div class="ab-kpi-fallback"><strong>${esc(c.value)}</strong><span>${esc(c.label)}</span></div>`).join('');
    }
  }

  function renderChart(series) {
    const canvas = document.getElementById('ab-trend-chart');
    if (!canvas || typeof Chart === 'undefined') return;
    if (_chartInstance) {
      try { _chartInstance.destroy(); } catch {}
      _chartInstance = null;
    }

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const tickColor = isLight ? '#475569' : '#94a3b8';
    const gridColor = isLight ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.06)';

    const labels = series.map(s => {
      const raw = String(s.bucket || '');
      if (raw.length === 10) return raw.slice(5);
      const d = new Date(raw);
      return isNaN(d.getTime()) ? raw : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    });

    _chartInstance = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels.length ? labels : ['No data'],
        datasets: [
          {
            label: 'Blocked / Cloaked',
            data: series.length ? series.map(s => s.blocked || 0) : [0],
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239,68,68,0.16)',
            fill: true, tension: 0.35, borderWidth: 2, pointRadius: 2, pointHoverRadius: 5,
          },
          {
            label: 'Challenged',
            data: series.length ? series.map(s => s.challenged || 0) : [0],
            borderColor: '#f59e0b',
            backgroundColor: 'rgba(245,158,11,0.12)',
            fill: true, tension: 0.35, borderWidth: 2, pointRadius: 2, pointHoverRadius: 5,
          },
          {
            label: 'Allowed',
            data: series.length ? series.map(s => s.allowed || 0) : [0],
            borderColor: '#10b981',
            backgroundColor: 'rgba(16,185,129,0.10)',
            fill: true, tension: 0.35, borderWidth: 2, pointRadius: 2, pointHoverRadius: 5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { color: gridColor }, ticks: { color: tickColor, font: { size: 11 }, maxTicksLimit: 10 } },
          y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: tickColor, font: { size: 11 }, precision: 0 } },
        },
      },
    });
  }

  function renderReasons(reasons) {
    const el = document.getElementById('ab-reasons-list');
    if (!el) return;
    if (!reasons.length) {
      el.innerHTML = `<div class="ab-empty-cell">No triggered rules recorded in this window yet</div>`;
      return;
    }
    el.innerHTML = reasons.slice(0, 8).map(r => `
      <button type="button" class="ab-reason-row" data-reason="${esc(r.reason)}" title="Filter traffic log by ${esc(r.label)}">
        <div class="ab-reason-top">
          <span class="ab-reason-name">${esc(r.label)}</span>
          <span class="ab-reason-stat">${Number(r.hits).toLocaleString()} hits · ${r.pct}%</span>
        </div>
        <div class="ab-reason-bar">
          <div class="ab-reason-fill" style="width:${Math.min(100, Math.max(4, r.pct))}%"></div>
        </div>
      </button>
    `).join('');

    el.querySelectorAll('.ab-reason-row').forEach(btn => {
      btn.addEventListener('click', () => {
        _fReason = btn.dataset.reason;
        const sel = document.getElementById('ab-f-reason');
        if (sel) {
          if (!Array.from(sel.options).some(o => o.value === _fReason)) {
            const opt = document.createElement('option');
            opt.value = _fReason;
            opt.textContent = _fReason;
            sel.appendChild(opt);
          }
          sel.value = _fReason;
        }
        _page = 1;
        loadEvents();
        document.getElementById('ab-events-tbody')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }

  function renderOffenders() {
    const el = document.getElementById('ab-offenders-list');
    if (!el || !_overviewData) return;

    if (_offendersView === 'subnets') {
      const list = _overviewData.top_subnets || [];
      if (!list.length) {
        el.innerHTML = `<div class="ab-empty-cell">No blocked subnets in this window</div>`;
        return;
      }
      el.innerHTML = list.map(s => `
        <div class="ab-off-row">
          <div class="ab-off-main">
            <div class="ab-off-ip">
              ${countryHtml(s.country)}
              <span>${esc(s.subnet)}</span>
              <span class="ab-badge ab-badge--muted">${s.unique_ips} IP${s.unique_ips > 1 ? 's' : ''}</span>
            </div>
            <div class="ab-off-meta">
              <span><strong>${Number(s.total_hits).toLocaleString()}</strong> hits</span>
              <span>Top: ${esc(s.top_reason_label)}</span>
              <span>${timeAgo(s.last_seen)}</span>
            </div>
          </div>
          <div class="ab-off-actions">
            ${canAct('create') ? `<button type="button" class="btn btn-danger btn-sm" data-block-target="${esc(s.subnet)}">Block CIDR</button>` : ''}
          </div>
        </div>
      `).join('');

      el.querySelectorAll('[data-block-target]').forEach(b => {
        b.addEventListener('click', () => openRuleModal({ rule_type: 'block', target: b.dataset.blockTarget }));
      });
      return;
    }

    const list = _overviewData.top_offenders || [];
    if (!list.length) {
      el.innerHTML = `<div class="ab-empty-cell">No blocked / cloaked offender IPs in this window</div>`;
      return;
    }

    el.innerHTML = list.map(o => {
      const stateBadge = o.rule_state === 'allow'
        ? '<span class="ab-badge ab-badge--success">Allowlisted</span>'
        : o.rule_state === 'block'
        ? '<span class="ab-badge ab-badge--danger">Blocked Rule</span>'
        : '';
      return `
        <div class="ab-off-row">
          <div class="ab-off-main">
            <div class="ab-off-ip">
              ${countryHtml(o.country)}
              <span>${esc(o.ip)}</span>
              ${stateBadge}
            </div>
            <div class="ab-off-meta">
              <span><strong>${Number(o.total_hits).toLocaleString()}</strong> hits</span>
              <span>${esc(o.top_reason_label)}</span>
              <span>${timeAgo(o.last_seen)}</span>
            </div>
          </div>
          <div class="ab-off-actions">
            <button type="button" class="btn btn-outline btn-sm" data-filter-ip="${esc(o.ip)}" title="Filter log by this IP">Filter</button>
            ${canAct('create') && o.rule_state !== 'block' ? `<button type="button" class="btn btn-danger btn-sm" data-block-ip="${esc(o.ip)}">Block</button>` : ''}
            ${canAct('reset') ? `<button type="button" class="btn btn-secondary btn-sm" data-reset-ip="${esc(o.ip)}" title="Reset rate limit">⏱️</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    el.querySelectorAll('[data-filter-ip]').forEach(b => {
      b.addEventListener('click', () => {
        _fQuery = b.dataset.filterIp;
        const qEl = document.getElementById('ab-f-query');
        if (qEl) qEl.value = _fQuery;
        _page = 1;
        loadEvents();
        document.getElementById('ab-events-tbody')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
    el.querySelectorAll('[data-block-ip]').forEach(b => {
      b.addEventListener('click', () => openRuleModal({ rule_type: 'block', target: b.dataset.blockIp }));
    });
    el.querySelectorAll('[data-reset-ip]').forEach(b => {
      b.addEventListener('click', () => openRateResetModal(b.dataset.resetIp));
    });
  }

  function populateCountryOptions(countries) {
    const sel = document.getElementById('ab-f-country');
    if (!sel) return;
    const prev = _fCountry;
    sel.innerHTML = `<option value="all">All Countries</option>` +
      countries.map(c => `<option value="${esc(c.country)}">${esc(c.country)} (${Number(c.hits).toLocaleString()})</option>`).join('');
    if (prev && Array.from(sel.options).some(o => o.value === prev)) {
      sel.value = prev;
    }
  }

  // ── Traffic Log Table ──────────────────────────────────────────────────────
  async function loadEvents(silent = false) {
    try {
      const data = await window.ALPApi.getAntibotEvents({
        ...buildScopeParams(),
        action: _fAction !== 'all' ? _fAction : undefined,
        reason: _fReason !== 'all' ? _fReason : undefined,
        source: _fSource !== 'all' ? _fSource : undefined,
        country: _fCountry !== 'all' ? _fCountry : undefined,
        q: _fQuery.trim() || undefined,
        sort: _sortCol,
        dir: _sortDir,
        page: _page,
        limit: _limit,
      });
      if (_destroyed || !data) return;
      _eventsData = data;
      renderEventsTable(data);
    } catch (err) {
      if (!silent) window.showToast?.(err.message || 'Failed to load traffic log', 'error');
    }
  }

  function renderEventsTable(data) {
    const tbody = document.getElementById('ab-events-tbody');
    const pagEl = document.getElementById('ab-pagination');
    const subEl = document.getElementById('ab-events-subtitle');
    if (!tbody) return;

    const events = data.events || [];
    if (subEl) {
      subEl.textContent = `${Number(data.total || 0).toLocaleString()} matching records · click any row for full IP & signal drill-down`;
    }

    if (!events.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="ab-empty-cell">No matching anti-bot decisions found for the active filters</td></tr>`;
    } else {
      tbody.innerHTML = events.map(ev => {
        const am = ACTION_META[ev.action] || ACTION_META.blocked;
        return `
          <tr class="ab-event-row" data-event-id="${ev.id}">
            <td title="${esc(ev.created_at)}">${timeAgo(ev.created_at)}</td>
            <td><span class="ab-badge ${am.cls}">${am.icon} ${esc(am.label)}</span></td>
            <td>
              <div class="ab-mono" style="font-weight:600;">${esc(ev.ip_address)}</div>
              <div style="font-size:11px;color:var(--text-muted);">${countryHtml(ev.country)}${ev.city ? ` · ${esc(ev.city)}` : ''}</div>
            </td>
            <td>
              <div style="font-size:12px;font-weight:600;">${esc(ev.website_name || ev.host || '—')}</div>
              <div class="ab-path-cell" title="${esc(ev.path)}">${esc(ev.path || '/')}</div>
            </td>
            <td><span class="ab-badge ab-badge--muted">${esc(ev.reason_label || ev.reason)}</span></td>
            <td style="font-size:11.5px;color:var(--text-secondary);">${esc(SOURCE_LABELS[ev.source] || ev.source)}</td>
            <td class="ab-mono"><strong>${Number(ev.hit_count || 1).toLocaleString()}×</strong></td>
            <td><button type="button" class="btn btn-outline btn-sm">Inspect</button></td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('.ab-event-row').forEach(tr => {
        tr.addEventListener('click', () => openEventDrawer(tr.dataset.eventId));
      });
    }

    if (pagEl) {
      const page = data.page || 1;
      const pages = data.pages || 1;
      pagEl.innerHTML = `
        <span>Page <strong>${page}</strong> of <strong>${pages}</strong> · ${Number(data.total || 0).toLocaleString()} total rows</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-outline btn-sm" id="ab-prev-page" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
          <button type="button" class="btn btn-outline btn-sm" id="ab-next-page" ${page >= pages ? 'disabled' : ''}>Next →</button>
        </div>
      `;
      document.getElementById('ab-prev-page')?.addEventListener('click', () => { _page = Math.max(1, page - 1); loadEvents(); });
      document.getElementById('ab-next-page')?.addEventListener('click', () => { _page = Math.min(pages, page + 1); loadEvents(); });
    }
  }

  // ── Slide-Over Event Drill-Down Drawer ─────────────────────────────────────
  async function openEventDrawer(eventId) {
    const backdrop = document.getElementById('ab-drawer-backdrop');
    const body = document.getElementById('ab-drawer-body');
    const title = document.getElementById('ab-drawer-title');
    if (!backdrop || !body) return;

    backdrop.style.display = 'flex';
    body.innerHTML = `<div class="ab-empty-cell">Loading event details…</div>`;

    try {
      const data = await window.ALPApi.getAntibotEventDetail(eventId);
      if (_destroyed) return;
      const ev = data.event;
      if (title) title.textContent = `${ev.ip_address} · ${ev.reason_label || ev.reason}`;

      const sig = ev.signals_parsed || {};
      const flagsHtml = Array.isArray(sig.flags) && sig.flags.length
        ? sig.flags.map(([k, v]) => `<span class="ab-sig-chip${v ? ' is-flag' : ''}">${esc(k)}: ${v ? 'TRIGGERED' : 'ok'}</span>`).join('')
        : '<span style="font-size:12px;color:var(--text-muted);">No JS fingerprint payload recorded</span>';

      const extraSig = ['sc', 'tz', 'lang', 'target', 'rule_id']
        .filter(k => sig[k] != null && sig[k] !== '')
        .map(k => `<span class="ab-sig-chip">${esc(k)}: ${esc(sig[k])}</span>`).join('');

      const am = ACTION_META[ev.action] || ACTION_META.blocked;
      const kvRows = window.AlpKV?.render([
        { label: 'Request ID', value: `<span class="ab-mono">${esc(ev.request_id)}</span>`, htmlValue: true },
        { label: 'Timestamp',  value: new Date(ev.created_at).toLocaleString() },
        { label: 'Action',     value: `<span class="ab-badge ${am.cls}">${am.icon} ${esc(am.label)}</span>`, htmlValue: true },
        { label: 'Rule / Reason', value: ev.reason_label || ev.reason },
        { label: 'Gate Layer', value: SOURCE_LABELS[ev.source] || ev.source },
        { label: 'IP & Subnet', value: `${ev.ip_address} (${ev.subnet24 || '—'})` },
        { label: 'Geo',        value: [ev.city, ev.country].filter(Boolean).join(', ') || 'Unknown' },
        { label: 'Target',     value: `${ev.website_name || ev.host || '—'} · ${ev.path || '/'}` },
        { label: 'Coalesced Hits', value: `${ev.hit_count || 1}×` },
      ]) || '';

      const recentHtml = (data.recent_ip_events || []).map(r => {
        const rm = ACTION_META[r.action] || ACTION_META.blocked;
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border-subtle);font-size:12px;">
            <div>
              <span class="ab-badge ${rm.cls}" style="font-size:10px;padding:2px 7px;">${esc(rm.label)}</span>
              <span style="margin-left:6px;">${esc(r.reason_label || r.reason)}</span>
              <span class="ab-mono" style="margin-left:6px;color:var(--text-muted);">${esc(r.path)}</span>
            </div>
            <span style="color:var(--text-muted);white-space:nowrap;">${r.hit_count || 1}× · ${timeAgo(r.created_at)}</span>
          </div>
        `;
      }).join('') || '<div style="font-size:12px;color:var(--text-muted);">No other events from this IP</div>';

      const sessHtml = (data.matching_sessions || []).length
        ? data.matching_sessions.map(s => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border-subtle);font-size:12px;">
              <div>
                <strong>${esc(s.website_name || 'Website')}</strong>
                <span class="ab-mono" style="color:var(--text-muted);margin-left:6px;">${esc(s.current_page || '/')}</span>
              </div>
              <button type="button" class="btn btn-outline btn-sm ab-open-sess" data-sid="${esc(s.id)}">Open Session</button>
            </div>
          `).join('')
        : '<div style="font-size:12px;color:var(--text-muted);">No tracked visitor sessions from this IP</div>';

      body.innerHTML = `
        <div class="ab-drawer-section">
          <div class="ab-drawer-sec-title">Quick Mitigations (${esc(ev.ip_address)})</div>
          <div class="ab-drawer-actions">
            ${canAct('create') ? `
              <button type="button" class="btn btn-primary btn-sm" id="ab-d-allow">✅ Allowlist IP</button>
              <button type="button" class="btn btn-danger btn-sm" id="ab-d-block">⛔ Block IP</button>
              ${ev.subnet24 ? `<button type="button" class="btn btn-danger btn-sm" id="ab-d-block24">⛔ Block ${esc(ev.subnet24)}</button>` : ''}
            ` : ''}
            ${canAct('reset') ? `<button type="button" class="btn btn-secondary btn-sm" id="ab-d-reset">⏱️ Clear Rate Limit</button>` : ''}
          </div>
        </div>

        <div class="ab-drawer-section">${kvRows}</div>

        <div class="ab-drawer-section">
          <div class="ab-drawer-sec-title">User-Agent</div>
          <div class="ab-drawer-ua">${esc(ev.user_agent || '(empty user-agent)')}</div>
        </div>

        <div class="ab-drawer-section">
          <div class="ab-drawer-sec-title">Detection Signals</div>
          <div>${flagsHtml}${extraSig}</div>
        </div>

        <div class="ab-drawer-section">
          <div class="ab-drawer-sec-title">Correlated Visitor Sessions</div>
          ${sessHtml}
        </div>

        <div class="ab-drawer-section">
          <div class="ab-drawer-sec-title">Recent Activity From This IP (${(data.recent_ip_events || []).length})</div>
          ${recentHtml}
        </div>
      `;

      document.getElementById('ab-d-allow')?.addEventListener('click', () => openRuleModal({ rule_type: 'allow', target: ev.ip_address, website_id: ev.website_id }));
      document.getElementById('ab-d-block')?.addEventListener('click', () => openRuleModal({ rule_type: 'block', target: ev.ip_address, website_id: ev.website_id }));
      document.getElementById('ab-d-block24')?.addEventListener('click', () => openRuleModal({ rule_type: 'block', target: ev.subnet24, website_id: ev.website_id }));
      document.getElementById('ab-d-reset')?.addEventListener('click', () => openRateResetModal(ev.ip_address, ev.website_id));
      body.querySelectorAll('.ab-open-sess').forEach(b => {
        b.addEventListener('click', () => {
          closeDrawer();
          window.SessionDrawer?.open?.(b.dataset.sid);
        });
      });
    } catch (err) {
      body.innerHTML = `<div class="ab-empty-cell" style="color:var(--color-danger);">${esc(err.message || 'Failed to load details')}</div>`;
    }
  }

  function closeDrawer() {
    const backdrop = document.getElementById('ab-drawer-backdrop');
    if (backdrop) backdrop.style.display = 'none';
  }

  // ── Rules Tab & Rule / Rate-Reset Modals ───────────────────────────────────
  async function loadRules(silent = false) {
    try {
      const data = await window.ALPApi.getAntibotRules({
        website_id: _selectedSite || undefined,
        rule_type: _rulesTypeFilter !== 'all' ? _rulesTypeFilter : undefined,
        include_expired: _rulesIncludeExpired ? '1' : undefined,
        q: _rulesQuery.trim() || undefined,
      });
      if (_destroyed) return;
      _rulesData = data.rules || [];
      renderRulesTable();
    } catch (err) {
      if (!silent) window.showToast?.(err.message || 'Failed to load rules', 'error');
    }
  }

  function renderRulesTable() {
    const tbody = document.getElementById('ab-rules-tbody');
    if (!tbody) return;
    if (!_rulesData.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="ab-empty-cell">No manual Allowlist or Blocklist rules configured yet</td></tr>`;
      return;
    }

    const canEdit = canAct('edit');
    const canDel = canAct('delete');

    tbody.innerHTML = _rulesData.map(r => `
      <tr>
        <td>
          <span class="ab-badge ${r.rule_type === 'allow' ? 'ab-badge--success' : 'ab-badge--danger'}">
            ${r.rule_type === 'allow' ? '✅ ALLOW' : '⛔ BLOCK'}
          </span>
        </td>
        <td class="ab-mono" style="font-weight:700;">${esc(r.target)}</td>
        <td>${esc(r.website_name || 'All My Sites')}</td>
        <td style="max-width:240px;">${esc(r.reason || '—')}</td>
        <td style="font-size:12px;color:var(--text-secondary);">${esc(r.created_by_username || '—')}</td>
        <td class="ab-mono">${Number(r.hit_count || 0).toLocaleString()}</td>
        <td>${formatCountdown(r.expires_at, r.is_expired)}</td>
        <td style="white-space:nowrap;">
          ${canEdit ? `<button type="button" class="btn btn-outline btn-sm ab-rule-edit" data-id="${r.id}">Edit</button>` : ''}
          ${canDel ? `<button type="button" class="btn btn-danger btn-sm ab-rule-del" data-id="${r.id}" data-target="${esc(r.target)}" style="margin-left:4px;">Remove</button>` : ''}
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.ab-rule-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const rule = _rulesData.find(x => String(x.id) === String(btn.dataset.id));
        if (rule) openRuleModal(rule, /* isEdit */ true);
      });
    });

    tbody.querySelectorAll('.ab-rule-del').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ok = await window.AlpConfirm?.danger?.({
          title: `Remove rule ${btn.dataset.target}?`,
          body: 'This will take effect immediately on the panel and on VPS sidecars within 30 seconds.',
          confirmLabel: 'Remove Rule',
        });
        if (!ok) return;
        try {
          await window.ALPApi.deleteAntibotRule(btn.dataset.id, 'Removed from Anti-Bot Shield');
          window.showToast?.('Rule removed', 'success');
          loadActiveTab();
        } catch (err) {
          window.showToast?.(err.message || 'Failed to remove rule', 'error');
        }
      });
    });
  }

  function describeCidrImpact(target) {
    const m = String(target || '').trim().match(/^([^/]+)\/(\d{1,3})$/);
    if (!m) return '';
    const bits = parseInt(m[2], 10);
    if (m[1].includes(':') || isNaN(bits)) return `IPv6 CIDR /${bits}`;
    const count = Math.pow(2, 32 - bits);
    return `Covers ${count.toLocaleString()} IPv4 addresses (/${bits})`;
  }

  function openRuleModal(prefill = {}, isEdit = false) {
    const ruleType = prefill.rule_type || 'block';
    const target = prefill.target || '';
    const websiteId = prefill.website_id ? String(prefill.website_id) : (_selectedSite || '');
    const reason = prefill.reason || '';

    const siteOpts = `<option value="">All My Websites</option>` +
      _websites.map(w => `<option value="${w.id}" ${String(w.id) === websiteId ? 'selected' : ''}>${esc(w.name)}</option>`).join('');

    window.showModal({
      title: isEdit ? `Edit Rule · ${target}` : '🛡️ Add Anti-Bot IP / CIDR Rule',
      confirmText: isEdit ? 'Save Changes' : 'Apply Rule',
      type: ruleType === 'block' ? 'danger' : 'success',
      content: `
        <div class="form-group">
          <label>Rule Action</label>
          <select id="abm-type" class="form-select">
            <option value="block" ${ruleType === 'block' ? 'selected' : ''}>⛔ Blocklist (Deny / Cloak matching traffic)</option>
            <option value="allow" ${ruleType === 'allow' ? 'selected' : ''}>✅ Allowlist (Bypass bot gate &amp; blocklists)</option>
          </select>
        </div>
        <div class="form-group">
          <label>IP Address or CIDR Range</label>
          <input type="text" id="abm-target" class="form-input" value="${esc(target)}" placeholder="e.g. 203.0.113.45 or 203.0.113.0/24" ${isEdit ? 'disabled' : ''} />
          <div id="abm-cidr-hint" style="font-size:11px;color:var(--text-muted);margin-top:5px;">Supports IPv4 (/16–/32) and IPv6 (/32–/128)</div>
        </div>
        ${!isEdit ? `
        <div class="form-group">
          <label>Website Scope</label>
          <select id="abm-site" class="form-select">${siteOpts}</select>
        </div>` : ''}
        <div class="form-group">
          <label>Expiration</label>
          <select id="abm-duration" class="form-select">
            <option value="1h">1 Hour</option>
            <option value="6h">6 Hours</option>
            <option value="24h" selected>24 Hours (Recommended default)</option>
            <option value="7d">7 Days</option>
            <option value="30d">30 Days</option>
            <option value="permanent">Permanent (Manual removal only)</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>Reason (Required for audit trail)</label>
          <input type="text" id="abm-reason" class="form-input" value="${esc(reason)}" placeholder="e.g. Scraper flood on /login or QA test office IP" />
        </div>
      `,
      onConfirm: async () => {
        const nextType = document.getElementById('abm-type')?.value || 'block';
        const nextTarget = document.getElementById('abm-target')?.value?.trim() || target;
        const nextSite = document.getElementById('abm-site')?.value || '';
        const duration = document.getElementById('abm-duration')?.value || '24h';
        const nextReason = document.getElementById('abm-reason')?.value?.trim() || '';

        if (!nextTarget) { window.showToast?.('Enter an IP address or CIDR range', 'warning'); return false; }
        if (!nextReason) { window.showToast?.('Reason is required', 'warning'); return false; }

        if (nextType === 'block') {
          const impact = describeCidrImpact(nextTarget);
          const ok = await window.AlpConfirm?.danger?.({
            title: `Confirm Blocklist Rule: ${nextTarget}`,
            body: `<strong>Target:</strong> ${esc(nextTarget)}<br><strong>Duration:</strong> ${esc(duration)}${impact ? `<br><strong>Range Scope:</strong> ${esc(impact)}` : ''}<br><br>Matching visitors will be blocked/cloaked immediately.`,
            htmlBody: true,
            confirmLabel: 'Confirm Block',
          });
          if (!ok) return false;
        }

        try {
          if (isEdit) {
            await window.ALPApi.updateAntibotRule(prefill.id, { rule_type: nextType, duration, reason: nextReason });
            window.showToast?.('Rule updated', 'success');
          } else {
            await window.ALPApi.createAntibotRule({
              rule_type: nextType,
              target: nextTarget,
              website_id: nextSite || null,
              duration,
              reason: nextReason,
            });
            window.showToast?.(`${nextType === 'allow' ? 'Allowlist' : 'Blocklist'} rule added for ${nextTarget}`, 'success');
          }
          loadActiveTab();
        } catch (err) {
          window.showToast?.(err.message || 'Failed to save rule', 'error');
          return false;
        }
      },
    });

    setTimeout(() => {
      const inp = document.getElementById('abm-target');
      const hint = document.getElementById('abm-cidr-hint');
      if (inp && hint) {
        const updateHint = () => {
          const info = describeCidrImpact(inp.value);
          hint.textContent = info || 'Supports exact IPs, IPv4 CIDR (/16–/32), and IPv6 CIDR (/32–/128)';
        };
        inp.addEventListener('input', updateHint);
        updateHint();
      }
    }, 30);
  }

  function openRateResetModal(prefillIp = '', prefillSiteId = null) {
    const siteId = prefillSiteId ? String(prefillSiteId) : (_selectedSite || '');
    const siteOpts = `<option value="">All My Websites</option>` +
      _websites.map(w => `<option value="${w.id}" ${String(w.id) === siteId ? 'selected' : ''}>${esc(w.name)}</option>`).join('');

    window.showModal({
      title: '⏱️ Reset IP Rate-Limit Counter',
      confirmText: 'Reset Counter',
      type: 'warning',
      content: `
        <p style="font-size:13px;color:var(--text-secondary);margin-top:0;">Clears temporary rate-limit blocks and hit counters if a legitimate visitor was throttled.</p>
        <div class="form-group">
          <label>Visitor IP Address</label>
          <input type="text" id="abrl-ip" class="form-input" value="${esc(prefillIp)}" placeholder="e.g. 203.0.113.45" />
        </div>
        <div class="form-group">
          <label>Website Scope</label>
          <select id="abrl-site" class="form-select">${siteOpts}</select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>Reason (Required for audit trail)</label>
          <input type="text" id="abrl-reason" class="form-input" placeholder="e.g. Legitimate user retried OTP too quickly" />
        </div>
      `,
      onConfirm: async () => {
        const ip = document.getElementById('abrl-ip')?.value?.trim() || '';
        const site = document.getElementById('abrl-site')?.value || '';
        const reason = document.getElementById('abrl-reason')?.value?.trim() || '';
        if (!ip) { window.showToast?.('Enter an IP address', 'warning'); return false; }
        if (!reason) { window.showToast?.('Reason is required', 'warning'); return false; }
        try {
          const res = await window.ALPApi.resetAntibotRateLimit({
            ip_address: ip,
            website_id: site || null,
            reason,
          });
          window.showToast?.(res.message || 'Rate-limit counter cleared', 'success');
        } catch (err) {
          window.showToast?.(err.message || 'Reset failed', 'error');
          return false;
        }
      },
    });
  }

  return { render, init, destroy };
})();

window.AntiBotPage = AntiBotPage;
