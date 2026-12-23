/**
 * ALP — Scrapers Hub Page (`#/scrapers`)
 *
 * Modular scraper control center connecting the ALP VPS Panel to the Windows RDP
 * Scraper Worker:
 *  - Remote RDP Credential Storage & 1-Click Automated Provisioning (Git + Python + Playwright + Worker)
 *  - Automatic PowerShell OpenSSH 1-Line Activator if a fresh Windows RDP only has Port 3389 open
 *  - RocketReach Sign-In Browser Launcher & Proxy Manager / Reachability Tester
 *  - 2-Step Company Search Preview + People Search Launcher with Live Terminal & Stop-and-Save
 *  - 24/7 Cloud Runs Vault & Interactive Leads Explorer (Search, Email/Phone filters, 1-Click Copy, CSV/JSON/HTML Exports)
 */
const ScrapersPage = (() => {
  'use strict';

  let _state = {
    activeScraper: 'rocketreach',
    worker: {
      online: false,
      hostname: '',
      ip: '',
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
      },
    },
    rdp: {
      configured: false,
      host: '',
      port: 22,
      username: 'Administrator',
      hasPassword: false,
      passwordHint: '',
      baseDir: 'C:\\Outlawz\\Scrapers',
      repoUrl: 'https://github.com/drzed19999-alt/rocketreach.co-scraper.git',
      panelUrl: window.location.origin,
      workerTokenHint: '',
    },
    runs: [],
    mode: 'company', // 'company' | 'people'
    companyMatches: [],
    selectedPick: 1,
    searchingCompanies: false,
    exploredRun: null, // full run with company + contacts
    leadFilterText: '',
    leadNeedEmail: false,
    leadNeedPhone: false,
  };

  let _term = null;
  let _socketHandlers = [];
  let _permListener = null;
  let _remoteBrowserOpen = false;
  let _remoteBrowserForLogin = false;
  let _lastFrame = null;
  let _lastWheelSentAt = 0;

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function canAct(action) {
    return !window.ALPAuth || !window.ALPAuth.canAct || window.ALPAuth.canAct('scrapers', action);
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  // ─── Initial Shell Render ──────────────────────────────────────────────────

  function render() {
    return `
      <div class="scrapers-page page-enter">
        <!-- Header -->
        <div class="page-header" style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;">
          <div class="ph" style="--ph-accent:#D4AF37;--ph-glow:rgba(212,175,55,0.45)">
            <div class="ph-eyebrow"><span class="ph-eyebrow-dot"></span>TOOLS · SCRAPERS HUB</div>
            <h1 class="ph-title"><span class="ph-title-glyph">$</span><span class="ph-title-text">Scrapers</span></h1>
            <p class="ph-sub">Remote Windows RDP browser automation <span class="ph-sub-sep">·</span> Live terminal &amp; 24/7 Cloud Leads Vault</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.refresh()">↻ Refresh</button>
            ${canAct('manage-worker') ? `
              <button type="button" class="btn btn-primary" onclick="ScrapersPage.openRdpSetupModal()">⚙ RDP Credentials &amp; Setup</button>
            ` : ''}
          </div>
        </div>

        <!-- Multi-Scraper Provider Strip -->
        <div class="scr-providers">
          <button type="button" class="scr-provider-pill active">
            <span class="scr-provider-dot"></span>
            <span>RocketReach</span>
            <span class="scr-provider-domain">rocketreach.co</span>
          </button>
          <span style="font-size:12px;color:var(--text-tertiary);padding-left:4px;">Modular hub — ready for additional scrapers in <code>C:\\Outlawz\\Scrapers</code></span>
        </div>

        <!-- Dynamic Challenge / Human-Check Banner -->
        <div id="scr-challenge-slot"></div>

        <!-- 3 Telemetry & Control Cards -->
        <div id="scr-status-cards" class="scr-status-grid"></div>

        <!-- 2-Column Workspace: Job Launcher + Embedded Live Console -->
        <div class="scr-workspace">
          <div class="scr-card" id="scr-launcher-card"></div>
          <div class="scr-card scr-term-box">
            <div class="scr-card-head">
              <div>
                <div class="scr-card-eyebrow">Live Execution Stream</div>
                <div class="scr-card-title">RDP Scraper Console</div>
              </div>
              <div id="scr-active-job-controls"></div>
            </div>
            <div id="scr-inline-terminal" style="flex:1;display:flex;flex-direction:column;"></div>
          </div>
        </div>

        <!-- In-Panel Leads Explorer (shown when inspecting a run) -->
        <div id="scr-explorer-slot"></div>

        <!-- Cloud Runs Vault Table -->
        <div class="scr-card">
          <div class="scr-card-head">
            <div>
              <div class="scr-card-eyebrow">24/7 Cloud Vault (VPS Database)</div>
              <div class="scr-card-title">Saved Scrape Runs &amp; Exports</div>
            </div>
            <span id="scr-runs-count" style="font-size:12px;color:var(--text-tertiary);">0 runs</span>
          </div>
          <div id="scr-runs-table" class="scr-runs-table-wrap"></div>
        </div>
      </div>
    `;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  async function init() {
    const termHost = document.getElementById('scr-inline-terminal');
    if (termHost && window.AlpTerminal) {
      _term = window.AlpTerminal.mount(termHost, {
        title: 'rocketreach.co · RDP Worker Stream',
      });
      _term.log('Ready. Connect or provision your Windows RDP node, then start a scrape.', { level: 'info' });
    }

    _paintChallengeBanner();
    _paintStatusCards();
    _paintLauncher();
    _paintRunsTable();

    _bindSockets();
    _permListener = () => {
      _paintStatusCards();
      _paintLauncher();
      _paintRunsTable();
    };
    document.addEventListener('alp:permissions-applied', _permListener);

    await refresh(true);
  }

  function destroy() {
    if (_term) {
      try { _term.destroy(); } catch {}
      _term = null;
    }
    if (window.ALPSocket) {
      for (const [evt, fn] of _socketHandlers) {
        window.ALPSocket.off(evt, fn);
      }
    }
    _socketHandlers = [];
    if (_permListener) {
      document.removeEventListener('alp:permissions-applied', _permListener);
      _permListener = null;
    }
  }

  function _bindSockets() {
    if (!window.ALPSocket) return;
    const on = (evt, fn) => {
      window.ALPSocket.on(evt, fn);
      _socketHandlers.push([evt, fn]);
    };

    on('scraper:status', (workerState) => {
      if (!workerState) return;
      _state.worker = workerState;
      _paintChallengeBanner();
      _paintStatusCards();
      _paintActiveJobControls();

      if (
        _remoteBrowserOpen &&
        _remoteBrowserForLogin &&
        !workerState.challengeActive &&
        !workerState.busy &&
        workerState.rocketreach?.signed_in === true
      ) {
        _remoteBrowserOpen = false;
        _remoteBrowserForLogin = false;
        window.ALPModal?.hideModal?.();
        if (window.showToast) window.showToast('✓ RocketReach Signed In & Ready!', 'success');
      }
    });

    on('scraper:log', (evt) => {
      if (!_term || !evt || !evt.line) return;
      _term.setStatus('running');
      _term.log(evt.line, evt.level ? { level: evt.level } : undefined);
    });

    on('scraper:browser-frame', (frame) => {
      if (!frame || !frame.image) return;
      _lastFrame = frame;
      const img = document.getElementById('scr-rb-img');
      const ph = document.getElementById('scr-rb-placeholder');
      const urlEl = document.getElementById('scr-rb-url');
      if (img) {
        img.src = `data:image/jpeg;base64,${frame.image}`;
        img.style.display = 'block';
      }
      if (ph) ph.style.display = 'none';
      if (urlEl && frame.url) urlEl.textContent = frame.url;
    });

    on('scraper:challenge', (evt) => {
      if (!evt) return;
      _state.worker.challengeActive = Boolean(evt.active);
      _state.worker.challengeMessage = evt.message || '';
      _paintChallengeBanner();
      if (evt.active && window.showToast) {
        window.showToast(evt.message || 'Action needed on Windows RDP browser window!', 'warning');
      }
    });

    on('scraper:progress', (evt) => {
      if (!evt || !evt.runId || !evt.stats) return;
      const idx = _state.runs.findIndex(r => r.id === evt.runId);
      if (idx !== -1) {
        _state.runs[idx].stats = { ..._state.runs[idx].stats, ...evt.stats };
        _paintRunsTable();
      }
    });

    on('scraper:run-updated', (evt) => {
      if (!evt || !evt.run) return;
      const incoming = evt.run;
      const idx = _state.runs.findIndex(r => r.id === incoming.id);
      if (idx !== -1) _state.runs[idx] = incoming;
      else _state.runs.unshift(incoming);

      if (_term && (incoming.status === 'completed' || incoming.status === 'failed')) {
        _term.done({
          ok: incoming.status === 'completed',
          summary: incoming.status === 'completed'
            ? `Completed · ${incoming.stats?.total_contacts || 0} contacts saved to vault`
            : (incoming.error_message || 'Run failed'),
        });
      }
      _paintActiveJobControls();
      _paintRunsTable();
    });
  }

  async function refresh(silent = false) {
    try {
      const data = await window.ALPApi.getScrapersOverview('rocketreach');
      if (data.worker) _state.worker = data.worker;
      if (data.rdp) _state.rdp = data.rdp;
      if (Array.isArray(data.runs)) _state.runs = data.runs;

      _paintChallengeBanner();
      _paintStatusCards();
      _paintActiveJobControls();
      _paintRunsTable();
      if (!silent && window.showToast) window.showToast('Scrapers status refreshed', 'info');
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Failed to load scrapers overview', 'error');
    }
  }

  // ─── Sub-Renderers ─────────────────────────────────────────────────────────

  function _paintChallengeBanner() {
    const slot = document.getElementById('scr-challenge-slot');
    if (!slot) return;
    if (!_state.worker.challengeActive) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `
      <div class="scr-challenge-banner">
        <div>
          <strong>⚡ Interactive Action Required:</strong>
          ${esc(_state.worker.challengeMessage || 'RocketReach needs sign-in or Cloudflare verification. Open the In-Panel Browser below to complete it directly.')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;flex-shrink:0;">
          <button type="button" class="btn btn-primary" onclick="ScrapersPage.openRemoteBrowserModal(false)">🖥 Open In-Panel Browser</button>
          ${_state.worker.activeRunId && canAct('run') ? `
            <button type="button" class="btn btn-danger" onclick="ScrapersPage.stopRun('${esc(_state.worker.activeRunId)}')">Stop &amp; Save</button>
          ` : ''}
        </div>
      </div>
    `;
  }

  function _paintStatusCards() {
    const el = document.getElementById('scr-status-cards');
    if (!el) return;
    const w = _state.worker || {};
    const rr = w.rocketreach || {};
    const rdp = _state.rdp || {};
    const canManage = canAct('manage-worker');

    // Card 1: Windows RDP Worker Node
    const rdpBadge = w.online
      ? `<span class="scr-pill scr-pill-ok">● Online${w.busy ? ' · Busy' : ''}</span>`
      : (rdp.configured ? `<span class="scr-pill scr-pill-warn">○ Offline</span>` : `<span class="scr-pill scr-pill-err">○ Not Configured</span>`);

    const rdpTitle = w.online
      ? `${w.hostname || rdp.host || 'Windows RDP'}`
      : (rdp.host ? `${rdp.username}@${rdp.host}:${rdp.port}` : 'No RDP Host Configured');

    const rdpMeta = w.online
      ? `IP: <code>${esc(w.ip || rdp.host || '—')}</code> · Python ${esc(w.pythonVersion || '3.x')} · Scraper: ${w.scraperReady ? '<span style="color:var(--color-success)">Ready</span>' : '<span style="color:var(--color-warning)">Missing repo</span>'}`
      : (rdp.configured
          ? `Target path: <code>${esc(rdp.baseDir)}\\rocketreach.co</code>. Click <strong>Setup / Provision</strong> or <strong>Restart Worker</strong> to connect.`
          : `Save your Windows RDP IP, Username &amp; Password to remotely install Git, Python, Playwright, RocketReach &amp; start the worker.`);

    // Card 2: RocketReach Session
    let authBadge = `<span class="scr-pill scr-pill-neutral">Unknown</span>`;
    if (rr.signed_in === true) authBadge = `<span class="scr-pill scr-pill-ok">● Signed In</span>`;
    else if (rr.signed_in === false) authBadge = `<span class="scr-pill scr-pill-err">● Signed Out</span>`;

    const lastSummary = rr.last_count
      ? `Last scrape: <strong>${esc(rr.last_count)}</strong> contacts · "${esc(rr.last_keyword)}" (${esc(rr.last_time)}) · ${esc(rr.cached_outputs || 0)} cached runs on RDP`
      : `Persistent Chromium profile (<code>browser_profile/</code>) keeps your login cookies private on the RDP.`;

    // Card 3: Proxy & Anti-Bot Route
    const proxyBadge = rr.proxy_mode === 'custom'
      ? `<span class="scr-pill scr-pill-ok">Custom Proxy</span>`
      : (rr.proxy_mode === 'direct' ? `<span class="scr-pill scr-pill-neutral">Direct</span>` : `<span class="scr-pill scr-pill-neutral">System Proxy</span>`);

    el.innerHTML = `
      <!-- 1. RDP Node -->
      <div class="scr-card">
        <div class="scr-card-head">
          <span class="scr-card-eyebrow">1 · Windows RDP Worker</span>
          ${rdpBadge}
        </div>
        <div class="scr-card-title">${esc(rdpTitle)}</div>
        <div class="scr-card-meta">${rdpMeta}</div>
        ${canManage ? `
          <div class="scr-card-actions">
            <button type="button" class="scr-mini-btn scr-mini-btn-gold" onclick="ScrapersPage.openRdpSetupModal()">⚙ Setup / Credentials</button>
            ${rdp.configured ? `
              <button type="button" class="scr-mini-btn" onclick="ScrapersPage.runProvision('restart-worker')">↻ Restart Worker</button>
              <button type="button" class="scr-mini-btn" onclick="ScrapersPage.runProvision('update-scraper')">↓ git pull Scraper</button>
            ` : ''}
          </div>
        ` : ''}
      </div>

      <!-- 2. RocketReach Session -->
      <div class="scr-card">
        <div class="scr-card-head">
          <span class="scr-card-eyebrow">2 · RocketReach Account</span>
          ${authBadge}
        </div>
        <div class="scr-card-title">${rr.signed_in ? 'Session Active on RDP' : 'Sign-In Session'}</div>
        <div class="scr-card-meta">${lastSummary}</div>
        ${canManage ? `
          <div class="scr-card-actions">
            <button type="button" class="scr-mini-btn scr-mini-btn-gold" ${!w.online || w.busy ? 'disabled' : ''} onclick="ScrapersPage.launchLoginBrowser()">
              🔑 Sign In to RocketReach (In-Panel)
            </button>
          </div>
        ` : ''}
      </div>

      <!-- 3. Proxy Config -->
      <div class="scr-card">
        <div class="scr-card-head">
          <span class="scr-card-eyebrow">3 · Browser Proxy &amp; Reachability</span>
          ${proxyBadge}
        </div>
        <div class="scr-card-title">${esc(rr.proxy_display || 'Windows Default')}</div>
        <div class="scr-card-meta">Tests RocketReach &amp; Google reCAPTCHA connectivity from your RDP network.</div>
        ${canManage ? `
          <div class="scr-card-actions">
            <button type="button" class="scr-mini-btn scr-mini-btn-gold" ${!w.online || w.busy ? 'disabled' : ''} onclick="ScrapersPage.openProxyModal()">
              🌐 Configure / Test Proxy
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function _paintActiveJobControls() {
    const slot = document.getElementById('scr-active-job-controls');
    if (!slot) return;
    const activeId = _state.worker?.activeRunId;
    if (activeId && canAct('run')) {
      slot.innerHTML = `<button type="button" class="btn btn-danger" style="padding:6px 12px;font-size:12px;" onclick="ScrapersPage.stopRun('${esc(activeId)}')">⏹ Stop &amp; Save Progress</button>`;
    } else {
      slot.innerHTML = `<button type="button" class="scr-mini-btn" onclick="ScrapersPage.clearTerminal()">Clear Log</button>`;
    }
  }

  function _paintLauncher() {
    const el = document.getElementById('scr-launcher-card');
    if (!el) return;
    const isCompany = _state.mode === 'company';
    const canRun = canAct('run');
    const canUnlock = canAct('unlock');

    let picksHtml = '';
    if (isCompany && _state.companyMatches.length > 0) {
      picksHtml = `
        <div class="scr-field">
          <label>Select Matching Company (${_state.companyMatches.length} found)</label>
          <div class="scr-company-picks">
            ${_state.companyMatches.map(c => {
              const meta = [c.website, c.location, c.employees].filter(Boolean).join(' · ');
              return `
                <button type="button" class="scr-company-pick-item ${_state.selectedPick === c.pick ? 'selected' : ''}" onclick="ScrapersPage.selectCompanyPick(${c.pick})">
                  <div style="min-width:0;">
                    <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#${c.pick} · ${esc(c.name)}</div>
                    <div style="font-size:11px;color:var(--text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(meta || c.category || '')}</div>
                  </div>
                  <span style="color:var(--accent-primary);font-weight:700;">${_state.selectedPick === c.pick ? '✓' : 'Pick'}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    el.innerHTML = `
      <div class="scr-card-head">
        <div>
          <div class="scr-card-eyebrow">New Scrape Job</div>
          <div class="scr-card-title">RocketReach Launcher</div>
        </div>
      </div>

      <div class="scr-mode-switch">
        <button type="button" class="scr-mode-btn ${isCompany ? 'active' : ''}" onclick="ScrapersPage.setMode('company')">🏢 Company + Employees</button>
        <button type="button" class="scr-mode-btn ${!isCompany ? 'active' : ''}" onclick="ScrapersPage.setMode('people')">👤 People Keyword</button>
      </div>

      <div class="scr-field">
        <label>${isCompany ? 'Company Name' : 'People Search Keyword / Role'}</label>
        <div style="display:flex;gap:8px;">
          <input id="scr-query-input" class="scr-input" type="text" placeholder="${isCompany ? 'e.g. exp realty, Stripe, Cloudflare...' : 'e.g. plumber, DevOps Engineer Miami...'}" />
          ${isCompany ? `
            <button type="button" class="scr-mini-btn" style="white-space:nowrap;padding:0 12px;" ${_state.searchingCompanies || !canRun ? 'disabled' : ''} onclick="ScrapersPage.previewCompanies()">
              ${_state.searchingCompanies ? 'Searching…' : '🔍 Find Matches'}
            </button>
          ` : ''}
        </div>
        ${isCompany ? `<span style="font-size:11px;color:var(--text-tertiary);">Optional: Click <strong>Find Matches</strong> to pick from multiple companies, or run directly to auto-pick Match #${_state.selectedPick}.</span>` : ''}
      </div>

      ${picksHtml}

      <div class="scr-form-grid">
        <div class="scr-field">
          <label>Pages to Scrape (<code>N</code> or <code>all</code>)</label>
          <input id="scr-pages-input" class="scr-input" type="text" value="${isCompany ? '5' : '3'}" placeholder="5 or all" />
        </div>
        <div class="scr-field">
          <label>Contacts per Page</label>
          <select id="scr-pagesize-input" class="scr-select">
            <option value="50" selected>50 per page (Fastest)</option>
            <option value="25">25 per page</option>
            <option value="10">10 per page</option>
          </select>
        </div>
        <div class="scr-field">
          <label>Unlock Quota (<code>0</code>, <code>N</code>, <code>all</code>)</label>
          <input id="scr-unlock-input" class="scr-input" type="text" value="0" ${!canUnlock ? 'disabled title="Unlock permission disabled"' : ''} placeholder="0 = free/cached only" />
        </div>
        <div class="scr-field">
          <label>Page Delay (sec, min 3)</label>
          <input id="scr-delay-input" class="scr-input" type="number" min="3" max="60" value="3" />
        </div>
      </div>

      <div style="font-size:11.5px;color:var(--text-tertiary);background:var(--bg-secondary);padding:9px 11px;border-radius:8px;border:1px solid var(--border-primary);">
        💡 <strong>Credit Protection:</strong> Setting <strong>Unlock Quota = 0</strong> collects full names, titles, work history, education, skills, social links &amp; reuses previously unlocked contacts for free without spending RocketReach lookup credits.
      </div>

      <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;padding:11px;font-weight:700;" ${!canRun ? 'disabled' : ''} onclick="ScrapersPage.startScrape()">
        🚀 Launch RocketReach Scrape on RDP
      </button>
    `;
  }

  function _paintRunsTable() {
    const countEl = document.getElementById('scr-runs-count');
    const wrap = document.getElementById('scr-runs-table');
    if (!wrap) return;
    if (countEl) countEl.textContent = `${_state.runs.length} run${_state.runs.length === 1 ? '' : 's'}`;

    if (!_state.runs.length) {
      wrap.innerHTML = `<div style="padding:32px;text-align:center;color:var(--text-tertiary);font-size:13px;">No scrape runs saved yet. Launch your first RocketReach scrape above — results sync page-by-page to this Cloud Vault.</div>`;
      return;
    }

    const canDel = canAct('delete');
    const canRun = canAct('run');

    wrap.innerHTML = `
      <table class="scr-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Mode</th>
            <th>Query / Company</th>
            <th>Contacts</th>
            <th>Emails / Phones</th>
            <th>Status</th>
            <th>Exports &amp; Leads</th>
          </tr>
        </thead>
        <tbody>
          ${_state.runs.map(r => {
            const st = r.stats || {};
            let statusPill = `<span class="scr-pill scr-pill-neutral">${esc(r.status)}</span>`;
            if (r.status === 'completed') statusPill = `<span class="scr-pill scr-pill-ok">✓ Completed</span>`;
            else if (r.status === 'running') statusPill = `<span class="scr-pill scr-pill-warn">⟳ Running (p.${st.pages_done || 0})</span>`;
            else if (r.status === 'stopping') statusPill = `<span class="scr-pill scr-pill-warn">⏹ Saving…</span>`;
            else if (r.status === 'failed') statusPill = `<span class="scr-pill scr-pill-err" title="${esc(r.error_message || '')}">✗ Failed</span>`;

            const csvUrl = window.ALPApi.getScraperExportUrl(r.id, 'csv');
            const compCsvUrl = window.ALPApi.getScraperExportUrl(r.id, 'company_csv');
            const jsonUrl = window.ALPApi.getScraperExportUrl(r.id, 'json');
            const htmlUrl = window.ALPApi.getScraperExportUrl(r.id, 'html', true);

            return `
              <tr>
                <td style="white-space:nowrap;color:var(--text-secondary);font-size:12px;">${esc(fmtDate(r.created_at))}</td>
                <td><span class="scr-pill scr-pill-neutral">${r.mode === 'company' ? '🏢 Company' : '👤 People'}</span></td>
                <td>
                  <div style="font-weight:700;color:var(--text-primary);">${esc(r.company_name || r.query)}</div>
                  ${r.company_name && r.company_name.toLowerCase() !== String(r.query || '').toLowerCase() ? `<div style="font-size:11px;color:var(--text-tertiary);">Query: ${esc(r.query)}</div>` : ''}
                  ${r.error_message ? `<div style="font-size:11px;color:var(--color-danger);margin-top:2px;">${esc(r.error_message)}</div>` : ''}
                </td>
                <td style="font-family:'JetBrains Mono',monospace;font-weight:700;">${Number(st.total_contacts || 0)}</td>
                <td style="font-size:12px;">
                  <span style="color:var(--color-success);font-weight:600;">${Number(st.with_email || 0)} ✉</span>
                  <span style="color:var(--text-tertiary);margin:0 4px;">·</span>
                  <span style="color:var(--color-info);font-weight:600;">${Number(st.with_phone || 0)} ☎</span>
                  ${st.unlocked_count ? `<span style="color:var(--accent-primary);margin-left:6px;font-size:11px;">(${st.unlocked_count} unlocked)</span>` : ''}
                </td>
                <td>${statusPill}</td>
                <td>
                  <div class="scr-export-links">
                    <button type="button" class="scr-mini-btn scr-mini-btn-gold" onclick="ScrapersPage.openExplorer('${esc(r.id)}')">👁 Explore Leads</button>
                    <a class="scr-mini-btn" href="${esc(csvUrl)}" download>CSV</a>
                    ${r.has_company ? `<a class="scr-mini-btn" href="${esc(compCsvUrl)}" download>Company CSV</a>` : ''}
                    <a class="scr-mini-btn" href="${esc(jsonUrl)}" download>JSON</a>
                    <a class="scr-mini-btn" href="${esc(htmlUrl)}" target="_blank" rel="noopener">HTML Report ↗</a>
                    ${r.status === 'running' && canRun ? `<button type="button" class="scr-mini-btn" style="color:var(--color-warning);" onclick="ScrapersPage.stopRun('${esc(r.id)}')">Stop</button>` : ''}
                    ${r.status !== 'running' && r.status !== 'stopping' && canDel ? `<button type="button" class="scr-mini-btn" style="color:var(--color-danger);" onclick="ScrapersPage.deleteRun('${esc(r.id)}')">✕</button>` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  // ─── In-Panel Leads Explorer ───────────────────────────────────────────────

  async function openExplorer(runId) {
    try {
      const res = await window.ALPApi.getScraperRun(runId);
      if (!res || !res.run) return;
      _state.exploredRun = res.run;
      _state.leadFilterText = '';
      _state.leadNeedEmail = false;
      _state.leadNeedPhone = false;
      _paintExplorer();
      document.getElementById('scr-explorer-slot')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Could not load leads', 'error');
    }
  }

  function closeExplorer() {
    _state.exploredRun = null;
    const slot = document.getElementById('scr-explorer-slot');
    if (slot) slot.innerHTML = '';
  }

  function setLeadFilter(val) {
    _state.leadFilterText = String(val || '');
    _paintExplorerRowsOnly();
  }

  function toggleLeadChip(kind) {
    if (kind === 'email') _state.leadNeedEmail = !_state.leadNeedEmail;
    if (kind === 'phone') _state.leadNeedPhone = !_state.leadNeedPhone;
    _paintExplorer();
  }

  function _filteredContacts() {
    const run = _state.exploredRun;
    if (!run || !Array.isArray(run.contacts)) return [];
    const words = _state.leadFilterText.toLowerCase().split(/\s+/).filter(Boolean);
    return run.contacts.filter(c => {
      const hasE = Array.isArray(c.emails) && c.emails.length > 0;
      const hasP = Array.isArray(c.phones) && c.phones.length > 0;
      if (_state.leadNeedEmail && !hasE) return false;
      if (_state.leadNeedPhone && !hasP) return false;
      if (!words.length) return true;
      const hay = [
        c.name, c.title, c.past_title, c.company, c.location,
        ...(c.emails || []), ...(c.phones || []), ...(c.skills || []),
      ].filter(Boolean).join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }

  function _paintExplorer() {
    const slot = document.getElementById('scr-explorer-slot');
    if (!slot) return;
    const run = _state.exploredRun;
    if (!run) { slot.innerHTML = ''; return; }

    const comp = run.company;
    const allContacts = Array.isArray(run.contacts) ? run.contacts : [];
    const emailTotal = allContacts.filter(c => Array.isArray(c.emails) && c.emails.length).length;
    const phoneTotal = allContacts.filter(c => Array.isArray(c.phones) && c.phones.length).length;

    let dossierHtml = '';
    if (comp && comp.name) {
      const depts = Array.isArray(comp.departments) && comp.departments.length
        ? comp.departments.map(d => `${d.name} (${d.share})`).join(' · ')
        : '';
      dossierHtml = `
        <div class="scr-dossier">
          <div class="scr-dossier-item"><span>Company</span><strong>${esc(comp.name)}</strong></div>
          ${comp.category ? `<div class="scr-dossier-item"><span>Industry</span><strong>${esc(comp.category)}</strong></div>` : ''}
          ${comp.website ? `<div class="scr-dossier-item"><span>Website</span><strong>${esc(comp.website)}</strong></div>` : ''}
          ${comp.location ? `<div class="scr-dossier-item"><span>HQ Location</span><strong>${esc(comp.location)}</strong></div>` : ''}
          ${comp.employees ? `<div class="scr-dossier-item"><span>Employees</span><strong>${esc(comp.employees)}</strong></div>` : ''}
          ${comp.revenue ? `<div class="scr-dossier-item"><span>Revenue</span><strong>${esc(comp.revenue)}</strong></div>` : ''}
          ${depts ? `<div class="scr-dossier-item" style="grid-column:1/-1;"><span>Departments</span><strong style="font-weight:500;font-size:12px;">${esc(depts)}</strong></div>` : ''}
        </div>
      `;
    }

    slot.innerHTML = `
      <div class="scr-explorer">
        <div class="scr-card-head">
          <div>
            <div class="scr-card-eyebrow">Leads Explorer · ${esc(fmtDate(run.created_at))}</div>
            <div class="scr-card-title">${esc(run.company_name || run.query)} (${allContacts.length} Contacts)</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <a class="scr-mini-btn scr-mini-btn-gold" href="${esc(window.ALPApi.getScraperExportUrl(run.id, 'csv'))}" download>⬇ Download CSV</a>
            <a class="scr-mini-btn" href="${esc(window.ALPApi.getScraperExportUrl(run.id, 'html', true))}" target="_blank" rel="noopener">Open Full Report ↗</a>
            <button type="button" class="scr-mini-btn" onclick="ScrapersPage.closeExplorer()">✕ Close</button>
          </div>
        </div>

        ${dossierHtml}

        <div class="scr-filter-bar">
          <input class="scr-input" style="max-width:340px;" type="search" value="${esc(_state.leadFilterText)}" placeholder="Filter by name, title, email, skill, city..." oninput="ScrapersPage.setLeadFilter(this.value)" />
          <button type="button" class="scr-chip ${_state.leadNeedEmail ? 'active' : ''}" onclick="ScrapersPage.toggleLeadChip('email')">Has Email (${emailTotal})</button>
          <button type="button" class="scr-chip ${_state.leadNeedPhone ? 'active' : ''}" onclick="ScrapersPage.toggleLeadChip('phone')">Has Phone (${phoneTotal})</button>
          <span id="scr-leads-shown-count" style="margin-left:auto;font-size:12px;color:var(--text-tertiary);"></span>
        </div>

        <div class="scr-runs-table-wrap" style="max-height:540px;overflow-y:auto;">
          <table class="scr-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Name &amp; Background</th>
                <th>Title</th>
                <th>Company &amp; Location</th>
                <th>Emails &amp; Phones (Click to Copy)</th>
                <th>Profiles</th>
              </tr>
            </thead>
            <tbody id="scr-explorer-tbody"></tbody>
          </table>
        </div>
      </div>
    `;
    _paintExplorerRowsOnly();
  }

  function _paintExplorerRowsOnly() {
    const tbody = document.getElementById('scr-explorer-tbody');
    const countLbl = document.getElementById('scr-leads-shown-count');
    if (!tbody || !_state.exploredRun) return;

    const total = (_state.exploredRun.contacts || []).length;
    const rows = _filteredContacts();
    if (countLbl) countLbl.textContent = `Showing ${rows.length} of ${total}`;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:26px;color:var(--text-tertiary);">No contacts match this filter.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.slice(0, 500).map((c, idx) => {
      const emails = Array.isArray(c.emails) ? c.emails.filter(Boolean) : [];
      const phones = Array.isArray(c.phones) ? c.phones.filter(Boolean) : [];
      const teasers = [...(c.email_teaser || []), ...(c.phone_teaser || [])].filter(Boolean);

      const pills = [
        ...emails.map(e => `<button type="button" class="scr-copy-pill" title="Click to copy" onclick="ScrapersPage.copyText('${esc(e)}')">✉ ${esc(e)}</button>`),
        ...phones.map(p => `<button type="button" class="scr-copy-pill phone" title="Click to copy" onclick="ScrapersPage.copyText('${esc(p)}')">☎ ${esc(p)}</button>`),
      ].join('');

      const contactCell = pills || (teasers.length ? `<span style="font-size:11.5px;color:var(--text-tertiary);">🔒 ${esc(teasers.slice(0, 3).join(' · '))}</span>` : '<span style="color:var(--text-muted);">—</span>');

      const extras = [];
      if (Array.isArray(c.jobs) && c.jobs.length) extras.push(`<div><strong>Jobs:</strong> ${esc(c.jobs.slice(0, 3).join(' | '))}</div>`);
      if (Array.isArray(c.education) && c.education.length) extras.push(`<div><strong>Edu:</strong> ${esc(c.education.slice(0, 2).join(' | '))}</div>`);
      if (Array.isArray(c.skills) && c.skills.length) extras.push(`<div><strong>Skills:</strong> ${esc(c.skills.slice(0, 10).join(', '))}</div>`);

      const links = [];
      if (c.profile_url && /^https?:\/\//i.test(c.profile_url)) {
        links.push(`<a class="scr-mini-btn" href="${esc(c.profile_url)}" target="_blank" rel="noopener">RR ↗</a>`);
      }
      for (const s of (c.social_links || []).slice(0, 3)) {
        if (/^https?:\/\//i.test(s)) {
          const lbl = /linkedin/i.test(s) ? 'IN ↗' : 'Link ↗';
          links.push(`<a class="scr-mini-btn" href="${esc(s)}" target="_blank" rel="noopener">${lbl}</a>`);
        }
      }

      return `
        <tr>
          <td style="font-family:'JetBrains Mono',monospace;color:var(--accent-primary);font-size:12px;">${idx + 1}</td>
          <td>
            <div style="font-weight:700;color:var(--text-primary);">${esc(c.name || '—')}</div>
            ${extras.length ? `<details style="margin-top:4px;font-size:11.5px;color:var(--text-secondary);"><summary style="cursor:pointer;color:var(--accent-primary);">History &amp; Skills</summary><div style="margin-top:4px;display:flex;flex-direction:column;gap:3px;">${extras.join('')}</div></details>` : ''}
          </td>
          <td style="font-size:12.5px;">${esc(c.title || (c.past_title ? `${c.past_title} (Past)` : '—'))}</td>
          <td style="font-size:12px;">
            <div style="font-weight:600;">${esc(c.company || '')}</div>
            <div style="color:var(--text-tertiary);">${esc(c.location || '')}</div>
          </td>
          <td>${contactCell}</td>
          <td><div style="display:flex;gap:4px;flex-wrap:wrap;">${links.join('')}</div></td>
        </tr>
      `;
    }).join('');
  }

  // ─── Actions & Modals ──────────────────────────────────────────────────────

  function copyText(val) {
    if (!val) return;
    navigator.clipboard?.writeText(val).then(() => {
      if (window.showToast) window.showToast(`Copied: ${val}`, 'success');
    }).catch(() => {});
  }

  function clearTerminal() {
    if (_term) _term.clear();
  }

  function setMode(mode) {
    _state.mode = mode === 'people' ? 'people' : 'company';
    _state.companyMatches = [];
    _state.selectedPick = 1;
    _paintLauncher();
  }

  function selectCompanyPick(pick) {
    _state.selectedPick = Number(pick) || 1;
    _paintLauncher();
  }

  async function previewCompanies() {
    const qInput = document.getElementById('scr-query-input');
    const query = (qInput ? qInput.value : '').trim();
    if (!query) {
      if (window.showToast) window.showToast('Enter a company name first', 'warning');
      return;
    }
    _state.searchingCompanies = true;
    _paintLauncher();
    if (qInput) document.getElementById('scr-query-input').value = query;

    try {
      const res = await window.ALPApi.rocketReachSearchCompanies(query);
      _state.companyMatches = Array.isArray(res.companies) ? res.companies : [];
      _state.selectedPick = 1;
      if (!_state.companyMatches.length && window.showToast) {
        window.showToast(`No RocketReach companies matched "${query}"`, 'warning');
      }
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Company lookup failed', 'error');
    } finally {
      _state.searchingCompanies = false;
      _paintLauncher();
      const nextInput = document.getElementById('scr-query-input');
      if (nextInput) nextInput.value = query;
    }
  }

  async function startScrape() {
    const query = (document.getElementById('scr-query-input')?.value || '').trim();
    const pages = (document.getElementById('scr-pages-input')?.value || '3').trim();
    const pageSize = Number(document.getElementById('scr-pagesize-input')?.value || 50);
    const unlock = (document.getElementById('scr-unlock-input')?.value || '0').trim();
    const delay = Number(document.getElementById('scr-delay-input')?.value || 3);

    if (!query) {
      if (window.showToast) window.showToast('Enter a company name or search keyword first', 'warning');
      return;
    }

    try {
      if (_term) {
        _term.clear();
        _term.setStatus('running');
        _term.log(`Dispatching ${_state.mode} scrape "${query}" to Windows RDP Worker…`, { level: 'cmd' });
      }
      const res = await window.ALPApi.rocketReachStartRun({
        mode: _state.mode,
        query,
        pages,
        pageSize,
        unlock,
        delay,
        pick: _state.selectedPick || 1,
      });
      if (res.run) {
        _state.runs.unshift(res.run);
        _state.worker.activeRunId = res.run.id;
        _state.worker.busy = true;
        _paintActiveJobControls();
        _paintRunsTable();
      }
      if (window.showToast) window.showToast(`Started RocketReach scrape for "${query}"`, 'success');
    } catch (err) {
      if (_term) {
        _term.log(`✗ ${err.message}`, { level: 'error' });
        _term.done({ ok: false, summary: err.message });
      }
      if (window.showToast) window.showToast(err.message || 'Failed to start scrape', 'error');
    }
  }

  async function stopRun(runId) {
    try {
      await window.ALPApi.stopScraperRun(runId);
      if (window.showToast) window.showToast('Stop signal sent — saving collected contacts…', 'info');
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Failed to stop run', 'error');
    }
  }

  function deleteRun(runId) {
    const run = _state.runs.find(r => r.id === runId);
    window.ALPModal.showModal({
      title: 'Delete Saved Scrape Run',
      type: 'danger',
      confirmText: 'Delete Run',
      content: `<p style="font-size:13.5px;color:var(--text-secondary);margin:0;">Delete saved run <strong>${esc(run?.company_name || run?.query || runId)}</strong> (${run?.stats?.total_contacts || 0} contacts) from the VPS Cloud Vault? (Local files on your RDP in <code>output/</code> remain untouched.)</p>`,
      onConfirm: async () => {
        try {
          await window.ALPApi.deleteScraperRun(runId);
          _state.runs = _state.runs.filter(r => r.id !== runId);
          if (_state.exploredRun && _state.exploredRun.id === runId) closeExplorer();
          _paintRunsTable();
          if (window.showToast) window.showToast('Scrape run deleted', 'success');
        } catch (err) {
          if (window.showToast) window.showToast(err.message || 'Delete failed', 'error');
        }
      },
    });
  }

  async function launchLoginBrowser() {
    try {
      if (_term) {
        _term.setStatus('running');
        _term.log('Launching Chromium on RDP and streaming live view into ALP Panel…', { level: 'cmd' });
      }
      await window.ALPApi.rocketReachLogin();
      openRemoteBrowserModal(true);
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Failed to open sign-in browser', 'error');
    }
  }

  function openRemoteBrowserModal(forLogin = false) {
    _remoteBrowserOpen = true;
    _remoteBrowserForLogin = Boolean(forLogin);

    const frameImgStyle = _lastFrame?.image ? 'display:block;' : 'display:none;';
    const frameSrc = _lastFrame?.image ? `data:image/jpeg;base64,${_lastFrame.image}` : '';
    const phStyle = _lastFrame?.image ? 'display:none;' : 'display:flex;';
    const initialUrl = _lastFrame?.url || 'https://rocketreach.co/login';

    window.ALPModal.showModal({
      title: 'RocketReach In-Panel Browser (Live from RDP)',
      width: '980px',
      hideButtons: true,
      onCancel: () => {
        _remoteBrowserOpen = false;
        _remoteBrowserForLogin = false;
      },
      content: `
        <div class="scr-rb-shell">
          <div class="scr-rb-topbar">
            <span class="scr-pill scr-pill-ok">● Live</span>
            <span id="scr-rb-url" class="scr-rb-url">${esc(initialUrl)}</span>
            <span style="font-size:11.5px;color:var(--text-tertiary);">${forLogin ? 'Waiting for RocketReach sign-in…' : 'Complete challenge to resume'}</span>
            <button type="button" class="scr-mini-btn" onclick="ScrapersPage.sendBrowserReload()">↻ Reload</button>
          </div>

          <div id="scr-rb-viewport" class="scr-rb-viewport" tabindex="0" title="Click anywhere inside and type, or use the text box below">
            <img id="scr-rb-img" class="scr-rb-img" src="${frameSrc}" style="${frameImgStyle}" alt="Live RocketReach browser" />
            <div id="scr-rb-placeholder" class="scr-rb-placeholder" style="${phStyle}">
              <div style="font-size:20px;">⏳</div>
              <div>Waiting for live browser frame from Windows RDP…</div>
              <div style="font-size:11.5px;">Click any input field once visible to type or paste credentials below.</div>
            </div>
          </div>

          <div class="scr-rb-toolbar">
            <input id="scr-rb-text" class="scr-input" style="flex:1;min-width:220px;" type="text" placeholder="Paste email or password here and press Enter or click Send Text…" />
            <button type="button" class="btn btn-primary" onclick="ScrapersPage.sendBrowserText()">Send Text</button>
            <button type="button" class="scr-mini-btn" onclick="ScrapersPage.sendBrowserKey('Tab')">Tab ⇥</button>
            <button type="button" class="scr-mini-btn" onclick="ScrapersPage.sendBrowserKey('Enter')">Enter ↵</button>
            <button type="button" class="scr-mini-btn" onclick="ScrapersPage.sendBrowserKey('Backspace')">⌫</button>
          </div>
        </div>
      `,
    });

    const vp = document.getElementById('scr-rb-viewport');
    const textInput = document.getElementById('scr-rb-text');

    if (vp) {
      vp.addEventListener('click', (e) => {
        const rect = vp.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.max(0, Math.min(1440, Math.round(((e.clientX - rect.left) / rect.width) * 1440)));
        const y = Math.max(0, Math.min(900, Math.round(((e.clientY - rect.top) / rect.height) * 900)));

        const dot = document.createElement('div');
        dot.className = 'scr-rb-ripple';
        dot.style.left = `${e.clientX - rect.left}px`;
        dot.style.top = `${e.clientY - rect.top}px`;
        vp.appendChild(dot);
        setTimeout(() => dot.remove(), 480);

        vp.focus();
        window.ALPApi.rocketReachBrowserInput({ type: 'click', x, y }).catch(() => {});
      });

      vp.addEventListener('keydown', (e) => {
        const specialKeys = new Set([
          'Enter', 'Tab', 'Backspace', 'Escape', 'Delete',
          'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
          'Home', 'End', 'PageUp', 'PageDown',
        ]);
        if (specialKeys.has(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          window.ALPApi.rocketReachBrowserInput({ type: 'key', key: e.key }).catch(() => {});
          return;
        }
        if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          window.ALPApi.rocketReachBrowserInput({ type: 'insert_text', text: e.key }).catch(() => {});
        }
      });

      vp.addEventListener('paste', (e) => {
        const txt = e.clipboardData?.getData('text');
        if (txt) {
          e.preventDefault();
          e.stopPropagation();
          window.ALPApi.rocketReachBrowserInput({ type: 'insert_text', text: txt }).catch(() => {});
        }
      });

      vp.addEventListener('wheel', (e) => {
        e.preventDefault();
        const now = Date.now();
        if (now - _lastWheelSentAt < 120) return;
        _lastWheelSentAt = now;
        window.ALPApi.rocketReachBrowserInput({ type: 'wheel', deltaY: e.deltaY }).catch(() => {});
      }, { passive: false });
    }

    if (textInput) {
      textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          sendBrowserText();
        }
      });
    }
  }

  function sendBrowserText() {
    const input = document.getElementById('scr-rb-text');
    const txt = input ? input.value : '';
    if (!txt) return;
    window.ALPApi.rocketReachBrowserInput({ type: 'insert_text', text: txt }).then(() => {
      if (input) input.value = '';
    }).catch(() => {});
  }

  function sendBrowserKey(key) {
    window.ALPApi.rocketReachBrowserInput({ type: 'key', key }).catch(() => {});
  }

  function sendBrowserReload() {
    window.ALPApi.rocketReachBrowserInput({ type: 'reload' }).catch(() => {});
  }

  function openProxyModal() {
    const rr = _state.worker?.rocketreach || {};
    window.ALPModal.showModal({
      title: 'RocketReach Browser Proxy (Windows RDP)',
      width: '540px',
      hideButtons: true,
      content: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div style="font-size:12.5px;color:var(--text-secondary);">
            Current RDP Proxy: <strong>${esc(rr.proxy_display || 'Windows Default')}</strong>
          </div>
          <div class="scr-field">
            <label>Custom Proxy (<code>USER:PASSWORD:HOST:PORT</code> or <code>HOST:PORT</code>)</label>
            <input id="scr-modal-proxy-val" class="scr-input" type="text" placeholder="user:pass:proxy.example.com:8080" />
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
            <button type="button" class="btn btn-primary" onclick="ScrapersPage.submitProxyAction('set')">Save Proxy &amp; Test</button>
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.submitProxyAction('check')">Test Current Connection</button>
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.submitProxyAction('direct')">Use Direct (No Proxy)</button>
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.submitProxyAction('clear')">Use Windows Default</button>
          </div>
        </div>
      `,
    });
  }

  async function submitProxyAction(action) {
    const val = (document.getElementById('scr-modal-proxy-val')?.value || '').trim();
    if (action === 'set' && !val) {
      if (window.showToast) window.showToast('Paste USER:PASSWORD:HOST:PORT or HOST:PORT first', 'warning');
      return;
    }
    try {
      window.ALPModal.hideModal?.();
      const res = await window.ALPApi.rocketReachProxy(action, val);
      if (res.sessionId && window.AlpTerminal) {
        window.AlpTerminal.streamModal({
          sessionId: res.sessionId,
          title: 'RDP Proxy Configuration & Reachability Test',
          subtitle: 'Checking RocketReach & Google reCAPTCHA from RDP',
          lockWhileRunning: false,
          onDone: () => refresh(true),
        });
      }
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Proxy update failed', 'error');
    }
  }

  // ─── Remote RDP Credentials & 1-Click Automated Provisioning Modal ─────────

  function openRdpSetupModal() {
    const r = _state.rdp || {};
    const bundleUrl = `${window.location.origin}/api/scrapers/worker-bundle`;
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token') || '';

    window.ALPModal.showModal({
      title: 'Windows RDP Credentials & Remote Setup',
      width: '620px',
      hideButtons: true,
      content: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <p style="margin:0;font-size:12.5px;color:var(--text-secondary);line-height:1.5;">
            Save your Windows RDP login below and click <strong>Save &amp; Provision RDP</strong>. Your VPS panel will remotely install <strong>Git, Python 3.12, Playwright Chromium, RocketReach Scraper</strong>, and launch the live <strong>ALP Worker</strong> inside your RDP desktop session.
          </p>

          <div class="scr-form-grid">
            <div class="scr-field">
              <label>Windows RDP IP / Hostname *</label>
              <input id="scr-rdp-host" class="scr-input" type="text" value="${esc(r.host || '')}" placeholder="e.g. 198.51.100.42" />
            </div>
            <div class="scr-field">
              <label>OpenSSH Port (Default 22)</label>
              <input id="scr-rdp-port" class="scr-input" type="number" value="${esc(r.port || 22)}" />
            </div>
            <div class="scr-field">
              <label>Windows Username *</label>
              <input id="scr-rdp-user" class="scr-input" type="text" value="${esc(r.username || 'Administrator')}" placeholder="Administrator" />
            </div>
            <div class="scr-field">
              <label>Windows Password ${r.hasPassword ? `<span style="color:var(--color-success)">(Saved: ${esc(r.passwordHint)})</span>` : '*'}</label>
              <input id="scr-rdp-pass" class="scr-input" type="password" placeholder="${r.hasPassword ? 'Leave blank to keep saved password' : 'Enter RDP password'}" />
            </div>
            <div class="scr-field">
              <label>Scrapers Base Folder on RDP</label>
              <input id="scr-rdp-basedir" class="scr-input" type="text" value="${esc(r.baseDir || 'C:\\Outlawz\\Scrapers')}" />
            </div>
            <div class="scr-field">
              <label>VPS Panel Callback URL</label>
              <input id="scr-rdp-panelurl" class="scr-input" type="text" value="${esc(r.panelUrl || window.location.origin)}" />
            </div>
          </div>

          <div class="scr-field">
            <label>RocketReach Scraper Git Repository</label>
            <input id="scr-rdp-repo" class="scr-input" type="text" value="${esc(r.repoUrl || 'https://github.com/drzed19999-alt/rocketreach.co-scraper.git')}" />
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border-primary);">
            <button type="button" class="btn btn-primary" onclick="ScrapersPage.saveAndProvisionRdp('full')">🚀 Save &amp; Provision RDP (Full Setup)</button>
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.saveAndProvisionRdp('test-ssh')">🔌 Save &amp; Test SSH</button>
            <button type="button" class="btn btn-secondary" onclick="ScrapersPage.saveRdpOnly()">💾 Save Only</button>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;background:var(--bg-secondary);border:1px solid var(--border-primary);font-size:12px;">
            <span style="color:var(--text-secondary);">Fresh Windows RDP with only Port 3389 open? Or prefer 1-file manual script?</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="scr-mini-btn scr-mini-btn-gold" onclick="ScrapersPage.showOpenSshActivator()">⚡ Get 1-Line OpenSSH Activator</button>
              <button type="button" class="scr-mini-btn" onclick="ScrapersPage.downloadWorkerInstaller('${esc(bundleUrl)}', '${esc(token)}')">⬇ Download .ps1 Installer</button>
            </div>
          </div>
        </div>
      `,
    });
  }

  function _readRdpModalForm() {
    return {
      host: (document.getElementById('scr-rdp-host')?.value || '').trim(),
      port: Number(document.getElementById('scr-rdp-port')?.value || 22),
      username: (document.getElementById('scr-rdp-user')?.value || 'Administrator').trim(),
      password: (document.getElementById('scr-rdp-pass')?.value || '').trim(),
      baseDir: (document.getElementById('scr-rdp-basedir')?.value || 'C:\\Outlawz\\Scrapers').trim(),
      panelUrl: (document.getElementById('scr-rdp-panelurl')?.value || window.location.origin).trim(),
      repoUrl: (document.getElementById('scr-rdp-repo')?.value || '').trim(),
    };
  }

  async function saveRdpOnly() {
    try {
      const payload = _readRdpModalForm();
      const res = await window.ALPApi.saveScraperRdpConfig(payload);
      if (res.rdp) _state.rdp = res.rdp;
      _paintStatusCards();
      window.ALPModal.hideModal?.();
      if (window.showToast) window.showToast('Windows RDP credentials saved', 'success');
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Failed to save RDP settings', 'error');
    }
  }

  async function saveAndProvisionRdp(mode = 'full') {
    try {
      const payload = _readRdpModalForm();
      if (!payload.host) {
        if (window.showToast) window.showToast('Enter your Windows RDP IP or Hostname', 'warning');
        return;
      }
      const saved = await window.ALPApi.saveScraperRdpConfig(payload);
      if (saved.rdp) _state.rdp = saved.rdp;
      _paintStatusCards();
      window.ALPModal.hideModal?.();
      await runProvision(mode);
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Could not start provisioning', 'error');
    }
  }

  async function runProvision(mode = 'full') {
    try {
      const res = await window.ALPApi.provisionScraperRdp(mode);
      if (res.code === 'SSH_UNREACHABLE') {
        _showSshUnreachableModal(res, mode);
        return;
      }
      if (res.sessionId && window.AlpTerminal) {
        const titles = {
          'full': 'Provisioning Windows RDP & RocketReach Worker',
          'test-ssh': 'Testing Windows RDP SSH & Environment',
          'requirements': 'Re-verifying RDP Python & Playwright Requirements',
          'update-scraper': 'Updating RocketReach Scraper (git pull)',
          'restart-worker': 'Deploying & Restarting RDP Scraper Worker',
        };
        window.AlpTerminal.streamModal({
          sessionId: res.sessionId,
          title: titles[mode] || 'Windows RDP Remote Operation',
          subtitle: `${_state.rdp.username}@${_state.rdp.host}:${_state.rdp.port}`,
          lockWhileRunning: mode !== 'test-ssh',
          onDone: () => refresh(true),
        });
      }
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'RDP operation failed', 'error');
    }
  }

  async function showOpenSshActivator() {
    try {
      const payload = _readRdpModalForm();
      if (payload.host) {
        const saved = await window.ALPApi.saveScraperRdpConfig(payload);
        if (saved.rdp) _state.rdp = saved.rdp;
      }
      const res = await window.ALPApi.getScraperSshBootstrap();
      _showSshUnreachableModal({
        host: _state.rdp.host || 'your Windows RDP',
        port: res.port || 22,
        bootstrapCommand: res.bootstrapCommand,
      }, 'full');
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Failed to generate activator command', 'error');
    }
  }

  function _showSshUnreachableModal(info, retryMode = 'full') {
    const cmd = info.bootstrapCommand || '';
    window.ALPModal.showModal({
      title: `Enable Remote Control on Windows RDP (Port ${info.port || 22})`,
      type: 'warning',
      width: '620px',
      hideButtons: true,
      content: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <p style="margin:0;font-size:13px;color:var(--text-secondary);line-height:1.5;">
            Windows OpenSSH (TCP port <strong>${esc(info.port || 22)}</strong>) is not enabled yet on <strong>${esc(info.host)}</strong>${info.reason ? ` (<code>${esc(info.reason)}</code>)` : ''}.
            <br>Run this <strong>1-line command once</strong> in Administrator PowerShell on your RDP — it enables Windows OpenSSH + Firewall rule in ~15 seconds so your ALP Panel can install &amp; manage everything remotely forever:
          </p>
          <div class="scr-code-block">${esc(cmd)}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" onclick="ScrapersPage.copyText(${JSON.stringify(cmd).replace(/"/g, '&quot;')})">📋 Copy PowerShell Command</button>
            <button type="button" class="btn btn-secondary" onclick="window.ALPModal.hideModal?.(); ScrapersPage.runProvision('${esc(retryMode)}')">🚀 I Ran It — Start Remote Setup Now</button>
          </div>
        </div>
      `,
    });
  }

  async function downloadWorkerInstaller(url, token) {
    try {
      const resp = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
      const blob = await resp.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'Install-ALP-RDP-Worker.ps1';
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (window.showToast) window.showToast('Downloaded pre-configured Install-ALP-RDP-Worker.ps1', 'success');
    } catch (err) {
      if (window.showToast) window.showToast(err.message || 'Download failed', 'error');
    }
  }

  return {
    render,
    init,
    destroy,
    refresh,
    setMode,
    selectCompanyPick,
    previewCompanies,
    startScrape,
    stopRun,
    deleteRun,
    openExplorer,
    closeExplorer,
    setLeadFilter,
    toggleLeadChip,
    copyText,
    clearTerminal,
    launchLoginBrowser,
    openRemoteBrowserModal,
    sendBrowserText,
    sendBrowserKey,
    sendBrowserReload,
    openProxyModal,
    submitProxyAction,
    openRdpSetupModal,
    saveRdpOnly,
    saveAndProvisionRdp,
    runProvision,
    showOpenSshActivator,
    downloadWorkerInstaller,
  };
})();

window.ScrapersPage = ScrapersPage;
