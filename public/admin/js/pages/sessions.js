/**
 * ALP - Live Sessions Page Module
 * Card-based session display with real-time updates, filters, detail panel
 * Fully featured with bulk-select mode, inline DOM card updates, and redirect actions.
 */
const SessionsPage = (() => {
  let socketListeners = [];
  let refreshTimer = null;
  let allSessions = [];
  let isInitialLoading = true;
  let cachedWebsites = [];
  let countryCombo = null;
  let filters = { website: '', country: '', device: '', search: '', status: 'active', hasData: false };
  
  // Bulk selection state
  let isSelectMode = false;
  let selectedSessionIds = new Set();
  let sessionView = localStorage.getItem('alp_session_view') || 'cards'; // persisted

  function sessionHasData(s) {
    if (!s || !s.metadata) return false;
    try {
      const meta = (typeof s.metadata === 'object') ? s.metadata : JSON.parse(s.metadata || '{}');
      return Array.isArray(meta.formData) && meta.formData.length > 0;
    } catch {
      return false;
    }
  }

  function buildSonarTicksSvg() {
    const lines = [];
    for (let deg = 0; deg < 360; deg += 10) {
      const isMajor = deg % 30 === 0;
      const rOuter = 108;
      const rInner = isMajor ? 100 : 104;
      const rad = ((deg - 90) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const x1 = (120 + rInner * cos).toFixed(2);
      const y1 = (120 + rInner * sin).toFixed(2);
      const x2 = (120 + rOuter * cos).toFixed(2);
      const y2 = (120 + rOuter * sin).toFixed(2);
      lines.push(`<line class="${isMajor ? 'sonar-tick-major' : 'sonar-tick-minor'}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`);
    }
    return lines.join('');
  }

  // --- Render ---
  function render() {
    isInitialLoading = true;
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
          <label class="filter-has-data" id="filter-has-data-wrap" for="filter-has-data">
            <input type="checkbox" id="filter-has-data" />
            <span>Has Data</span>
          </label>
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
        <div class="sessions-grid" id="sessions-grid" style="display:none;"></div>

        <!-- Tactical Sonar HUD Empty State (sibling of #sessions-grid so DOM updates never remove it) -->
        <div class="sessions-empty-hud" id="sessions-empty" role="status" aria-live="polite" style="display:none;">
          <!-- RADAR view (no sessions) -->
          <div class="sonar-view" id="sessions-empty-radar" style="display:none;">
            <div class="sonar-dish" aria-hidden="true">
              <svg class="sonar-svg" viewBox="0 0 240 240" focusable="false" aria-hidden="true">
                <circle class="sonar-outer-ring" cx="120" cy="120" r="108" />
                <circle class="sonar-range-ring" cx="120" cy="120" r="81" />
                <circle class="sonar-range-ring" cx="120" cy="120" r="54" />
                <circle class="sonar-range-ring" cx="120" cy="120" r="27" />
                <line class="sonar-crosshair" x1="12" y1="120" x2="228" y2="120" />
                <line class="sonar-crosshair" x1="120" y1="12" x2="120" y2="228" />
                ${buildSonarTicksSvg()}
                <circle class="sonar-origin" cx="120" cy="120" r="1.75" />
              </svg>
              <div class="sonar-inner">
                <div class="sonar-rotor">
                  <div class="sonar-cone"></div>
                  <div class="sonar-beam"></div>
                </div>
                <span class="sonar-blip" style="left:67.80%;top:37.07%;animation-delay:-3.400s;"></span>
                <span class="sonar-blip" style="left:59.06%;top:83.81%;animation-delay:-2.167s;"></span>
                <span class="sonar-blip" style="left:23.69%;top:40.42%;animation-delay:-0.778s;"></span>
              </div>
            </div>
            <p class="sonar-status-label">Listening for visitors…</p>
          </div>

          <!-- FILTERED view (sessions exist, hidden by active filters) -->
          <div class="sonar-view" id="sessions-empty-filtered" style="display:none;">
            <div class="sonar-filtered-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
                <line x1="4" y1="20" x2="20" y2="4"/>
              </svg>
            </div>
            <p class="sonar-filtered-title">No sessions match active filters</p>
            <button type="button" class="sonar-reset-btn" id="sessions-reset-filters-btn">Reset Filters</button>
          </div>
        </div>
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
    const radarView = document.getElementById('sessions-empty-radar');
    const filteredView = document.getElementById('sessions-empty-filtered');
    if (!grid) return;

    const filtered = getFilteredSessions();
    const activeCount = allSessions.filter(s => s.is_active).length;

    const liveCount = document.getElementById('live-count');
    if (liveCount) liveCount.textContent = activeCount;

    if (isInitialLoading && filtered.length === 0) {
      grid.innerHTML = '';
      grid.style.display = 'none';
      if (empty) empty.style.display = 'none';
      return;
    }

    if (filtered.length === 0) {
      grid.innerHTML = '';
      grid.style.display = 'none';
      if (empty) {
        const hasNarrowingFilter = Boolean(
          filters.hasData ||
          filters.website ||
          filters.country ||
          filters.device ||
          (filters.search && filters.search.trim()) ||
          filters.status === 'offline'
        );
        const isFilteredEmpty = (activeCount > 0) || (allSessions.length > 0 && hasNarrowingFilter);
        empty.style.display = 'flex';
        if (radarView) radarView.style.display = isFilteredEmpty ? 'none' : 'flex';
        if (filteredView) filteredView.style.display = isFilteredEmpty ? 'flex' : 'none';
      }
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
    if (filters.hasData) {
      filtered = filtered.filter(sessionHasData);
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
      isInitialLoading = false;
      renderSessionsGrid();
      populateFilters();
    } catch (err) {
      console.error('Failed to load sessions:', err);
      isInitialLoading = false;
      renderSessionsGrid();
    }
  }

  async function loadWebsites() {
    try {
      const data = await window.ALPApi.getWebsites();
      const websites = data.websites || data || [];
      cachedWebsites = websites;
      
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
      countryCombo = window.ALPCombobox.upgrade(select, {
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

  function resetAllFilters() {
    filters = { website: '', country: '', device: '', search: '', status: 'active', hasData: false };

    const searchInput = document.getElementById('session-search');
    if (searchInput) searchInput.value = '';

    const statusEl = document.getElementById('filter-status');
    if (statusEl) statusEl.value = 'active';

    const deviceEl = document.getElementById('filter-device');
    if (deviceEl) deviceEl.value = '';

    const hasDataEl = document.getElementById('filter-has-data');
    const hasDataWrap = document.getElementById('filter-has-data-wrap');
    if (hasDataEl) hasDataEl.checked = false;
    if (hasDataWrap) hasDataWrap.classList.remove('is-active');

    const countryEl = document.getElementById('filter-country');
    if (countryCombo && typeof countryCombo.setValue === 'function') {
      countryCombo.setValue('');
    } else if (countryEl) {
      countryEl.value = '';
    }

    const allWebsiteItem = document.querySelector('#filter-website-container .alp-dropdown-item[data-value=""]');
    if (allWebsiteItem) {
      allWebsiteItem.click();
    } else if (window.ALPWebsiteSelect && cachedWebsites.length) {
      window.ALPWebsiteSelect.create({
        containerId: 'filter-website-container',
        hiddenInputId: 'filter-website',
        websites: cachedWebsites,
        placeholder: 'All Scam Pages',
        selectedValue: '',
        onChange: (val) => {
          filters.website = val;
          renderSessionsGrid();
        }
      });
    }

    renderSessionsGrid();
  }

  // --- Init ---
  function init(queryParams = {}) {
    SessionDrawer.init({
      onSessionUpdated: (sid, data) => {
        const idx = allSessions.findIndex(s => s.id === sid);
        if (idx >= 0) {
          const wasActive = Boolean(allSessions[idx].is_active);
          const hadData = sessionHasData(allSessions[idx]);
          allSessions[idx] = { ...allSessions[idx], ...data };
          if (
            (wasActive !== Boolean(allSessions[idx].is_active)) ||
            (filters.hasData && hadData !== sessionHasData(allSessions[idx]))
          ) {
            renderSessionsGrid();
          } else {
            updateSessionCardDOM(allSessions[idx]);
          }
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

    const hasDataEl = document.getElementById('filter-has-data');
    const hasDataWrap = document.getElementById('filter-has-data-wrap');
    if (hasDataEl) {
      hasDataEl.addEventListener('change', () => {
        filters.hasData = hasDataEl.checked;
        if (hasDataWrap) hasDataWrap.classList.toggle('is-active', hasDataEl.checked);
        renderSessionsGrid();
        if (isSelectMode) {
          document.querySelectorAll('.session-card').forEach(card => card.classList.add('select-mode-active'));
        }
      });
    }

    const resetFiltersBtn = document.getElementById('sessions-reset-filters-btn');
    if (resetFiltersBtn) {
      resetFiltersBtn.addEventListener('click', resetAllFilters);
    }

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
                  if (filters.status === 'active') {
                    const cardEl = document.querySelector(`.session-card[data-session-id="${sid}"]`);
                    if (cardEl) cardEl.classList.add('ending');
                    setTimeout(() => renderSessionsGrid(), 450);
                  } else {
                    updateSessionCardDOM(allSessions[idx]);
                  }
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
        isInitialLoading = false;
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
        isInitialLoading = false;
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
          const wasActive = Boolean(allSessions[idx].is_active);
          const hadData = sessionHasData(allSessions[idx]);
          allSessions[idx] = { ...allSessions[idx], ...session };
          const nowActive = Boolean(allSessions[idx].is_active);
          const nowHasData = sessionHasData(allSessions[idx]);
          if (wasActive !== nowActive || (filters.hasData && hadData !== nowHasData)) {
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
    isInitialLoading = true;
    cachedWebsites = [];
    countryCombo = null;
    selectedSessionIds.clear();
    isSelectMode = false;
    filters = { website: '', country: '', device: '', search: '', status: 'active', hasData: false };
  }

  return { render, init, destroy, loadSessions, showRedirectModal };
})();

if (typeof window !== 'undefined') {
  window.SessionsPage = SessionsPage;
}
