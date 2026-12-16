/**
 * ALP - Live Sessions Page Module
 * Card-based session display with real-time updates, filters, detail panel
 * Fully featured with bulk-select mode, inline DOM card updates, and redirect actions.
 */
const SessionsPage = (() => {
  let socketListeners = [];
  let refreshTimer = null;
  let allSessions = [];
  let filters = { website: '', country: '', device: '', search: '', status: 'active' };
  
  // Bulk selection state
  let isSelectMode = false;
  let selectedSessionIds = new Set();
  let sessionView = localStorage.getItem('alp_session_view') || 'cards'; // persisted

  // --- Render ---
  function render() {
    return `
      <div class="sessions-page page-enter">
        <div class="page-header">
          <div>
            <div class="ph" style="--ph-accent:#22c55e;--ph-glow:rgba(34,197,94,0.5)">
              <div class="ph-eyebrow"><span class="ph-eyebrow-dot"></span>LIVE FEED · STREAMING</div>
              <h1 class="ph-title"><span class="ph-title-glyph">◉</span><span class="ph-title-text">Live Feed</span></h1>
              <p class="ph-sub">Monitor and manage active visitor sessions in real-time</p>
            </div>
          </div>
          <div class="header-actions">
            <span class="live-indicator"><span class="pulse-dot"></span> <span id="live-count">0</span> Live</span>
            <!-- View Toggle -->
            <div class="sess-view-toggle" id="sess-view-toggle">
              <button class="sess-view-btn active" data-view="cards" title="Card View">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
              </button>
              <button class="sess-view-btn" data-view="rows" title="Row View">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
              </button>
            </div>
            <button class="btn btn-outline" id="toggle-select-mode-btn">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>
              Select Mode
            </button>
          </div>
        </div>

        <!-- Filters -->
        <div class="filter-bar" id="filter-bar">
          <div class="search-wrap">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input type="text" id="session-search" placeholder="Search visitor, page, IP…" class="search-input" />
          </div>
          <select id="filter-status" class="filter-select filter-status-select">
            <option value="active">🟢 Live Sessions</option>
            <option value="">All Sessions</option>
            <option value="offline">⚫ Offline Only</option>
          </select>
          <div id="filter-website-container"></div>
          <select id="filter-country" class="filter-select"><option value="">All Countries</option></select>
          <select id="filter-device" class="filter-select">
            <option value="">🌐 All Devices</option>
            <option value="desktop">🖥️ Desktop</option>
            <option value="mobile">📱 Mobile</option>
            <option value="tablet">📱 Tablet</option>
          </select>
        </div>

        <!-- Bulk Selection Action Bar -->
        <div class="bulk-select-bar" id="bulk-select-bar" style="display: none;">
          <div class="bs-info">
            <span class="bs-count" id="bs-count">0 sessions selected</span>
          </div>
          <div class="bs-actions">
            <button class="btn btn-sm btn-outline" id="bs-select-all-btn">Select All</button>
            <button class="btn btn-sm btn-outline" id="bs-clear-btn">Clear Selection</button>
            <button class="btn btn-sm btn-primary" id="bs-redirect-btn">Redirect Selected</button>
            <button class="btn btn-sm btn-danger" id="bs-end-btn">End Selected</button>
            ${window.ALPAuth?.isGod?.() ? `<button class="btn btn-sm btn-danger-solid" id="bs-delete-btn">Delete Selected</button>` : ''}
            <button class="btn btn-sm btn-outline" id="bs-cancel-btn">Cancel</button>
          </div>
        </div>

        <!-- Sessions Grid -->
        <div class="sessions-grid" id="sessions-grid">
          <div class="sessions-radar-empty" id="sessions-empty" style="display:none;">
            <div class="sr-radar">
              <div class="sr-rings">
                <span class="sr-ring sr-ring-1"></span>
                <span class="sr-ring sr-ring-2"></span>
                <span class="sr-ring sr-ring-3"></span>
              </div>
              <div class="sr-scanner"></div>
              <div class="sr-crosshair">
                <div class="sr-cross-h"></div>
                <div class="sr-cross-v"></div>
              </div>
              <div class="sr-core">
                <div class="sr-core-dot"></div>
              </div>
            </div>
            <div class="sr-status">
              <span class="sr-status-pulse"></span>
              <span class="sr-status-text">Listening for visitors</span>
              <span class="sr-status-dots"><span>.</span><span>.</span><span>.</span></span>
            </div>
            <p class="sr-copy">The vault is quiet right now. Sessions appear here in real time as visitors land on your sites.</p>
            <div class="sr-actions">
              <a href="#/demo-pages" class="sr-action-btn">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
                Open Websites
              </a>
              <a href="#/analytics" class="sr-action-btn sr-action-btn-ghost">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                View Analytics
              </a>
            </div>
          </div>
        </div>

        <style>
          .sessions-radar-empty {
            grid-column: 1 / -1;
            display: flex; flex-direction: column;
            align-items: center; justify-content: center;
            padding: 48px 24px 60px;
            gap: 22px;
            text-align: center;
          }

          .sr-radar {
            position: relative;
            width: 220px; height: 220px;
            display: flex; align-items: center; justify-content: center;
          }
          .sr-rings, .sr-rings > * { position: absolute; inset: 0; }
          .sr-ring {
            border-radius: 50%;
            border: 1px solid rgba(212, 175, 55, 0.22);
            transform: scale(0);
            opacity: 0;
            animation: sr-ring-pulse 3.6s cubic-bezier(0.16, 1, 0.3, 1) infinite;
          }
          .sr-ring-2 { animation-delay: 1.2s; }
          .sr-ring-3 { animation-delay: 2.4s; }
          @keyframes sr-ring-pulse {
            0%   { transform: scale(0);   opacity: 0.85; border-color: rgba(212,175,55,0.55); }
            60%  {                        opacity: 0.30; }
            100% { transform: scale(1);   opacity: 0;    border-color: rgba(212,175,55,0.10); }
          }

          .sr-scanner {
            position: absolute; inset: 10px;
            border-radius: 50%;
            background: conic-gradient(
              from 0deg,
              rgba(212, 175, 55, 0)      0deg,
              rgba(212, 175, 55, 0)     260deg,
              rgba(212, 175, 55, 0.32) 340deg,
              rgba(212, 175, 55, 0.55) 358deg,
              rgba(212, 175, 55, 0)    360deg
            );
            animation: sr-sweep 3.8s linear infinite;
            mask: radial-gradient(circle, transparent 20%, #000 22%, #000 78%, transparent 80%);
            -webkit-mask: radial-gradient(circle, transparent 20%, #000 22%, #000 78%, transparent 80%);
          }
          @keyframes sr-sweep { to { transform: rotate(360deg); } }

          .sr-crosshair {
            position: absolute; inset: 20%;
            border-radius: 50%;
            border: 1px dashed rgba(212, 175, 55, 0.18);
          }
          .sr-cross-h, .sr-cross-v {
            position: absolute; background: rgba(212, 175, 55, 0.18);
          }
          .sr-cross-h { top: 50%; left: -10px; right: -10px; height: 1px; }
          .sr-cross-v { left: 50%; top: -10px; bottom: -10px; width: 1px; }

          .sr-core {
            position: absolute; width: 50px; height: 50px;
            border-radius: 50%;
            display: flex; align-items: center; justify-content: center;
            background: radial-gradient(circle, rgba(212, 175, 55, 0.18), rgba(212, 175, 55, 0.02) 70%, transparent 100%);
            box-shadow: 0 0 24px rgba(212, 175, 55, 0.18), inset 0 0 12px rgba(212, 175, 55, 0.08);
            border: 1px solid rgba(212, 175, 55, 0.3);
          }
          .sr-core-dot {
            width: 14px; height: 14px; border-radius: 50%;
            background: linear-gradient(135deg, #FFD86E, #D4AF37);
            box-shadow: 0 0 12px rgba(212, 175, 55, 0.7), 0 0 4px rgba(255, 255, 255, 0.3) inset;
            animation: sr-core-pulse 2.2s ease-in-out infinite;
          }
          @keyframes sr-core-pulse {
            0%,100% { transform: scale(1);    box-shadow: 0 0 12px rgba(212,175,55,0.7); }
            50%     { transform: scale(1.12); box-shadow: 0 0 18px rgba(212,175,55,1.0); }
          }

          .sr-status {
            display: inline-flex; align-items: center; gap: 8px;
            padding: 6px 14px 6px 12px;
            background: rgba(16, 185, 129, 0.1);
            border: 1px solid rgba(16, 185, 129, 0.3);
            border-radius: 999px;
            font-size: 12.5px; font-weight: 700;
            color: #10b981;
            letter-spacing: 0.3px;
            font-family: var(--font-mono);
          }
          .sr-status-pulse {
            width: 8px; height: 8px; border-radius: 50%;
            background: #10b981;
            box-shadow: 0 0 8px #10b981;
            animation: sr-status-blink 1.4s ease-in-out infinite;
          }
          @keyframes sr-status-blink { 50% { opacity: 0.4; transform: scale(0.85); } }
          .sr-status-dots span {
            display: inline-block;
            animation: sr-dot-blink 1.4s ease-in-out infinite;
          }
          .sr-status-dots span:nth-child(2) { animation-delay: 0.2s; }
          .sr-status-dots span:nth-child(3) { animation-delay: 0.4s; }
          @keyframes sr-dot-blink {
            0%, 60%, 100% { opacity: 0.25; }
            30%           { opacity: 1; }
          }

          .sr-copy {
            max-width: 400px;
            font-size: 13px; line-height: 1.6;
            color: var(--text-tertiary);
            margin: 0;
          }

          .sr-actions {
            display: flex; gap: 10px; flex-wrap: wrap; justify-content: center;
            margin-top: 6px;
          }
          .sr-action-btn {
            display: inline-flex; align-items: center; gap: 7px;
            padding: 8px 16px;
            background: linear-gradient(135deg, #D4AF37, #8f7222);
            color: #0a0a0a;
            font-size: 12.5px; font-weight: 700;
            border-radius: 8px; text-decoration: none;
            transition: all 0.15s var(--ease-out);
            border: 1px solid rgba(212, 175, 55, 0.4);
            box-shadow: 0 4px 14px rgba(212, 175, 55, 0.25);
          }
          .sr-action-btn:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 22px rgba(212, 175, 55, 0.4);
          }
          .sr-action-btn-ghost {
            background: transparent;
            color: var(--text-secondary);
            border: 1px solid var(--border-primary);
            box-shadow: none;
          }
          .sr-action-btn-ghost:hover {
            border-color: var(--accent-primary);
            color: var(--accent-primary);
            box-shadow: 0 4px 14px rgba(212, 175, 55, 0.15);
          }

          @media (max-width: 640px) {
            .sr-radar { width: 180px; height: 180px; }
            .sr-copy { font-size: 12px; }
          }
          @media (prefers-reduced-motion: reduce) {
            .sr-ring, .sr-scanner, .sr-core-dot, .sr-status-pulse, .sr-status-dots span {
              animation: none !important;
            }
          }
        </style>
      </div>
    `;
  }

  // --- Row View Renderer ---
  function renderSessionRow(s) {
    const pagePath = (s.current_page || '').toLowerCase();
    const isHolding = s.is_active && SessionTemplates.isLoadingPage(pagePath, s.current_page_type);
    const isWarning  = s.is_active && s.current_page_type === 'warning';
    const isOnline   = !!s.is_active;

    let rowClass = 'sess-row';
    if (isHolding)      rowClass += ' sess-row-holding';
    else if (isWarning) rowClass += ' sess-row-warning';
    else if (isOnline)  rowClass += ' sess-row-online';
    else                rowClass += ' sess-row-offline';

    const ledCls = isHolding ? 'holding' : isWarning ? 'warning' : isOnline ? 'online' : 'offline';
    const color    = SessionTemplates.avatarColor(s.visitor_id || s.id);
    const vid      = s.visitor_id || s.id || 'Unknown';
    const face = SessionTemplates.sessionFaceSvg(s.visitor_id || s.id, color);
    const flag     = s.country ? SessionTemplates.countryFlag(s.country) : '🌐';
    const dur      = SessionTemplates.sessionDuration(s.started_at);
    const siteHex  = s.website_color || '#6366f1';
    const page     = s.current_page || '/';
    const location = [s.city, s.country].filter(Boolean).join(', ') || '—';
    const device   = (s.device || '—');

    let formCount = 0;
    try {
      const meta = (typeof s.metadata === 'object') ? s.metadata : JSON.parse(s.metadata || '{}');
      formCount = (meta.formData && meta.formData.length) ? meta.formData.length : 0;
    } catch { }

    const esc = SessionTemplates.escapeHtml;

    return `
      <tr class="${rowClass}" data-sess-id="${s.id}" style="--row-site-color:${siteHex};">
        <td class="sess-td-status">
          <span class="sess-row-led ${ledCls}"></span>
        </td>
        <td class="sess-td-visitor">
          <div class="sess-row-visitor">
            <div class="sess-row-avatar">${face}</div>
            <span class="sess-row-vid" title="${esc(vid)}">${esc(vid.length > 14 ? vid.slice(0,14)+'…' : vid)}</span>
          </div>
        </td>
        <td class="sess-td-website">
          <div class="sess-row-website">
            <span class="sess-row-site-dot" style="background:${siteHex};box-shadow:0 0 5px ${siteHex}55;"></span>
            <span>${esc(s.website_name || '—')}</span>
          </div>
        </td>
        <td class="sess-td-page">
          <div class="sess-row-page" title="${esc(page)}">${esc(page.length > 36 ? page.slice(0,36)+'…' : page)}</div>
        </td>
        <td class="sess-td-loc">
          <span class="sess-row-loc">${flag} ${esc(location.length > 22 ? location.slice(0,22)+'…' : location)}</span>
        </td>
        <td class="sess-td-device">
          <span class="sess-row-device">${esc(device)}</span>
        </td>
        <td class="sess-td-dur">
          <span class="sess-row-dur">${esc(dur)}</span>
        </td>
        <td class="sess-td-badges">
          <div class="sess-row-badges">
            ${isHolding ? '<span class="sess-row-badge holding">⏳ Hold</span>' : ''}
            ${isWarning ? '<span class="sess-row-badge warning">🚨 Warn</span>' : ''}
            ${formCount > 0 ? `<span class="sess-row-badge form">📝 ${formCount}</span>` : ''}
          </div>
        </td>
        <td class="sess-td-actions">
          <div class="sess-row-actions">
            <button class="sess-row-btn" data-row-view="${s.id}">View</button>
          </div>
        </td>
      </tr>`;
  }

  // --- Render Sessions Grid ---
  function renderSessionsGrid() {
    const grid = document.getElementById('sessions-grid');
    const empty = document.getElementById('sessions-empty');
    if (!grid) return;

    const filtered = getFilteredSessions();

    const liveCount = document.getElementById('live-count');
    if (liveCount) liveCount.textContent = allSessions.filter(s => s.is_active).length;

    if (filtered.length === 0) {
      grid.innerHTML = '';
      if (empty) { empty.style.display = 'flex'; grid.appendChild(empty); }
      return;
    }
    if (empty) empty.style.display = 'none';

    if (sessionView === 'rows') {
      grid.className = 'sessions-grid-rows';
      grid.style.display = 'block';
      const rows = filtered.map(s => renderSessionRow(s)).join('');
      grid.innerHTML = `
        <div class="sess-rows-wrap">
          <table class="sess-rows-table">
            <colgroup>
              <col class="sess-td-status" style="width:40px">
              <col class="sess-td-visitor" style="width:180px">
              <col class="sess-td-website" style="width:150px">
              <col class="sess-td-page">
              <col class="sess-td-loc" style="width:160px">
              <col class="sess-td-device" style="width:90px">
              <col class="sess-td-dur" style="width:80px">
              <col class="sess-td-badges" style="width:110px">
              <col class="sess-td-actions" style="width:90px">
            </colgroup>
            <thead>
              <tr>
                <th class="sess-td-status"></th>
                <th class="sess-td-visitor">Visitor</th>
                <th class="sess-td-website">Website</th>
                <th class="sess-td-page">Current Page</th>
                <th class="sess-td-loc">Location</th>
                <th class="sess-td-device">Device</th>
                <th class="sess-td-dur">Duration</th>
                <th class="sess-td-badges">Status</th>
                <th class="sess-td-actions">Actions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
      return;
    }

    grid.className = 'sessions-grid';
    grid.style.display = '';
    grid.innerHTML = filtered.map(s => SessionTemplates.renderSessionCard(s, selectedSessionIds, isSelectMode)).join('');
  }

  function getFilteredSessions() {
    let filtered = allSessions;
    // Status filter (active / offline / all)
    if (filters.status === 'active') {
      filtered = filtered.filter(s => s.is_active);
    } else if (filters.status === 'offline') {
      filtered = filtered.filter(s => !s.is_active);
    }
    if (filters.search) {
      const q = filters.search.toLowerCase();
      filtered = filtered.filter(s =>
        (s.visitor_id || '').toLowerCase().includes(q) ||
        (s.current_page || '').toLowerCase().includes(q) ||
        (s.ip_address || '').toLowerCase().includes(q) ||
        (s.id || '').toLowerCase().includes(q)
      );
    }
    if (filters.website) {
      filtered = filtered.filter(s => String(s.website_id) === filters.website);
    }
    if (filters.country) {
      filtered = filtered.filter(s => (s.country || '').toLowerCase() === filters.country.toLowerCase());
    }
    if (filters.device) {
      filtered = filtered.filter(s => (s.device || '').toLowerCase() === filters.device.toLowerCase());
    }
    return filtered;
  }

  // --- Live card update helper (DOM replacement in real-time) ---
  function updateSessionCardDOM(s) {
    if (sessionView === 'rows') {
      const row = document.querySelector(`tr.sess-row[data-sess-id="${s.id}"]`);
      if (!row) return;
      const tmp = document.createElement('tbody');
      tmp.innerHTML = renderSessionRow(s);
      const newRow = tmp.firstElementChild;
      newRow.style.animation = 'row-hold-pulse 0.6s ease-out';
      row.replaceWith(newRow);
      return;
    }

    const card = document.querySelector(`.session-card[data-session-id="${s.id}"]`);
    if (!card) return;
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = SessionTemplates.renderSessionCard(s, selectedSessionIds, isSelectMode);
    const newCard = tempDiv.firstElementChild;
    newCard.classList.add('card-update-flash');
    card.replaceWith(newCard);
  }

  // --- Bulk Select UX controls ---
  function updateBulkSelectBar() {
    const bar = document.getElementById('bulk-select-bar');
    const countEl = document.getElementById('bs-count');
    if (!bar || !countEl) return;

    if (isSelectMode) {
      bar.style.display = 'flex';
      const size = selectedSessionIds.size;
      countEl.textContent = `${size} session${size !== 1 ? 's' : ''} selected`;
    } else {
      bar.style.display = 'none';
    }
  }

  function disableSelectMode() {
    isSelectMode = false;
    selectedSessionIds.clear();
    document.querySelectorAll('.session-card').forEach(card => {
      card.classList.remove('select-mode-active');
      card.classList.remove('selected');
    });
    const toggleBtn = document.getElementById('toggle-select-mode-btn');
    if (toggleBtn) {
      toggleBtn.classList.remove('active');
    }
    updateBulkSelectBar();
  }

  function enableSelectMode() {
    isSelectMode = true;
    document.querySelectorAll('.session-card').forEach(card => {
      card.classList.add('select-mode-active');
    });
    const toggleBtn = document.getElementById('toggle-select-mode-btn');
    if (toggleBtn) {
      toggleBtn.classList.add('active');
    }
    updateBulkSelectBar();
  }

  // Drawer rendering and action handling is now delegated to the SessionDrawer component

  // --- Redirect Modal with Context-Aware Suggestions ---
  function showRedirectModal(sessionId) {
    SessionRedirectModal.show(sessionId);
  }

  // --- Data Loading ---
  async function loadSessions() {
    try {
      const data = await window.ALPApi.getSessions();
      allSessions = data.sessions || data || [];
      renderSessionsGrid();
      populateFilters();
    } catch (err) {
      console.error('Failed to load sessions:', err);
    }
  }

  async function loadWebsites() {
    try {
      const data = await window.ALPApi.getWebsites();
      const websites = data.websites || data || [];
      
      window.ALPWebsiteSelect.create({
        containerId: 'filter-website-container',
        hiddenInputId: 'filter-website',
        websites: websites,
        placeholder: 'All Scam Pages',
        selectedValue: filters.website,
        onChange: (val) => {
          filters.website = val;
          renderSessionsGrid();
        }
      });

      if (document.getElementById('bulk-website-container')) {
        window.ALPWebsiteSelect.create({
          containerId: 'bulk-website-container',
          hiddenInputId: 'bulk-website',
          websites: websites,
          placeholder: 'All Scam Pages',
          selectedValue: '',
          fullWidth: true
        });
      }
    } catch (e) { /* ignore */ }
  }

  function populateFilters() {
    const countries = [...new Set(allSessions.map(s => s.country).filter(Boolean))];
    const select = document.getElementById('filter-country');
    if (!select || select.dataset.alpComboDone) return;
    // Upgrade to searchable combobox — the country list can be long. Uses
    // real flag emojis as icons; keeps "All Countries" as the first row.
    if (window.ALPCombobox) {
      const items = [{ value: '', label: 'All Countries', icon: { type: 'emoji', text: '🌍' } }]
        .concat(countries.sort().map(c => ({
          value: c,
          label: c,
          icon: { type: 'html', html: SessionTemplates.countryFlag(c) },
        })));
      window.ALPCombobox.upgrade(select, {
        placeholder: 'All Countries',
        searchPlaceholder: 'Search country…',
        items,
        includeEmpty: true,
      });
    } else if (select.options.length <= 1) {
      countries.sort().forEach(c => {
        const opt = document.createElement('option');
        opt.value = c; opt.textContent = c;
        select.appendChild(opt);
      });
    }
  }

  // --- Init ---
  function init(queryParams = {}) {
    SessionDrawer.init({
      onSessionUpdated: (sid, data) => {
        const idx = allSessions.findIndex(s => s.id === sid);
        if (idx >= 0) {
          allSessions[idx] = { ...allSessions[idx], ...data };
          updateSessionCardDOM(allSessions[idx]);
        }
      },
      onSessionDeleted: (sid) => {
        const card = document.querySelector(`.session-card[data-session-id="${sid}"]`);
        if (card) card.classList.add('ending');
        setTimeout(() => {
          allSessions = allSessions.filter(s => s.id !== sid);
          renderSessionsGrid();
        }, 500);
      }
    });

    loadSessions();
    loadWebsites();

    // Deep-link: opening #/sessions?id=<sessionId> auto-opens that session's
    // drawer. Used by notification-dropdown clicks so an alert like "New
    // Visitor Live" takes the admin straight to that visitor's details.
    if (queryParams && queryParams.id) {
      setTimeout(() => {
        try { window.SessionDrawer.open(queryParams.id); } catch {}
      }, 100);
    }

    // View toggle (cards ↔ rows)
    const viewToggle = document.getElementById('sess-view-toggle');
    if (viewToggle) {
      // Set initial active state from persisted sessionView
      viewToggle.querySelectorAll('.sess-view-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.view === sessionView)
      );
      viewToggle.addEventListener('click', (e) => {
        const btn = e.target.closest('.sess-view-btn');
        if (!btn || btn.dataset.view === sessionView) return;
        sessionView = btn.dataset.view;
        localStorage.setItem('alp_session_view', sessionView);
        viewToggle.querySelectorAll('.sess-view-btn').forEach(b =>
          b.classList.toggle('active', b.dataset.view === sessionView)
        );
        // Select mode is card-only — disable it when switching to rows
        const selectBtn = document.getElementById('toggle-select-mode-btn');
        if (selectBtn) selectBtn.style.display = sessionView === 'rows' ? 'none' : '';
        if (sessionView === 'rows' && isSelectMode) disableSelectMode();
        renderSessionsGrid();
      });
    }

    // Hide select mode button when starting in row view
    const _selBtn = document.getElementById('toggle-select-mode-btn');
    if (_selBtn && sessionView === 'rows') _selBtn.style.display = 'none';

    // Select Mode toggle
    const toggleSelectBtn = document.getElementById('toggle-select-mode-btn');
    if (toggleSelectBtn) {
      toggleSelectBtn.addEventListener('click', () => {
        if (isSelectMode) {
          disableSelectMode();
        } else {
          enableSelectMode();
        }
      });
    }

    // Search
    const searchInput = document.getElementById('session-search');
    if (searchInput) {
      let debounce = null;
      searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          filters.search = searchInput.value;
          renderSessionsGrid();
        }, 250);
      });
    }

    // Filters
    ['filter-status', 'filter-website', 'filter-country', 'filter-device'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => {
        filters[id.replace('filter-', '')] = el.value;
        renderSessionsGrid();
        if (isSelectMode) {
          // Re-evaluate checkboxes classes in DOM
          document.querySelectorAll('.session-card').forEach(card => card.classList.add('select-mode-active'));
        }
      });
    });

    const grid = document.getElementById('sessions-grid');
    if (grid) {
      grid.addEventListener('click', (e) => {
        // Row view clicks
        const rowViewBtn = e.target.closest('[data-row-view]');
        if (rowViewBtn) { SessionDrawer.open(rowViewBtn.dataset.rowView); return; }
        const row = e.target.closest('.sess-row');
        if (row && row.dataset.sessId) { SessionDrawer.open(row.dataset.sessId); return; }

        const card = e.target.closest('.session-card');
        if (!card) return;

        // If Select Mode is active, click toggles checkbox and selection status
        if (isSelectMode) {
          const sid = card.dataset.sessionId;
          if (selectedSessionIds.has(sid)) {
            selectedSessionIds.delete(sid);
            card.classList.remove('selected');
          } else {
            selectedSessionIds.add(sid);
            card.classList.add('selected');
          }
          updateBulkSelectBar();
          return;
        }

        const viewBtn = e.target.closest('.session-view-btn');
        if (viewBtn) { SessionDrawer.open(viewBtn.dataset.sid); return; }

        const redirectBtn = e.target.closest('.session-redirect-btn');
        if (redirectBtn) {
          const sid = redirectBtn.dataset.sid;
          showRedirectModal(sid);
          return;
        }

        const endBtn = e.target.closest('.session-end-btn');
        if (endBtn) {
          const sid = endBtn.dataset.sid;
          window.showModal({
            title: 'End Session',
            content: `<p>Are you sure you want to force-end this session?</p>`,
            onConfirm: async () => {
              try {
                await window.ALPApi.endSession(sid);
                window.showToast('Session ended successfully', 'success');
                const idx = allSessions.findIndex(x => x.id === sid);
                if (idx >= 0) {
                  allSessions[idx].is_active = false;
                  updateSessionCardDOM(allSessions[idx]);
                }
              } catch (err) { window.showToast('Failed to end session: ' + err.message, 'error'); }
            }
          });
          return;
        }

        const deleteBtn = e.target.closest('.session-delete-btn');
        if (deleteBtn) {
          const sid = deleteBtn.dataset.sid;
          window.showModal({
            title: 'Delete Session',
            content: `<p>Are you sure you want to permanently delete this session? All recorded page views and data will be lost.</p>`,
            type: 'danger',
            onConfirm: async () => {
              try {
                await window.ALPApi.deleteSession(sid);
                window.showToast('Session deleted permanently', 'success');
                const card = document.querySelector(`.session-card[data-session-id="${sid}"]`);
                if (card) card.classList.add('ending');
                setTimeout(() => {
                  allSessions = allSessions.filter(x => x.id !== sid);
                  renderSessionsGrid();
                }, 500);
              } catch (err) { window.showToast('Failed to delete session: ' + err.message, 'error'); }
            }
          });
          return;
        }

        // Click card details fallback
        if (!e.target.closest('.session-card-actions')) {
          SessionDrawer.open(card.dataset.sessionId);
        }
      });
    }

    // Bulk select bar events
    const bsSelectAll = document.getElementById('bs-select-all-btn');
    if (bsSelectAll) {
      bsSelectAll.addEventListener('click', () => {
        const filtered = getFilteredSessions();
        filtered.forEach(s => selectedSessionIds.add(s.id));
        document.querySelectorAll('.session-card').forEach(card => card.classList.add('selected'));
        updateBulkSelectBar();
      });
    }

    const bsClear = document.getElementById('bs-clear-btn');
    if (bsClear) {
      bsClear.addEventListener('click', () => {
        selectedSessionIds.clear();
        document.querySelectorAll('.session-card.selected').forEach(card => card.classList.remove('selected'));
        updateBulkSelectBar();
      });
    }

    const bsCancel = document.getElementById('bs-cancel-btn');
    if (bsCancel) {
      bsCancel.addEventListener('click', disableSelectMode);
    }

    const bsRedirect = document.getElementById('bs-redirect-btn');
    if (bsRedirect) {
      bsRedirect.addEventListener('click', () => {
        const size = selectedSessionIds.size;
        if (size === 0) { window.showToast('No sessions selected', 'warning'); return; }
        
        window.showModal({
          title: `⚡ Redirect ${size} Session${size !== 1 ? 's' : ''}`,
          content: `
            <div style="margin-bottom:12px;">
              <label style="display:block;font-size:13px;color:var(--text-secondary);margin-bottom:6px;">Target URL</label>
              <input type="url" id="bs-redirect-url" placeholder="https://example.com" class="form-input" />
            </div>
          `,
          onConfirm: async () => {
            const url = document.getElementById('bs-redirect-url').value.trim();
            if (!url) { window.showToast('Enter a target URL', 'warning'); return; }
            
            const ids = Array.from(selectedSessionIds);
            let ok = 0, fail = 0;
            await Promise.all(ids.map(async id => {
              try {
                await window.ALPApi.redirectSession(id, url);
                ok++;
              } catch {
                fail++;
              }
            }));
            window.showToast(`Redirected ${ok} session${ok !== 1 ? 's' : ''}${fail ? ` (${fail} failed)` : ''}`, ok ? 'success' : 'error');
            disableSelectMode();
          }
        });
      });
    }

    const bsEnd = document.getElementById('bs-end-btn');
    if (bsEnd) {
      bsEnd.addEventListener('click', () => {
        const size = selectedSessionIds.size;
        if (size === 0) { window.showToast('No sessions selected', 'warning'); return; }

        window.showModal({
          title: `⛔ End ${size} Session${size !== 1 ? 's' : ''}`,
          content: `<p>Are you sure you want to force-end ${size} selected session${size !== 1 ? 's' : ''}?</p>`,
          onConfirm: async () => {
            const ids = Array.from(selectedSessionIds);
            let ok = 0, fail = 0;
            await Promise.all(ids.map(async id => {
              try {
                await window.ALPApi.endSession(id);
                ok++;
                const idx = allSessions.findIndex(s => s.id === id);
                if (idx >= 0) allSessions[idx].is_active = false;
              } catch {
                fail++;
              }
            }));
            window.showToast(`Ended ${ok} session${ok !== 1 ? 's' : ''}${fail ? ` (${fail} failed)` : ''}`, ok ? 'success' : 'error');
            renderSessionsGrid();
            disableSelectMode();
          }
        });
      });
    }

    const bsDelete = document.getElementById('bs-delete-btn');
    if (bsDelete) {
      bsDelete.addEventListener('click', () => {
        const size = selectedSessionIds.size;
        if (size === 0) { window.showToast('No sessions selected', 'warning'); return; }

        window.showModal({
          title: `🗑️ Delete ${size} Session${size !== 1 ? 's' : ''}`,
          content: `<p>Are you sure you want to permanently delete ${size} selected session${size !== 1 ? 's' : ''}? All recorded page views and data will be lost.</p>`,
          type: 'danger',
          onConfirm: async () => {
            const ids = Array.from(selectedSessionIds);
            let ok = 0, fail = 0;
            await Promise.all(ids.map(async id => {
              try {
                await window.ALPApi.deleteSession(id);
                ok++;
                allSessions = allSessions.filter(s => s.id !== id);
              } catch {
                fail++;
              }
            }));
            window.showToast(`Deleted ${ok} session${ok !== 1 ? 's' : ''}${fail ? ` (${fail} failed)` : ''}`, ok ? 'success' : 'error');
            renderSessionsGrid();
            disableSelectMode();
          }
        });
      });
    }

    // Socket listeners for real-time smoothness
    if (window.ALPSocket) {
      const onNewSession = (session) => {
        const exists = allSessions.find(s => s.id === session.id);
        if (!exists) {
          allSessions.unshift(session);
          renderSessionsGrid();
          // Fire the "new row" shimmer/drop animation once the DOM settles
          requestAnimationFrame(() => {
            const el = document.querySelector(`.session-card[data-session-id="${session.id}"], .sess-row[data-sess-id="${session.id}"]`);
            if (el) {
              el.classList.add('alp-new-row', 'is-new');
              setTimeout(() => el.classList.remove('alp-new-row', 'is-new'), 2000);
            }
          });
        }
      };
      window.ALPSocket.on('admin:session:new', onNewSession);
      socketListeners.push(['admin:session:new', onNewSession]);

      const onSessionUpdate = (payload) => {
        // Polling sends the full sessions array; WebSocket sends a single object.
        if (Array.isArray(payload)) {
          payload.forEach(s => {
            const idx = allSessions.findIndex(x => x.id === s.id);
            if (idx >= 0) allSessions[idx] = { ...allSessions[idx], ...s };
            else allSessions.unshift(s);
          });
          renderSessionsGrid();
          return;
        }
        const session = payload;
        const idx = allSessions.findIndex(s => s.id === session.id);
        if (idx >= 0) {
          const wasInactive = !allSessions[idx].is_active;
          allSessions[idx] = { ...allSessions[idx], ...session };
          if (wasInactive && session.is_active) {
            renderSessionsGrid();
          } else {
            updateSessionCardDOM(allSessions[idx]);
          }
        } else {
          allSessions.unshift(session);
          renderSessionsGrid();
        }
      };
      window.ALPSocket.on('admin:session:update', onSessionUpdate);
      socketListeners.push(['admin:session:update', onSessionUpdate]);

      const onSessionEnd = (data) => {
        const sid = data.id || data.sessionId;
        const card = document.querySelector(`.session-card[data-session-id="${sid}"]`);
        if (card) card.classList.add('ending');
        setTimeout(() => {
          // Mark inactive in local state — do NOT delete from allSessions.
          // If the visitor reconnects within the grace period, admin:session:update
          // will arrive with is_active=1 and the session will reappear above.
          const idx = allSessions.findIndex(s => s.id === sid);
          if (idx >= 0) {
            allSessions[idx] = { ...allSessions[idx], is_active: 0 };
          }
          renderSessionsGrid();
        }, 500);
      };
      window.ALPSocket.on('admin:session:end', onSessionEnd);
      socketListeners.push(['admin:session:end', onSessionEnd]);

      const onSessionsCleared = () => {
        allSessions = [];
        renderSessionsGrid();
        window.showToast('All sessions have been cleared', 'info');
      };
      window.ALPSocket.on('admin:sessions:cleared', onSessionsCleared);
      socketListeners.push(['admin:sessions:cleared', onSessionsCleared]);

      const onConnect = () => {
        console.log('[SessionsPage] Socket connected/reconnected. Reloading sessions to sync.');
        loadSessions();
      };
      window.ALPSocket.on('connect', onConnect);
      socketListeners.push(['connect', onConnect]);
    }

    // Auto-refresh fallback (safeguard)
    refreshTimer = setInterval(loadSessions, 12000);
  }

  function destroy() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (window.ALPSocket) {
      socketListeners.forEach(([ev, fn]) => window.ALPSocket.off(ev, fn));
    }
    socketListeners = [];
    allSessions = [];
    selectedSessionIds.clear();
    isSelectMode = false;
    filters = { website: '', country: '', device: '', search: '', status: 'active' };
  }

  return { render, init, destroy, loadSessions, showRedirectModal };
})();

if (typeof window !== 'undefined') {
  window.SessionsPage = SessionsPage;
}
