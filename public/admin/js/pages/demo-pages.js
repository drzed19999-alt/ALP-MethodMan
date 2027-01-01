/**
 * ALP - Demo Pages Manager (Core)
 * Workspace uses a 3-tab layout: Upload → Files → Registry
 * Auto-advances to Files tab after upload.
 * Files tab shows linked/unlinked status per file.
 *
 * Modals & field logic → demo-pages-modals.js
 */
const DemoPagesPage = (() => {
  window.DemoPagesState = { selectedWebsiteId: null, websites: [], pages: [], selectedPageIds: new Set() };
  function S() { return window.DemoPagesState; }

  let _currentTab = 'upload';
  let _siteFiles  = [];
  let _viewMode   = localStorage.getItem('dp-vault-view') || 'grid';
  let _filters    = (() => { try { return new Set(JSON.parse(localStorage.getItem('dp-vault-filters') || '[]')); } catch { return new Set(); } })();
  let _pinnedIds  = (() => { try { return new Set(JSON.parse(localStorage.getItem('dp-vault-pins') || '[]')); } catch { return new Set(); } })();

  // ─── Utils ────────────────────────────────────────────────────────────────
  function esc(s) { if (!s) return ''; const d=document.createElement('div'); d.textContent=String(s); return d.innerHTML; }
  function getTypeInfo(v) { return DemoPagesFields.getTypeInfo(v); }
  function renderFieldPills(fields) {
    if (!fields||!fields.length) return '<span style="color:var(--text-tertiary);font-size:11px;font-style:italic;">No fields</span>';
    return fields.map(f=>`<span class="dp-field-pill">${esc(f)}</span>`).join('');
  }
  function avatarColor(str) {
    const c=['#6366f1','#10b981','#f59e0b','#ef4444','#3b82f6','#8b5cf6','#ec4899','#14b8a6'];
    let h=0; for(let i=0;i<str.length;i++) h=str.charCodeAt(i)+((h<<5)-h);
    return c[Math.abs(h)%c.length];
  }
  function hexRgb(hex) {
    const h=hex.replace('#','');
    return [parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16)];
  }
  function isLinked(fileName) {
    const base = fileName.replace(/\.html$/i,'');
    return S().pages.find(p => { const segs=p.url.split('/'); return segs[segs.length-1]===base; }) || null;
  }

  // ─── Root render ──────────────────────────────────────────────────────────
  function render() {
    return `
      <div class="dp-page" id="demo-pages-root">

        <!-- ── Top-level tab bar ──────────────────────────────────────────── -->
        <div class="dp-top-tab-bar">
          <button class="dp-top-tab dp-top-tab--active" data-top-tab="sites">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
            Files
          </button>
          <button class="dp-top-tab" data-top-tab="email-logos">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 7l-10 7L2 7"/></svg>
            Email Logos
          </button>
          <button class="dp-top-tab" data-top-tab="onion-site">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21h18M5 21V7l8-4v18M19 21V11l-6-4M9 9v.01M9 13v.01M9 17v.01"/></svg>
            Onion Site
          </button>
          <div class="dp-top-tab-line"></div>
        </div>

        <!-- ── Top panels ─────────────────────────────────────────────────── -->
        <div id="dp-top-panel-sites">

        <!-- Card Grid View -->
        <div id="dp-view-cards" class="dp-view dp-view--active">
          <!-- Gold-rush hero header -->
          <div class="dp-header dp-header--gold">
            <div class="dp-header-left">
              <div class="dp-header-eyebrow">
                <span class="dp-header-eyebrow-dot"></span>
                <span>OUTLAWS · Operator Console</span>
              </div>
              <h1 class="dp-title dp-title--gold">
                <span class="dp-title-glyph">✦</span>
                <span>The Vault</span>
                <span class="dp-title-count" id="dp-hero-count" title="Total scam pages">—</span>
              </h1>
              <p class="dp-subtitle dp-subtitle--gold">
                <span id="dp-hero-live-count">—</span> live · <span id="dp-hero-off-count">—</span> offline
                <span class="dp-subtitle-sep">·</span>
                Pick a rig to open its workspace.
              </p>
            </div>
            <div class="dp-header-actions">
              <button id="dp-guide-btn" class="dp-btn-ghost dp-btn-ghost--gold">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 015.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                Guide
              </button>
              <button id="dp-add-website-ai-btn" class="dp-btn-ghost dp-btn-ghost--ai" style="display:none;">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
                Create with AI
              </button>
              <button id="dp-add-website-btn" class="dp-btn-hero dp-btn-hero--gold">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                Add Scam Page
              </button>
            </div>
          </div>

          <div class="dp-toolbar-row">
            <div class="dp-search-bar-wrap">
              <div class="dp-search-bar-inner dp-search-bar-inner--gold">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;color:#D4AF37;"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                <input
                  id="dp-site-search"
                  type="search"
                  placeholder="Search the vault by site name…"
                  class="dp-search-input"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck="false"
                  name="dp-search-${Math.random().toString(36).slice(2,10)}"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other" />
                <button id="dp-site-search-clear" class="dp-search-clear" style="display:none;" title="Clear">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
              <span id="dp-search-count" class="dp-search-count" style="display:none;"></span>
            </div>
            <div class="dp-filter-chips" id="dp-filter-chips"></div>
            <div class="dp-view-toggle">
              <button class="dp-view-toggle-btn" data-view="grid" title="Grid view">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
              </button>
              <button class="dp-view-toggle-btn" data-view="list" title="List view">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              </button>
            </div>
          </div>
          <div id="dp-site-cards"></div>
        </div>

        <!-- Workspace View -->
        <div id="dp-view-workspace" class="dp-view dp-view--hidden">

          <!-- Back nav -->
          <div class="dp-ws-nav">
            <button id="dp-back-btn" class="dp-ws-back-btn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
              All Scam Pages
            </button>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
            <span id="dp-ws-bc-name" style="font-size:13px;font-weight:600;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px;"></span>
          </div>

          <!-- Hero banner -->
          <div id="dp-ws-hero" class="dp-ws-hero">
            <div id="dp-ws-hero-bg" class="dp-ws-hero-bg"></div>
            <div class="dp-ws-hero-body">
              <div id="dp-ws-logo" class="dp-ws-logo"></div>
              <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;flex-wrap:wrap;">
                  <span id="dp-ws-name" style="font-size:20px;font-weight:800;color:var(--text-primary);letter-spacing:-.3px;"></span>
                  <span id="dp-ws-status"></span>
                </div>
                <div id="dp-ws-meta" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"></div>
              </div>
              <div id="dp-ws-stats" class="dp-ws-stats"></div>
            </div>
          </div>

          <!-- ── Tab bar ──────────────────────────────────────────────────── -->
          <div class="dp-tab-bar">
            ${window.ALPAuth?.isGod?.() ? `<button class="dp-tab dp-tab--active" data-tab="upload">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
              Upload
            </button>` : ''}
            <button class="dp-tab${window.ALPAuth?.isGod?.() ? '' : ' dp-tab--active'}" data-tab="files">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              Files on Server
              <span class="dp-tab-pill" id="dp-tab-files-count"></span>
            </button>
            <button class="dp-tab" data-tab="registry">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="15" y2="13"/></svg>
              Page Registry
              <span class="dp-tab-pill" id="dp-tab-reg-count"></span>
            </button>
            <button class="dp-tab" data-tab="settings">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
              Settings
            </button>
            <div class="dp-tab-bar-line"></div>
          </div>

          <!-- ── Tab panels ─────────────────────────────────────────────── -->
          <div class="dp-panels-wrap">

            <!-- PANEL 1: Upload -->
            <div id="dp-panel-upload" class="dp-panel${window.ALPAuth?.isGod?.() ? ' dp-panel--active' : ''}">
              <div class="dp-panel-inner">
                <div class="dp-upload-hint">
                  <div class="dp-upload-hint-icon">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                  </div>
                  <div>
                    <div style="font-size:14px;font-weight:700;color:var(--text-primary);margin-bottom:3px;">Upload Scam Page Folder</div>
                    <div style="font-size:12px;color:var(--text-muted);">Select your site folder — all <code>.html</code> files will be deployed to <span id="dp-upload-path" style="color:var(--accent-primary);font-family:var(--font-mono);"></span></div>
                  </div>
                </div>

                <div class="dp-drop-zone" id="dp-drop-area">
                  <div class="dp-drop-icon-wrap">
                    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                  </div>
                  <p style="font-size:13px;font-weight:600;color:var(--text-tertiary);margin:0 0 4px;">Drag &amp; drop files here</p>
                  <p style="font-size:11px;color:var(--text-placeholder);margin:0 0 14px;">or choose below — folder or individual .html files</p>
                  <input type="file" id="dp-folder-input" webkitdirectory multiple style="display:none;"/>
                  <input type="file" id="dp-files-input" accept=".html,.htm,.css,.js,.png,.jpg,.jpeg,.gif,.svg,.webp,.ico,.woff,.woff2,.ttf" multiple style="display:none;"/>
                  <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
                    <button id="dp-folder-pick-btn" class="dp-pick-btn">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                      Choose Folder
                    </button>
                    <button id="dp-files-pick-btn" class="dp-pick-btn" style="background:rgba(99,102,241,.1);color:#a5b4fc;border-color:rgba(99,102,241,.25);">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                      Choose Files
                    </button>
                  </div>
                </div>

                <div id="dp-folder-preview" style="display:none;margin-top:14px;"></div>

                <div style="display:flex;align-items:center;justify-content:space-between;margin-top:18px;flex-wrap:wrap;gap:10px;">
                  <span style="font-size:11px;color:var(--text-placeholder);">Non-HTML files (CSS, JS, images) are also supported</span>
                  <button id="dp-folder-upload-btn" class="dp-upload-btn" disabled>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                    Upload to Server
                  </button>
                </div>
              </div>
            </div>

            <!-- PANEL 2: Files on Server -->
            <div id="dp-panel-files" class="dp-panel${window.ALPAuth?.isGod?.() ? '' : ' dp-panel--active'}">
              <div class="dp-panel-inner">
                <div id="dp-warning-banner"></div>
                <div id="dp-files-list">
                  <div class="dp-loading"><div class="dp-spinner"></div><span>Loading files…</span></div>
                </div>
              </div>
            </div>

            <!-- PANEL 3: Registry -->
            <div id="dp-panel-registry" class="dp-panel">
              <div class="dp-panel-inner">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:10px;">
                  <div>
                    <div style="font-size:13px;font-weight:700;color:var(--text-primary);">Page Registry</div>
                    <div style="font-size:11px;color:var(--text-muted);">Map HTML files to form types &amp; captured fields</div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <button class="dp-btn-ghost" id="dp-import-btn" style="padding:7px 14px;font-size:12px;" title="Import pages from a JSON export">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                      Import
                    </button>
                    <button class="dp-btn-ghost" id="dp-select-all-btn" style="padding:7px 14px;font-size:12px;">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
                      Select All
                    </button>
                    <button class="dp-add-btn" id="dp-add-btn">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                      Add Page Entry
                    </button>
                  </div>
                </div>
                <div class="dp-grid" id="dp-grid">
                  <div class="dp-loading"><div class="dp-spinner"></div><span>Loading…</span></div>
                </div>
              </div>
            </div>

            <!-- PANEL 4: Settings -->
            <div id="dp-panel-settings" class="dp-panel">
              <div class="dp-panel-inner" id="dp-settings-inner">
                <div class="dp-loading"><div class="dp-spinner"></div><span>Loading settings…</span></div>
              </div>
            </div>

          </div><!-- /panels-wrap -->
        </div><!-- /workspace -->
        </div><!-- /dp-top-panel-sites -->

        <!-- Email Logos panel -->
        <div id="dp-top-panel-email-logos" style="display:none;"></div>

        <!-- Onion Site panel -->
        <div id="dp-top-panel-onion-site" style="display:none;"></div>

      </div><!-- /dp-page -->

      <style>
        .dp-top-tab-bar {
          display: flex; align-items: center; gap: 2px;
          border-bottom: 1px solid var(--border-color);
          margin-bottom: 20px; position: relative;
        }
        .dp-top-tab {
          display: inline-flex; align-items: center; gap: 7px;
          padding: 9px 16px; border: none; background: none;
          font-size: 13px; font-weight: 600; color: var(--text-tertiary);
          cursor: pointer; border-bottom: 2px solid transparent;
          margin-bottom: -1px; border-radius: 0; transition: color .15s;
          white-space: nowrap;
        }
        .dp-top-tab:hover { color: var(--text-secondary); }
        .dp-top-tab--active { color: var(--accent-primary); border-bottom-color: var(--accent-primary); }
        .dp-top-tab-line { flex: 1; }
      </style>
    `;
  }

  // ─── View transitions ──────────────────────────────────────────────────────
  function showView(name) {
    const cards = document.getElementById('dp-view-cards');
    const ws    = document.getElementById('dp-view-workspace');
    if (!cards||!ws) return;
    if (name === 'workspace') {
      cards.style.animation = 'dpSL .24s ease forwards';
      setTimeout(() => {
        cards.className='dp-view dp-view--hidden'; cards.style.animation='';
        ws.className='dp-view dp-view--active';
        ws.style.animation='dpSR .24s ease forwards';
        document.getElementById('demo-pages-root')?.scrollIntoView({behavior:'smooth',block:'start'});
      }, 200);
    } else {
      ws.style.animation = 'dpOR .24s ease forwards';
      setTimeout(() => {
        ws.className='dp-view dp-view--hidden'; ws.style.animation='';
        cards.className='dp-view dp-view--active';
        cards.style.animation='dpOL .24s ease forwards';
        document.getElementById('demo-pages-root')?.scrollIntoView({behavior:'smooth',block:'start'});
      }, 200);
    }
  }

  // ─── Tab switching ─────────────────────────────────────────────────────────
  function switchTab(name, fromLeft) {
    if (_currentTab === name) return;
    const prev = _currentTab;
    _currentTab = name;

    // Update tab buttons
    document.querySelectorAll('.dp-tab').forEach(b => {
      b.classList.toggle('dp-tab--active', b.dataset.tab === name);
    });

    // Slide panels
    const outAnim = fromLeft !== false ? 'dpPSL .22s ease forwards' : 'dpPSR .22s ease forwards';
    const inAnim  = fromLeft !== false ? 'dpPIR .22s ease forwards' : 'dpPIL .22s ease forwards';

    const prevPanel = document.getElementById(`dp-panel-${prev}`);
    const nextPanel = document.getElementById(`dp-panel-${name}`);
    if (!prevPanel||!nextPanel) return;

    prevPanel.style.animation = outAnim;
    setTimeout(() => {
      prevPanel.classList.remove('dp-panel--active'); prevPanel.style.animation='';
      nextPanel.classList.add('dp-panel--active');
      nextPanel.style.animation = inAnim;
      setTimeout(() => nextPanel.style.animation='', 240);
      // Load data on demand
      if (name === 'files') {
        const filesModule = window.DemoPagesFiles;
        if (filesModule && typeof filesModule.loadFiles === 'function') {
          filesModule.loadFiles().then(() => filesModule.renderFilesList());
        }
      }
      if (name === 'settings') { initSettingsPanel(S().selectedWebsiteId); }
    }, 180);
  }

  // ─── Vault helpers ─────────────────────────────────────────────────────────
  function persistFilters() { localStorage.setItem('dp-vault-filters', JSON.stringify([..._filters])); }
  function persistPins()    { localStorage.setItem('dp-vault-pins', JSON.stringify([..._pinnedIds])); }
  function persistView()    { localStorage.setItem('dp-vault-view', _viewMode); }

  function sparkSvg(data, stroke) {
    if (!data || !data.length || Math.max(...data) === 0) return '';
    const w = 100, h = 28, max = Math.max(...data, 1);
    const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - (v / max) * (h - 3) - 1.5}`).join(' ');
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="width:100%;height:100%;display:block;"><polygon points="${pts} ${w},${h} 0,${h}" fill="${stroke}" opacity=".12"/><polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function applyFilters(sites) {
    if (_filters.size === 0) return sites;
    return sites.filter(w => {
      for (const f of _filters) {
        if (f === 'live'    && !w.is_active)       return false;
        if (f === 'offline' && w.is_active)        return false;
        if (f === 'domain'  && !w.managed_domain)  return false;
        if (f === 'novps'   && w.vps_host)         return false;
        if (f === 'flagged' && !w.domain_flagged)  return false;
      }
      return true;
    });
  }

  function toggleFilter(key) {
    if (key === 'all') { _filters.clear(); }
    else { if (_filters.has(key)) _filters.delete(key); else _filters.add(key); }
    persistFilters();
    renderSiteCards();
  }

  function togglePin(siteId) {
    const id = String(siteId);
    if (_pinnedIds.has(id)) _pinnedIds.delete(id); else _pinnedIds.add(id);
    persistPins();
    renderSiteCards();
  }

  function teardownFlagged(websiteId, domainName) {
    window.showModal({
      title: 'Teardown Flagged Domain', type: 'danger', width: '460px',
      content: `<p style="font-size:14px;color:var(--text-secondary);margin:0 0 12px;">Remove <strong style="color:#f87171;">${esc(domainName)}</strong>?</p>
        <div style="background:rgba(239,68,68,.07);border:1px solid rgba(239,68,68,.15);border-radius:8px;padding:10px 12px;font-size:12px;color:#f87171;">
          This will remove the domain from the database, delete the nginx config, and remove the Cloudflare zone.
        </div>`,
      confirmText: 'Teardown',
      onConfirm: async () => {
        try {
          await window.ALPApi.removeFlaggedDomain(websiteId);
          window.showToast('Domain torn down', 'success');
          await loadWebsites();
        } catch (err) { window.showToast('Teardown failed: ' + err.message, 'error'); }
      }
    });
  }

  function gridCard(w, i) {
    const col = w.color || avatarColor(w.name || String(w.id));
    const [r, g, b] = hexRgb(col);
    const init = (w.name || '?')[0].toUpperCase();
    const validLogo = (w.logo_url && w.logo_url !== 'null' && w.logo_url !== 'undefined') ? w.logo_url.trim() : null;
    const logo = validLogo
      ? `<img src="${esc(validLogo)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.style.display='none'">`
      : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:800;color:#fff;background:${col};">${esc(init)}</div>`;
    const liveDom = w.managed_domain || null;
    const pageCount = (w.pages && w.pages.length) || 0;
    const isPinned = _pinnedIds.has(String(w.id));
    const isFlagged = w.domain_flagged && w.domain_flagged !== '0' && Number(w.domain_flagged) !== 0;
    return `
      <div class="dp-site-card ${w.is_active ? '' : 'dp-site-card--disabled'}" data-site-id="${w.id}" style="--sc-r:${r};--sc-g:${g};--sc-b:${b};animation-delay:${Math.min(i * .07, .42)}s;position:relative;">
        <div class="dp-site-card-glow"></div>
        <div class="dp-site-card-bar"></div>
        <div class="dp-site-card-nav">
          <span class="dp-site-dot ${w.is_active ? 'on' : 'off'}"></span>
          <span class="dp-nav-lbl ${w.is_active ? 'dp-nav-lbl--on' : 'dp-nav-lbl--off'}">${w.is_active ? 'Active' : 'Disabled'}</span>
          ${isFlagged ? `<div class="dp-flag-badge" data-teardown-id="${w.id}" data-domain="${esc(w.managed_domain || '')}" title="Domain flagged — click to teardown">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            FLAGGED
          </div>` : ''}
          <div style="flex:1;"></div>
          <button class="dp-pin-btn ${isPinned ? 'dp-pin-btn--pinned' : ''}" data-pin-id="${w.id}" title="${isPinned ? 'Unpin' : 'Pin to top'}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </button>
          <button class="dp-site-card-toggle ${w.is_active ? 'dp-site-card-toggle--on' : 'dp-site-card-toggle--off'}" data-site-id="${w.id}" title="${w.is_active ? 'Click to Disable website' : 'Click to Enable website'}">
            ${w.is_active ? 'Deactivate' : 'Activate'}
          </button>
        </div>
        <div class="dp-site-card-body">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:9px;flex-shrink:0;">
            <div style="width:38px;height:38px;border-radius:10px;overflow:hidden;flex-shrink:0;border:1px solid var(--border-subtle);box-shadow:0 3px 10px rgba(0,0,0,.22);">${logo}</div>
            <div style="flex:1;min-width:0;">
              <div style="font-size:13px;font-weight:800;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.02em;">${esc(w.name)}</div>
              ${w.demo_slug ? `<div style="font-size:9.5px;color:var(--accent-primary);font-family:var(--font-mono);margin-top:1px;">/demo/${esc(w.demo_slug)}/</div>` : `<div style="font-size:9.5px;color:var(--color-danger);margin-top:1px;">No slug</div>`}
            </div>
          </div>
          <div style="margin-bottom:7px;flex-shrink:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
              <span style="font-size:8px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:#94a3b8;">Pages</span>
              <span style="font-size:9.5px;font-weight:700;color:${pageCount > 0 ? '#818cf8' : '#475569'};">${pageCount}</span>
            </div>
            ${pageCount > 0 ? `
              <div class="dp-site-card-pages" style="display:flex;flex-wrap:wrap;gap:3px;max-height:40px;overflow-y:auto;">
                ${w.pages.map(p => {
                  const type = getTypeInfo(p.form_type);
                  return `<span class="dp-site-page-pill" data-page-id="${p.id}" data-site-id="${w.id}" title="${esc(p.name)} (${esc(p.url)})" style="--sc-r:${r};--sc-g:${g};--sc-b:${b};"><span class="dp-page-pill-dot" style="background:${type.color};"></span>${esc(p.name)}</span>`;
                }).join('')}
              </div>` : `<div style="font-size:9.5px;color:#475569;font-style:italic;">No registered pages</div>`}
          </div>
          ${w.vps_host ? `
          <div style="display:flex;align-items:center;gap:5px;padding:4px 8px;background:rgba(20,184,166,.08);border:1px solid rgba(20,184,166,.2);border-radius:6px;margin-bottom:5px;flex-shrink:0;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#14b8a6" stroke-width="2.5"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><circle cx="6" cy="6" r="1" fill="#14b8a6"/><circle cx="6" cy="18" r="1" fill="#14b8a6"/></svg>
            <span style="font-size:9px;font-weight:700;color:#5eead4;letter-spacing:.3px;">VPS</span>
            <span style="font-size:8.5px;color:#94a3b8;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(w.vps_host)}</span>
          </div>` : `
          <div style="display:flex;align-items:center;gap:5px;padding:4px 8px;background:rgba(100,116,139,.06);border:1px solid rgba(100,116,139,.12);border-radius:6px;margin-bottom:5px;flex-shrink:0;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><circle cx="6" cy="6" r="1"/><circle cx="6" cy="18" r="1"/></svg>
            <span style="font-size:9px;font-weight:600;color:#64748b;letter-spacing:.3px;">No VPS</span>
          </div>`}
          ${w.spark && Math.max(...(w.spark||[])) > 0 ? `<div class="dp-sparkline-wrap" title="24h sessions">${sparkSvg(w.spark, 'rgb('+r+','+g+','+b+')')}</div>` : ''}
          <div style="display:flex;gap:5px;margin-top:auto;padding-top:5px;flex-shrink:0;">
            <div class="dp-sc-stat dp-sc-stat--g"><span style="font-size:14px;font-weight:800;" data-live-for="${w.id}">${w.active_sessions || 0}</span><span style="font-size:7.5px;color:#6ee7b7;text-transform:uppercase;letter-spacing:.5px;margin-top:1px;">Live</span></div>
            <div class="dp-sc-stat"><span style="font-size:14px;font-weight:800;">${w.total_sessions || 0}</span><span style="font-size:7.5px;color:#94a3b8;text-transform:uppercase;letter-spacing:.5px;margin-top:1px;">Total</span></div>
            <div class="dp-sc-stat"><span style="font-size:14px;font-weight:800;">${w.page_views_today || 0}</span><span style="font-size:7.5px;color:#94a3b8;text-transform:uppercase;letter-spacing:.5px;margin-top:1px;">Today</span></div>
          </div>
        </div>
        <div class="dp-site-card-foot" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span class="dp-site-card-workspace-btn" style="display:flex;align-items:center;gap:5px;cursor:pointer;padding:2px 4px;border-radius:5px;transition:background .15s;" title="Open workspace" onmouseenter="this.style.background='rgba(255,255,255,.06)'" onmouseleave="this.style.background='transparent'">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
          </span>
          <div style="display:flex;align-items:center;gap:6px;">
            ${w.vps_host ? `
            <button class="dp-sync-btn" data-sync-id="${w.id}" title="Sync — redeploy to VPS${w.deployed_at ? ` · last synced ${new Date(w.deployed_at).toLocaleString()}` : ''}">
              <svg class="dp-sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="1 4 1 10 7 10"/><polyline points="23 20 23 14 17 14"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg>
              <span>Sync</span>
            </button>` : ''}
            ${liveDom ? `
            <button class="dp-open-domain-btn" data-domain="${esc(liveDom)}" title="Open ${esc(liveDom)}" style="display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;border:1px solid rgba(16,185,129,.2);background:rgba(16,185,129,.08);color:#34d399;font-size:10px;font-weight:600;cursor:pointer;transition:all .15s;white-space:nowrap;" onmouseenter="this.style.background='rgba(16,185,129,.18)'" onmouseleave="this.style.background='rgba(16,185,129,.08)'">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
              ${esc(liveDom.length > 22 ? liveDom.slice(0, 20) + '..' : liveDom)}
            </button>` : ''}
          </div>
        </div>
      </div>`;
  }

  function listRow(w) {
    const col = w.color || avatarColor(w.name || String(w.id));
    const [r, g, b] = hexRgb(col);
    const init = (w.name || '?')[0].toUpperCase();
    const validLogo = (w.logo_url && w.logo_url !== 'null' && w.logo_url !== 'undefined') ? w.logo_url.trim() : null;
    const logo = validLogo
      ? `<img src="${esc(validLogo)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.style.display='none'">`
      : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;color:#fff;background:${col};border-radius:8px;">${esc(init)}</div>`;
    const isFlagged = w.domain_flagged && w.domain_flagged !== '0' && Number(w.domain_flagged) !== 0;
    const isPinned = _pinnedIds.has(String(w.id));
    return `<div class="dp-list-row ${isFlagged ? 'dp-list-row--flagged' : ''} ${!w.is_active ? 'dp-list-row--disabled' : ''}" data-site-id="${w.id}">
      <div class="dp-list-dot ${w.is_active ? 'dp-list-dot--on' : 'dp-list-dot--off'}"></div>
      <div class="dp-list-logo">${logo}</div>
      <div class="dp-list-name">${esc(w.name)}</div>
      ${w.managed_domain ? `<div class="dp-list-domain">${esc(w.managed_domain)}</div>` : '<div class="dp-list-domain" style="color:var(--text-placeholder);">—</div>'}
      <div class="dp-list-stat dp-list-stat--live" data-label="Live" data-live-for="${w.id}">${w.active_sessions || 0}</div>
      <div class="dp-list-stat dp-list-stat--total" data-label="Total">${w.total_sessions || 0}</div>
      <div class="dp-list-stat dp-list-stat--views" data-label="Today">${w.page_views_today || 0}</div>
      <div class="dp-list-spark">${sparkSvg(w.spark, 'rgb('+r+','+g+','+b+')')}</div>
      ${isFlagged ? `<div class="dp-flag-badge" style="position:static;animation:none;padding:2px 6px;" data-teardown-id="${w.id}" data-domain="${esc(w.managed_domain || '')}" title="Flagged"><svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg></div>` : ''}
      ${isPinned ? `<svg width="10" height="10" viewBox="0 0 24 24" fill="#D4AF37" stroke="#D4AF37" stroke-width="2" style="flex-shrink:0;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>` : ''}
    </div>`;
  }

  function wireCardListeners(c) {
    c.querySelectorAll('.dp-site-card-toggle').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      toggleWebsiteActive(btn.dataset.siteId);
    }));
    c.querySelectorAll('.dp-open-domain-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      let domain = btn.dataset.domain || '';
      if (domain && !domain.startsWith('http')) domain = 'https://' + domain;
      if (domain) window.open(domain, '_blank', 'noopener');
    }));
    c.querySelectorAll('.dp-site-card-workspace-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const card = btn.closest('.dp-site-card');
      if (card && card.dataset.siteId) selectSite(card.dataset.siteId);
    }));
    c.querySelectorAll('.dp-sync-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const w = S().websites.find(x => String(x.id) === String(btn.dataset.syncId));
      if (!w) return;
      if (!(window.WebsiteDeployWizard && typeof window.WebsiteDeployWizard.quickDeploy === 'function')) {
        window.showToast?.('Deploy tool not loaded — try from Settings → Websites', 'error');
        return;
      }
      window.showModal({
        title: '🔄 Redeploy Site',
        content: `
          <div style="display:flex;flex-direction:column;gap:12px;">
            <p style="margin:0;font-size:13.5px;color:var(--text-secondary);line-height:1.6;">
              Re-sync <strong style="color:var(--text-primary);">${esc(w.name)}</strong>'s files to the VPS, refresh antibot, and reload nginx.
            </p>
            <div style="background:rgba(99,102,241,.07);border:1px solid rgba(99,102,241,.2);border-radius:10px;padding:10px 12px;font-size:11.5px;color:var(--text-secondary);line-height:1.5;">
              Only changed files upload${w.vps_host ? ` · ${esc(w.vps_host)}` : ''}.
            </div>
          </div>`,
        confirmText: '🔄 Sync now',
        onConfirm: () => {
          btn.classList.add('syncing');
          window.WebsiteDeployWizard.quickDeploy(w, (evt) => {
            btn.classList.remove('syncing');
            const ok = !evt || (evt.ok !== false && evt.success !== false);
            window.showToast?.(ok ? `${w.name} synced` : `${w.name} sync failed`, ok ? 'success' : 'error');
            loadWebsites();
          });
        },
      });
    }));
    c.querySelectorAll('.dp-site-page-pill').forEach(el => el.addEventListener('click', e => {
      e.stopPropagation();
      selectSite(el.dataset.siteId);
      switchTab('registry', true);
      setTimeout(() => {
        const card = document.querySelector(`.dp-card[data-id="${el.dataset.pageId}"]`);
        if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); card.classList.add('dp-card--highlight'); setTimeout(() => card.classList.remove('dp-card--highlight'), 2000); }
      }, 300);
    }));
    c.querySelectorAll('.dp-pin-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      togglePin(btn.dataset.pinId);
    }));
    c.querySelectorAll('.dp-flag-badge[data-teardown-id]').forEach(el => el.addEventListener('click', e => {
      e.stopPropagation();
      teardownFlagged(el.dataset.teardownId, el.dataset.domain);
    }));
    c.querySelectorAll('.dp-list-row[data-site-id]').forEach(row => row.addEventListener('click', () => {
      selectSite(row.dataset.siteId);
    }));
  }

  // Navbar-style Sync button styling for the Vault cards (accent outline + spin).
  function _injectSyncCss() {
    if (document.getElementById('dp-sync-css')) return;
    const st = document.createElement('style');
    st.id = 'dp-sync-css';
    st.textContent = `
      .dp-sync-btn{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;font-size:10px;font-weight:700;letter-spacing:.3px;color:var(--accent-primary);background:transparent;border:1px solid color-mix(in srgb,var(--accent-primary) 30%,transparent);border-radius:7px;cursor:pointer;transition:all .15s;white-space:nowrap;line-height:1;}
      .dp-sync-btn:hover{background:color-mix(in srgb,var(--accent-primary) 12%,transparent);border-color:color-mix(in srgb,var(--accent-primary) 55%,transparent);}
      .dp-sync-btn.syncing{opacity:.7;pointer-events:none;}
      .dp-sync-btn.syncing .dp-sync-icon{animation:dp-sync-spin .9s linear infinite;}
      @keyframes dp-sync-spin{to{transform:rotate(360deg);}}
    `;
    document.head.appendChild(st);
  }

  // ─── Site card grid ────────────────────────────────────────────────────────
  function renderSiteCards() {
    _injectSyncCss();
    const c = document.getElementById('dp-site-cards'); if (!c) return;

    const searchEl = document.getElementById('dp-site-search');
    const searchQ = (searchEl ? searchEl.value : '').toLowerCase().trim();
    const clearBtn = document.getElementById('dp-site-search-clear');
    const countEl = document.getElementById('dp-search-count');
    const sortFn = (arr) => arr.slice().sort((a, b) => {
      const aa = a.is_active ? 1 : 0, bb = b.is_active ? 1 : 0;
      if (aa !== bb) return bb - aa;
      const aDom = a.managed_domain ? 1 : 0, bDom = b.managed_domain ? 1 : 0;
      return bDom - aDom;
    });
    let pool = searchQ
      ? S().websites.filter(w => (w.name||'').toLowerCase().includes(searchQ) || (w.demo_slug||'').toLowerCase().includes(searchQ))
      : S().websites;
    pool = applyFilters(pool);
    const sorted = sortFn(pool);
    const _pinned = sorted.filter(w => _pinnedIds.has(String(w.id)));
    const _unpinned = sorted.filter(w => !_pinnedIds.has(String(w.id)));
    const sites = [..._pinned, ..._unpinned];
    if (clearBtn) clearBtn.style.display = searchQ ? 'flex' : 'none';
    if (countEl) { countEl.style.display = (searchQ || _filters.size) ? 'inline' : 'none'; countEl.textContent = `${sites.length} of ${S().websites.length}`; }

    // Live counts in the gold-rush hero header.
    const totalEl = document.getElementById('dp-hero-count');
    const liveEl  = document.getElementById('dp-hero-live-count');
    const offEl   = document.getElementById('dp-hero-off-count');
    if (totalEl || liveEl || offEl) {
      const total = S().websites.length;
      const live  = S().websites.filter(w => w.is_active).length;
      const off   = total - live;
      if (totalEl) totalEl.textContent = total;
      if (liveEl)  liveEl.textContent  = live;
      if (offEl)   offEl.textContent   = off;
    }

    // Filter chips
    const chipWrap = document.getElementById('dp-filter-chips');
    if (chipWrap) {
      const defs = [{key:'live',label:'Live'},{key:'offline',label:'Offline'},{key:'domain',label:'Has Domain'},{key:'novps',label:'No VPS'},{key:'flagged',label:'Flagged'}];
      const none = _filters.size === 0;
      chipWrap.innerHTML = `<span class="dp-chip ${none?'dp-chip--on':''}" data-filter="all">All</span>` +
        defs.map(d => `<span class="dp-chip ${_filters.has(d.key)?(d.key==='flagged'?'dp-chip--flag':'dp-chip--on'):''}" data-filter="${d.key}">${d.label}</span>`).join('');
    }
    document.querySelectorAll('.dp-view-toggle-btn').forEach(b => b.classList.toggle('dp-view-toggle-btn--on', b.dataset.view === _viewMode));

    if (!S().websites.length) {
      c.innerHTML=`<div class="dp-sites-empty"><svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="rgba(99,102,241,.28)" stroke-width="1"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg><p style="font-size:15px;font-weight:700;color:var(--text-primary);margin:0;">No Scam Pages yet</p><p style="font-size:12px;color:var(--text-secondary);margin:0;">Click <strong style="color:#a5b4fc;">+ Add Scam Page</strong> to get started</p></div>`;
      return;
    }
    if (sites.length === 0 && (searchQ || _filters.size)) {
      c.innerHTML=`<div class="dp-sites-empty"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="rgba(99,102,241,.28)" stroke-width="1.5"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg><p style="font-size:14px;font-weight:700;color:var(--text-primary);margin:0;">${searchQ ? 'No results for "'+esc(searchQ)+'"' : 'No sites match filters'}</p><p style="font-size:12px;color:var(--text-secondary);margin:0;">${searchQ ? 'Try a different search term.' : 'Adjust or clear filters above.'}</p></div>`;
      return;
    }

    if (_viewMode === 'list') {
      let html = '<div class="dp-list-view">';
      html += `<div class="dp-list-row dp-list-row--header">
        <div class="dp-list-dot" style="visibility:hidden;"></div>
        <div class="dp-list-logo" style="visibility:hidden;"></div>
        <div class="dp-list-name" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);">Site</div>
        <div class="dp-list-domain" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);">Domain</div>
        <div class="dp-list-stat" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);">Live</div>
        <div class="dp-list-stat" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);">Total</div>
        <div class="dp-list-stat" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);">Today</div>
        <div class="dp-list-spark" style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted);text-align:center;">24h</div>
      </div>`;
      if (_pinned.length) {
        html += _pinned.map(w => listRow(w)).join('');
        if (_unpinned.length) html += `<div class="dp-pin-divider"><div class="dp-pin-divider-line"></div><div class="dp-pin-divider-label">Pinned</div><div class="dp-pin-divider-line"></div></div>`;
      }
      html += _unpinned.map(w => listRow(w)).join('');
      html += '</div>';
      c.innerHTML = html;
    } else {
      let html = '<div class="dp-sites-grid">';
      if (_pinned.length) {
        html += _pinned.map((w, i) => gridCard(w, i)).join('');
        if (_unpinned.length) html += `<div class="dp-pin-divider"><div class="dp-pin-divider-line"></div><div class="dp-pin-divider-label">Pinned</div><div class="dp-pin-divider-line"></div></div>`;
      }
      html += _unpinned.map((w, i) => gridCard(w, i + _pinned.length)).join('');
      html += '</div>';
      c.innerHTML = html;
    }
    wireCardListeners(c);
  }

  // ─── Select site ───────────────────────────────────────────────────────────
  function selectSite(id) {
    S().selectedWebsiteId = id;
    _siteFiles = [];
    _currentTab = 'upload';
    const site = S().websites.find(w=>String(w.id)===String(id));
    const col = (site && site.color) || avatarColor((site&&site.name)||id);
    const [r,g,b] = hexRgb(col);
    const init = (site&&site.name||'?')[0].toUpperCase();

    // Breadcrumb
    const bc=document.getElementById('dp-ws-bc-name'); if(bc) bc.textContent=site?site.name:'';

    // Hero
    const bg=document.getElementById('dp-ws-hero-bg');
    if(bg) bg.style.background=`linear-gradient(135deg,rgba(${r},${g},${b},.18) 0%,rgba(${r},${g},${b},.04) 55%,transparent 100%)`;

    const logoEl=document.getElementById('dp-ws-logo');
    if(logoEl){
      const validHeroLogo = (site && site.logo_url && site.logo_url !== 'null' && site.logo_url !== 'undefined') ? site.logo_url.trim() : null;
      logoEl.style.background = validHeroLogo ? 'transparent' : col;
      logoEl.innerHTML = validHeroLogo
        ? `<img src="${esc(validHeroLogo)}" style="width:100%;height:100%;object-fit:contain;border-radius:14px;" onerror="this.parentElement.style.background='${col}';this.remove()">`
        : `<span style="font-size:24px;font-weight:800;color:#fff;">${esc(init)}</span>`;
    }

    const nameEl=document.getElementById('dp-ws-name'); if(nameEl) nameEl.textContent=site?site.name:'';
    const statusEl=document.getElementById('dp-ws-status');
    if(statusEl) {
      const isActive = site && site.is_active;
      statusEl.innerHTML = isActive
        ? `<button id="dp-toggle-active-btn" class="dp-hero-badge dp-hero-badge--g dp-hero-badge--btn" title="Click to deactivate">● Active</button>`
        : `<button id="dp-toggle-active-btn" class="dp-hero-badge dp-hero-badge--btn dp-hero-badge--off" title="Click to activate">● Inactive</button>`;
      const toggleBtn = document.getElementById('dp-toggle-active-btn');
      if (toggleBtn) toggleBtn.addEventListener('click', () => toggleWebsiteActive(id));
    }

    const metaEl=document.getElementById('dp-ws-meta');
    if(metaEl) metaEl.innerHTML=
      site&&site.demo_slug?`<code class="dp-hero-code">/demo/${esc(site.demo_slug)}/</code>`:`<span style="color:#ef4444;font-size:11px;">⚠ No slug</span>`;

    const statsEl=document.getElementById('dp-ws-stats');
    if(statsEl) statsEl.innerHTML=`
      <div class="dp-hero-stat dp-hero-stat--g"><div style="font-size:22px;font-weight:800;color:#10b981;">${site?site.active_sessions||0:0}</div><div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;">Live</div></div>
      <div class="dp-hero-stat"><div style="font-size:22px;font-weight:800;color:var(--text-secondary);">${site?site.total_sessions||0:0}</div><div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;">Sessions</div></div>
      <div class="dp-hero-stat"><div style="font-size:22px;font-weight:800;color:#818cf8;">${site?site.page_views_today||0:0}</div><div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;">Today</div></div>
      <div class="dp-hero-stat"><div style="font-size:22px;font-weight:800;color:#f59e0b;">${site?(site.pages||[]).length:0}</div><div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;">Pages</div></div>`;

    const pathEl=document.getElementById('dp-upload-path');
    if(pathEl) pathEl.textContent=site&&site.demo_slug?`/demo/${site.demo_slug}/`:'(no slug)';

    // Reset tabs to Upload
    document.querySelectorAll('.dp-tab').forEach(b=>b.classList.toggle('dp-tab--active',b.dataset.tab==='upload'));
    document.querySelectorAll('.dp-panel').forEach(p=>p.classList.toggle('dp-panel--active',p.id==='dp-panel-upload'));

    showView('workspace');
    initUpload(id, site?site.demo_slug:null);
    loadPages();
    updateMicrosoftTabs();
  }

  // ─── Upload zone ───────────────────────────────────────────────────────────
  function initUpload(siteId, slug) {
    let pending = [];
    const preview    = document.getElementById('dp-folder-preview');
    const dropArea   = document.getElementById('dp-drop-area');
    const $pick      = $('dp-folder-pick-btn');
    const $filesPick = $('dp-files-pick-btn');
    const $up        = $('dp-folder-upload-btn');
    const $in        = $('dp-folder-input');
    const $filesIn   = $('dp-files-input');
    if ($up && $up._dpWired) return;
    if ($up) $up._dpWired = true;
    function setReady(ok){if(!$up)return;$up.disabled=!ok;$up.classList.toggle('dp-upload-btn--on',ok);}
    function showPreview(all){
      pending=all;
      if(!all.length){if(preview){preview.style.display='none';preview.innerHTML='';}setReady(false);return;}
      const htmlFiles=all.filter(f=>f.name.toLowerCase().endsWith('.html'));
      const totalSize=all.reduce((s,f)=>s+f.size,0);
      const sizeMB=(totalSize/1024/1024).toFixed(2);
      setReady(true);
      if(preview){
        preview.style.display='block';
        const label=htmlFiles.length
          ?`<span class="dp-fp-count">\u2713 ${htmlFiles.length} HTML + ${all.length-htmlFiles.length} asset${(all.length-htmlFiles.length)!==1?'s':''} ready</span>`
          :`<span class="dp-fp-count" style="background:rgba(245,158,11,.1);border-color:rgba(245,158,11,.2);color:#fbbf24;">\u2713 ${all.length} asset file${all.length!==1?'s':''} (no HTML) ready</span>`;
        const chips=all.slice(0,12).map(f=>`<span class="dp-fp-chip">${esc(f.name)}</span>`).join('');
        const more=all.length>12?`<span class="dp-fp-chip dp-fp-chip--more">+${all.length-12} more</span>`:'';
        preview.innerHTML=`<div class="dp-fp-header">${label}<span class="dp-fp-skip">${all.length} file${all.length!==1?'s':''} \u2022 ${sizeMB} MB</span></div><div class="dp-fp-chips">${chips}${more}</div>`;
      }
    }
    $pick?.addEventListener('click',()=>$in?.click());
    $filesPick?.addEventListener('click',()=>$filesIn?.click());
    $in?.addEventListener('change',()=>showPreview(Array.from($in.files)));
    $filesIn?.addEventListener('change',()=>showPreview(Array.from($filesIn.files)));
    $up?.addEventListener('click',async()=>{
      if(!pending.length)return;
      if(!slug){window.showToast('Set a slug in Settings first.','warning');return;}
      $up.innerHTML='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation:dpSpin 1s linear infinite;"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Uploading...';
      setReady(false);
      try{
        window.showToast(`Uploading ${pending.length} file(s)...`,'info');
        const result=await window.ALPApi.uploadDemoFiles(siteId,pending);
        const stats=result.stats;
        if(stats){
          const sizeMB=(stats.totalSize/1024/1024).toFixed(2);
          window.showToast(`Uploaded ${stats.total} file(s) (${stats.htmlFiles} HTML, ${stats.assets} assets) \u2022 ${sizeMB} MB`,'success');
          if (stats.autoRegistered) {
            const list = (result.autoRegistered || []).map(a => `${a.name}${a.fields ? ` (${a.fields} field${a.fields !== 1 ? 's' : ''})` : ''}`).join(', ');
            window.showToast(`Auto-registered ${stats.autoRegistered} page${stats.autoRegistered !== 1 ? 's' : ''}: ${list}`, 'info');
          }
          // Surface the skipped list (shell scripts, oversized files, etc.) so
          // the user knows WHICH files weren't uploaded — no silent omissions.
          const skippedList = Array.isArray(result.skipped) ? result.skipped : [];
          if (skippedList.length > 0) {
            const preview = skippedList.slice(0, 3).join('; ') + (skippedList.length > 3 ? `; +${skippedList.length - 3} more` : '');
            window.showToast(`${skippedList.length} file(s) skipped: ${preview}`, 'warning', 7000);
          }
        }else{window.showToast(`${pending.length} file(s) uploaded!`,'success');}
        pending=[];
        if($in)$in.value='';if($filesIn)$filesIn.value='';
        await window.DemoPagesFiles.loadFiles(siteId);
        await window.DemoPagesPage.loadPages();
        switchTab('files', true);
        window.DemoPagesFiles.renderFilesList();
      }catch(err){
        const errMsg=err.data?.errors?err.data.errors.join(', '):err.message;
        window.showToast('Upload failed: '+errMsg,'error');setReady(true);
      }finally{
        $up.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg> Upload to Server';
      }
    });
    if(dropArea){
      dropArea.addEventListener('dragover',e=>{e.preventDefault();dropArea.classList.add('dp-drop-zone--over');});
      dropArea.addEventListener('dragleave',()=>dropArea.classList.remove('dp-drop-zone--over'));
      dropArea.addEventListener('drop',e=>{
        e.preventDefault();dropArea.classList.remove('dp-drop-zone--over');
        const dropped=[];
        if(e.dataTransfer?.items){for(const item of e.dataTransfer.items){const f=item.getAsFile();if(f)dropped.push(f);}}
        else if(e.dataTransfer?.files){dropped.push(...Array.from(e.dataTransfer.files));}
        if(dropped.length){showPreview(dropped);}
        else{window.showToast('No files detected. Use "Choose Folder" or "Choose Files".','info');}
      });
    }
  }

  function $(id){return document.getElementById(id);}

  // ─── Bridge Delegates ──────────────────────────────────────────────────────
  async function loadFiles(siteId) {
    return window.DemoPagesFiles.loadFiles(siteId);
  }

  function renderFilesList() {
    return window.DemoPagesFiles.renderFilesList();
  }

  function repaintGrid() {
    return window.DemoPagesRegistry.repaintGrid();
  }

  function checkOrphanedPages() {
    return window.DemoPagesRegistry.checkOrphanedPages();
  }

  function showOrphanedModal(orphaned) {
    return window.DemoPagesRegistry.showOrphanedModal(orphaned);
  }

  function clearBulkSelection() {
    return window.DemoPagesRegistry.clearBulkSelection();
  }


  // ─── Settings Panel ────────────────────────────────────────────────────────
  function initSettingsPanel(siteId) {
    const container = document.getElementById('dp-settings-inner');
    if (!container) return;
    const site = S().websites.find(w => String(w.id) === String(siteId));
    if (!site) { container.innerHTML = '<div style="padding:24px;color:var(--text-muted);">No site selected.</div>'; return; }

    const col = site.color || '#6366f1';
    const validLogo = (site.logo_url && site.logo_url !== 'null' && site.logo_url !== 'undefined') ? site.logo_url.trim() : '';
    const tgUsers = (() => { try { const a = JSON.parse(site.tg_allowed_users || '[]'); return Array.isArray(a) ? a.join(', ') : ''; } catch { return ''; } })();
    const apiKey = site.api_key || '';
    const isGod = window.ALPAuth && window.ALPAuth.isGod ? window.ALPAuth.isGod() : false;

    container.innerHTML = `
      <style>
        .dp-st-card{background:var(--bg-secondary);border:1px solid var(--border-primary);border-radius:14px;padding:20px 22px;margin-bottom:18px;}
        .dp-st-card-hd{display:flex;align-items:center;gap:12px;margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--border-subtle);flex-wrap:wrap;}
        .dp-st-card-icon{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
        .dp-st-card-title{font-size:14px;font-weight:700;color:var(--text-primary);}
        .dp-st-card-desc{font-size:11px;color:var(--text-muted);margin-top:2px;}
        .dp-st-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;}
        .dp-st-field{display:flex;flex-direction:column;gap:5px;min-width:0;}
        .dp-st-field label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--text-secondary);}
        .dp-st-input{background:var(--bg-input);border:1px solid var(--border-primary);border-radius:8px;padding:9px 12px;color:var(--text-primary);font-size:13px;font-family:var(--font-sans);width:100%;box-sizing:border-box;transition:border-color .15s;}
        .dp-st-input:focus{outline:none;border-color:var(--accent-primary);box-shadow:0 0 0 3px color-mix(in srgb, var(--accent-primary) 16%, transparent);}
        .dp-st-input::placeholder{color:var(--text-placeholder);}
        .dp-st-footer{display:flex;align-items:center;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border-subtle);flex-wrap:wrap;}
        .dp-st-btn{padding:9px 18px;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer;font-family:var(--font-sans);display:inline-flex;align-items:center;gap:6px;transition:all .15s;border:none;white-space:nowrap;}
        .dp-st-btn-primary{background:var(--accent-primary);color:var(--text-inverse);box-shadow:0 2px 10px color-mix(in srgb, var(--accent-primary) 26%, transparent);}
        .dp-st-btn-primary:hover{transform:translateY(-1px);filter:brightness(1.06);}
        .dp-st-btn-ghost{background:var(--bg-tertiary);color:var(--text-secondary);border:1px solid var(--border-primary)!important;}
        .dp-st-btn-ghost:hover{background:var(--bg-hover);color:var(--text-primary);}
        .dp-st-btn-danger{background:rgba(239,68,68,.12);color:var(--color-danger);border:1px solid rgba(239,68,68,.26)!important;}
        .dp-st-btn-danger:hover{background:rgba(239,68,68,.2);border-color:rgba(239,68,68,.4)!important;}
        .dp-st-key-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--bg-tertiary);border:1px solid var(--border-primary);border-radius:8px;padding:10px 14px;}
        .dp-st-key-val{flex:1 1 180px;min-width:0;font-family:var(--font-mono);font-size:12px;color:var(--accent-primary);word-break:break-all;}
        .dp-st-key-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;}
        .dp-st-tog{position:relative;display:inline-flex;align-items:center;cursor:pointer;flex-shrink:0;}
        .dp-st-tog input{position:absolute;opacity:0;width:0;height:0;}
        .dp-st-tog-track{width:36px;height:20px;background:var(--bg-tertiary);border-radius:20px;border:1px solid var(--border-primary);transition:all .2s;position:relative;}
        .dp-st-tog-track::after{content:'';position:absolute;left:3px;top:3px;width:12px;height:12px;border-radius:50%;background:var(--text-muted);transition:all .2s;}
        .dp-st-tog input:checked~.dp-st-tog-track{background:rgba(16,185,129,.25);border-color:rgba(16,185,129,.5);}
        .dp-st-tog input:checked~.dp-st-tog-track::after{background:#10b981;transform:translateX(16px);}
        .dp-st-danger-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;border-bottom:1px solid var(--border-subtle);}
        .dp-st-danger-row:last-child{border-bottom:none;padding-bottom:0;}
        @media (max-width:640px){.dp-st-grid{grid-template-columns:1fr;}.dp-st-card{padding:14px;}.dp-st-danger-row{flex-direction:column;align-items:flex-start;}.dp-st-footer{flex-wrap:wrap;}.dp-st-key-actions{width:100%;justify-content:flex-end;}}
        .dp-st-danger-label{font-size:13px;font-weight:600;color:var(--text-primary);}
        .dp-st-danger-hint{font-size:11px;color:var(--text-muted);margin-top:2px;}
        .dp-st-card--danger{border-color:rgba(239,68,68,.24);background:rgba(239,68,68,.04);}
        .dp-st-tg-status{display:flex;align-items:center;gap:6px;font-size:11px;margin-left:auto;}
      </style>

      <!-- Site Info -->
      <div class="dp-st-card">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(99,102,241,.15);color:#818cf8;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>
          </div>
          <div>
            <div class="dp-st-card-title">Site Info</div>
            <div class="dp-st-card-desc">Basic configuration — name, slug, color, logo</div>
          </div>
        </div>
        <div class="dp-st-grid">
          <div class="dp-st-field">
            <label>Site Name</label>
            <input type="text" id="dp-st-name" class="dp-st-input" value="${esc(site.name||'')}" placeholder="e.g. Chase Bank" ${isGod ? '' : 'readonly style="opacity:.6;cursor:not-allowed;"'} />
          </div>
          <div class="dp-st-field">
            <label>Slug <span style="color:var(--text-placeholder);font-weight:400;">/demo/…/</span></label>
            <input type="text" id="dp-st-slug" class="dp-st-input" value="${esc(site.demo_slug||'')}" placeholder="chase" ${isGod ? '' : 'readonly style="opacity:.6;cursor:not-allowed;"'} />
          </div>
          <div class="dp-st-field">
            <label>Glow Color</label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="color" id="dp-st-color" value="${esc(col)}" style="width:38px;height:38px;padding:2px;background:none;border:1px solid rgba(255,255,255,.12);border-radius:8px;cursor:pointer;flex-shrink:0;" />
              <input type="text" id="dp-st-color-hex" class="dp-st-input" value="${esc(col)}" placeholder="#6366f1" />
            </div>
          </div>
          <div class="dp-st-field">
            <label>Logo URL</label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="url" id="dp-st-logo" class="dp-st-input" value="${esc(validLogo)}" placeholder="https://…" style="flex:1;" />
              <div id="dp-st-logo-preview" style="width:36px;height:36px;border-radius:8px;border:1px solid rgba(255,255,255,.1);overflow:hidden;flex-shrink:0;display:flex;align-items:center;justify-content:center;">
                ${validLogo ? `<img src="${esc(validLogo)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='?'">` : `<span style="font-size:10px;color:var(--text-placeholder);">?</span>`}
              </div>
            </div>
          </div>
        </div>
        ${isGod ? `<div class="dp-st-footer">
          <button id="dp-st-save-btn" class="dp-st-btn dp-st-btn-primary">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
            Save Changes
          </button>
        </div>` : `<div style="font-size:11px;color:var(--text-muted);margin-top:8px;padding-top:12px;border-top:1px solid var(--border-subtle);">🔒 Only god-admin can edit site info</div>`}
      </div>

      <!-- Status & Activity -->
      <div class="dp-st-card">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(16,185,129,.12);color:#34d399;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          </div>
          <div style="flex:1;">
            <div class="dp-st-card-title">Status &amp; Activity</div>
            <div class="dp-st-card-desc">Live tracking toggle and session counters</div>
          </div>
          <div class="dp-st-tg-status">
            <span style="font-size:11px;color:var(--text-secondary);">${site.is_active ? 'Active' : 'Inactive'}</span>
            <label class="dp-st-tog">
              <input type="checkbox" id="dp-st-active" ${site.is_active ? 'checked' : ''}>
              <span class="dp-st-tog-track"></span>
            </label>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;">
          ${[
            ['🟢', 'Live',    site.active_sessions  || 0, '#34d399'],
            ['📊', 'Sessions', site.total_sessions   || 0, 'var(--accent-primary)'],
            ['👁',  'Today',  site.page_views_today  || 0, '#f59e0b'],
          ].map(([ico, label, val, color]) => `
            <div style="background:var(--bg-tertiary);border:1px solid var(--border-subtle);border-radius:10px;padding:12px;text-align:center;">
              <div style="font-size:20px;font-weight:800;color:${color};">${val}</div>
              <div style="font-size:10px;font-weight:600;color:var(--text-muted);margin-top:3px;text-transform:uppercase;letter-spacing:.5px;">${ico} ${label}</div>
            </div>`).join('')}
        </div>
      </div>

      <!-- Deployment -->
      <div class="dp-st-card">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(20,184,166,.12);color:#2dd4bf;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><circle cx="6" cy="6" r="1" fill="#2dd4bf"/><circle cx="6" cy="18" r="1" fill="#2dd4bf"/></svg>
          </div>
          <div>
            <div class="dp-st-card-title">Deployment</div>
            <div class="dp-st-card-desc">${site.vps_host ? `Hosted on <code style="font-size:11px;color:#2dd4bf;">${esc(site.vps_host)}</code>` : 'No VPS configured — click Host to set up'}</div>
          </div>
        </div>
        <div class="dp-st-footer" style="margin-top:0;padding-top:0;border-top:none;flex-wrap:wrap;gap:8px;">
          <button id="dp-st-code-btn" class="dp-st-btn dp-st-btn-ghost">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
            Tracking Code
          </button>
          <button id="dp-st-host-btn" class="dp-st-btn dp-st-btn-ghost" style="border-color:rgba(45,212,191,.25);color:#2dd4bf;background:rgba(45,212,191,.07);">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s5-6 10-6 10 6 10 6-5 6-10 6-10-6-10-6z"/></svg>
            Host on VPS
          </button>
          ${site.vps_host ? `<button id="dp-st-redeploy-btn" class="dp-st-btn dp-st-btn-ghost" style="border-color:rgba(99,102,241,.25);color:var(--accent-primary);background:rgba(99,102,241,.07);">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"/></svg>
            Redeploy
          </button>` : ''}
        </div>
      </div>

      <!-- Telegram Bot -->
      <div class="dp-st-card">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(56,189,248,.12);color:#38bdf8;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </div>
          <div>
            <div class="dp-st-card-title">Telegram Bot</div>
            <div class="dp-st-card-desc">Per-site bot for data delivery notifications</div>
          </div>
          <div class="dp-st-tg-status">
            <span style="font-size:11px;color:var(--text-secondary);">Active</span>
            <label class="dp-st-tog">
              <input type="checkbox" id="dp-st-tg-active" ${site.tg_bot_active ? 'checked' : ''}>
              <span class="dp-st-tog-track"></span>
            </label>
          </div>
        </div>
        <div class="dp-st-grid">
          <div class="dp-st-field" style="grid-column:1/-1;">
            <label>Bot Token</label>
            <input type="password" id="dp-st-tg-token" class="dp-st-input" value="${esc(site.tg_bot_token||'')}" placeholder="123456789:AAAA…" autocomplete="new-password" />
          </div>
          <div class="dp-st-field">
            <label>Chat ID</label>
            <input type="text" id="dp-st-tg-chatid" class="dp-st-input" value="${esc(site.tg_chat_id||'')}" placeholder="-1001234567890" />
          </div>
          <div class="dp-st-field">
            <label>Allowed Users <span style="color:var(--text-placeholder);font-weight:400;">(comma-sep @names)</span></label>
            <input type="text" id="dp-st-tg-users" class="dp-st-input" value="${esc(tgUsers)}" placeholder="@admin1, @admin2" />
          </div>
        </div>
        <div class="dp-st-footer">
          <button id="dp-st-tg-save-btn" class="dp-st-btn dp-st-btn-primary">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
            Save Bot Config
          </button>
          <button id="dp-st-tg-test-btn" class="dp-st-btn dp-st-btn-ghost" style="border:1px solid rgba(56,189,248,.25);color:#38bdf8;background:rgba(56,189,248,.08);">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
            Send Test
          </button>
        </div>
      </div>

      <!-- API Key -->
      <div class="dp-st-card">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(245,158,11,.12);color:#f59e0b;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>
          </div>
          <div>
            <div class="dp-st-card-title">API Key</div>
            <div class="dp-st-card-desc">Used by the tracker script embedded into your pages</div>
          </div>
        </div>
        <div class="dp-st-key-row">
          <span class="dp-st-key-val" id="dp-st-key-display" title="${esc(apiKey)}">${apiKey ? apiKey.slice(0,8) + '••••••••••••••••••••' + apiKey.slice(-4) : '—'}</span>
          <div class="dp-st-key-actions">
            <button id="dp-st-key-toggle" class="dp-st-btn dp-st-btn-ghost" style="padding:6px 10px;font-size:11px;">Show</button>
            <button id="dp-st-key-copy" class="dp-st-btn dp-st-btn-ghost" style="border-color:rgba(245,158,11,.28)!important;color:#d97706;background:rgba(245,158,11,.08);padding:6px 10px;font-size:11px;">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
              Copy
            </button>
            <button id="dp-st-key-regen" class="dp-st-btn dp-st-btn-ghost" style="border-color:rgba(239,68,68,.26)!important;color:var(--color-danger);background:rgba(239,68,68,.08);padding:6px 10px;font-size:11px;">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"/></svg>
              Regen
            </button>
          </div>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:10px;">⚠️ Regenerating replaces the key — existing tracker scripts will stop working until updated.</div>
      </div>

      <!-- Danger Zone -->
      <div class="dp-st-card dp-st-card--danger">
        <div class="dp-st-card-hd">
          <div class="dp-st-card-icon" style="background:rgba(239,68,68,.12);color:#f87171;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          </div>
          <div>
            <div class="dp-st-card-title" style="color:#f87171;">Danger Zone</div>
            <div class="dp-st-card-desc">Irreversible destructive actions</div>
          </div>
        </div>
        <div class="dp-st-danger-row">
          <div>
            <div class="dp-st-danger-label">Delete All Deployed Files</div>
            <div class="dp-st-danger-hint">Removes every file from <code>/demo/${esc(site.demo_slug||'')}/</code> on the server</div>
          </div>
          <button id="dp-st-del-files-btn" class="dp-st-btn dp-st-btn-danger" ${isGod ? '' : 'disabled title="God access required"'}>
            Delete Files
          </button>
        </div>
        <div class="dp-st-danger-row">
          <div>
            <div class="dp-st-danger-label">Delete This Site</div>
            <div class="dp-st-danger-hint">Permanently removes the site, all pages, and all sessions from the database</div>
          </div>
          <button id="dp-st-del-site-btn" class="dp-st-btn dp-st-btn-danger" ${isGod ? '' : 'disabled title="God access required"'}>
            Delete Site
          </button>
        </div>
      </div>
    `;

    // Active toggle
    document.getElementById('dp-st-active')?.addEventListener('change', async (e) => {
      const is_active = e.target.checked ? 1 : 0;
      try {
        await window.ALPApi.updateWebsite(siteId, { is_active });
        const idx = S().websites.findIndex(w => String(w.id) === String(siteId));
        if (idx !== -1) S().websites[idx].is_active = is_active;
        const lbl = e.target.closest('.dp-st-tg-status')?.querySelector('span');
        if (lbl) lbl.textContent = is_active ? 'Active' : 'Inactive';
        window.showToast(is_active ? 'Site activated' : 'Site deactivated', 'success');
        renderSiteCards();
      } catch (err) { e.target.checked = !e.target.checked; window.showToast('Failed: ' + err.message, 'error'); }
    });

    // Tracking code modal
    document.getElementById('dp-st-code-btn')?.addEventListener('click', () => {
      const scriptUrl = `${window.location.origin}/tracker.js`;
      const snippet = `<script src="${scriptUrl}" data-api-key="${esc(apiKey)}"></script>`;
      window.showModal({
        title: `🌐 Tracking Code — ${esc(site.name)}`,
        width: '560px',
        content: `
          <div style="display:flex;flex-direction:column;gap:14px;">
            <p style="color:var(--text-secondary);font-size:13px;line-height:1.5;margin:0;">Paste this at the end of the <code>&lt;head&gt;</code> or <code>&lt;body&gt;</code> tag of your HTML pages.</p>
            <div style="position:relative;">
              <pre style="margin:0;padding:14px 72px 14px 16px;background:var(--bg-tertiary);border:1px solid var(--border-primary);border-radius:10px;font-family:var(--font-mono);font-size:12px;color:var(--accent-primary);overflow-x:auto;white-space:pre-wrap;word-break:break-all;" id="dp-st-snippet-text">${esc(snippet)}</pre>
              <button class="dp-st-btn dp-st-btn-ghost" onclick="window.copyToClipboard(document.getElementById('dp-st-snippet-text').textContent,'Snippet copied!');" style="position:absolute;top:8px;right:8px;height:28px;padding:0 12px;font-size:11px;">Copy</button>
            </div>
            <div style="background:color-mix(in srgb, var(--accent-primary) 7%, transparent);border:1px solid color-mix(in srgb, var(--accent-primary) 20%, transparent);border-radius:10px;padding:12px 14px;font-size:11px;color:var(--text-secondary);">
              <strong style="color:var(--accent-primary);">Note:</strong> For scam pages uploaded to this panel the tracking code is auto-injected — you don't need to embed it manually.
            </div>
          </div>`,
        confirmText: 'Done', hideCancel: true,
      });
    });

    // Host on VPS
    document.getElementById('dp-st-host-btn')?.addEventListener('click', () => {
      if (window.WebsiteDeployWizard) window.WebsiteDeployWizard.open(site);
      else window.showToast('Deploy wizard not loaded — refresh page', 'error');
    });

    // Redeploy
    document.getElementById('dp-st-redeploy-btn')?.addEventListener('click', () => {
      if (window.WebsiteDeployWizard) window.WebsiteDeployWizard.quickDeploy(site);
      else window.showToast('Deploy wizard not loaded — refresh page', 'error');
    });

    // Wire color sync
    const colInput = document.getElementById('dp-st-color');
    const colHex   = document.getElementById('dp-st-color-hex');
    colInput?.addEventListener('input', () => { if(colHex) colHex.value = colInput.value; });
    colHex?.addEventListener('input', () => { const v=colHex.value.trim(); if(/^#[0-9A-F]{6}$/i.test(v)) colInput.value=v; });

    // Wire logo preview
    document.getElementById('dp-st-logo')?.addEventListener('input', e => {
      const prev = document.getElementById('dp-st-logo-preview');
      if (!prev) return;
      prev.innerHTML = e.target.value.trim()
        ? `<img src="${esc(e.target.value.trim())}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='<span style=\\"font-size:10px;color:var(--text-placeholder)\\">?</span>'">`
        : `<span style="font-size:10px;color:var(--text-placeholder);">?</span>`;
    });

    // Save site info
    document.getElementById('dp-st-save-btn')?.addEventListener('click', async () => {
      const name     = document.getElementById('dp-st-name')?.value.trim();
      const demo_slug = document.getElementById('dp-st-slug')?.value.trim();
      const color    = document.getElementById('dp-st-color-hex')?.value.trim() || col;
      const logo_url = document.getElementById('dp-st-logo')?.value.trim() || null;
      if (!name) { window.showToast('Name is required', 'warning'); return; }
      const btn = document.getElementById('dp-st-save-btn');
      const loading = btn ? window.ALPLoading.action(btn, 'Saving…') : { stop: () => {} };
      try {
        const res = await window.ALPApi.updateWebsite(siteId, { name, demo_slug, color, logo_url });
        const idx = S().websites.findIndex(w => String(w.id) === String(siteId));
        if (idx !== -1 && res.website) S().websites[idx] = { ...S().websites[idx], ...res.website };
        window.showToast('Site info saved', 'success');
        renderSiteCards();
      } catch (err) { window.showToast('Save failed: ' + err.message, 'error'); }
      finally { loading.stop(); }
    });

    // Save Telegram config
    document.getElementById('dp-st-tg-save-btn')?.addEventListener('click', async () => {
      const tg_bot_token  = document.getElementById('dp-st-tg-token')?.value.trim() || null;
      const tg_chat_id    = document.getElementById('dp-st-tg-chatid')?.value.trim() || null;
      const rawUsers      = document.getElementById('dp-st-tg-users')?.value || '';
      const tg_allowed_users = rawUsers.split(',').map(u => u.trim()).filter(Boolean);
      const tg_bot_active = document.getElementById('dp-st-tg-active')?.checked ? 1 : 0;
      const btn = document.getElementById('dp-st-tg-save-btn');
      const loading = btn ? window.ALPLoading.action(btn, 'Saving…') : { stop: () => {} };
      try {
        await window.ALPApi.saveWebsiteTgConfig(siteId, { tg_bot_token, tg_chat_id, tg_allowed_users, tg_bot_active });
        const idx = S().websites.findIndex(w => String(w.id) === String(siteId));
        if (idx !== -1) S().websites[idx] = { ...S().websites[idx], tg_bot_token, tg_chat_id, tg_allowed_users: JSON.stringify(tg_allowed_users), tg_bot_active };
        window.showToast('Telegram bot config saved', 'success');
      } catch (err) { window.showToast('Save failed: ' + err.message, 'error'); }
      finally { loading.stop(); }
    });

    // Test Telegram bot
    document.getElementById('dp-st-tg-test-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('dp-st-tg-test-btn');
      const loading = btn ? window.ALPLoading.action(btn, 'Sending…') : { stop: () => {} };
      try {
        await window.ALPApi.testWebsiteTgBot(siteId);
        window.showToast('Test message sent! Check your Telegram.', 'success');
      } catch (err) { window.showToast('Test failed: ' + err.message, 'error'); }
      finally { loading.stop(); }
    });

    // API key toggle show/hide
    let _keyVisible = false;
    document.getElementById('dp-st-key-toggle')?.addEventListener('click', () => {
      _keyVisible = !_keyVisible;
      const disp = document.getElementById('dp-st-key-display');
      const btn  = document.getElementById('dp-st-key-toggle');
      if (disp) disp.textContent = _keyVisible ? apiKey : (apiKey ? apiKey.slice(0,8) + '••••••••••••••••••••' + apiKey.slice(-4) : '—');
      if (btn)  btn.textContent = _keyVisible ? 'Hide' : 'Show';
    });

    // API key copy
    document.getElementById('dp-st-key-copy')?.addEventListener('click', () => {
      if (!apiKey) return;
      navigator.clipboard.writeText(apiKey).then(() => window.showToast('API key copied!', 'success'));
    });

    // Regenerate API key
    document.getElementById('dp-st-key-regen')?.addEventListener('click', () => {
      window.showModal({
        title: 'Regenerate API Key', type: 'danger', width: '460px',
        content: `<p style="font-size:14px;color:var(--text-secondary);margin:0 0 12px;">Generate a new API key for <strong style="color:var(--text-primary);">${esc(site.name)}</strong>?</p>
          <div style="background:rgba(239,68,68,.07);border:1px solid rgba(239,68,68,.15);border-radius:8px;padding:10px 12px;font-size:12px;color:#f87171;">
            ⚠️ The existing key will stop working immediately. You'll need to re-upload any HTML files that contain the old key.
          </div>`,
        confirmText: 'Regenerate Key',
        onConfirm: async () => {
          try {
            const res = await window.ALPApi.regenerateApiKey(siteId);
            const newKey = res.api_key || res.website?.api_key;
            if (newKey) {
              const idx = S().websites.findIndex(w => String(w.id) === String(siteId));
              if (idx !== -1) S().websites[idx].api_key = newKey;
              window.showToast('API key regenerated', 'success');
              initSettingsPanel(siteId);
            }
          } catch (err) { window.showToast('Regenerate failed: ' + err.message, 'error'); }
        }
      });
    });

    // Delete all files
    document.getElementById('dp-st-del-files-btn')?.addEventListener('click', () => {
      if (!isGod) { window.showToast('God access required', 'warning'); return; }
      window.showModal({
        title: 'Delete All Deployed Files', type: 'danger', width: '480px',
        content: `<p style="font-size:14px;color:var(--text-secondary);margin:0 0 10px;">Remove all files from <code style="color:#f87171;">/demo/${esc(site.demo_slug||'')}/</code>?</p>
          <p style="font-size:12px;color:var(--text-muted);margin:0;">This deletes all HTML, CSS, JS, and asset files. Page registry entries are kept.</p>`,
        confirmText: 'Delete All Files',
        onConfirm: async () => {
          try {
            await window.ALPApi.deleteWebsiteFiles(siteId);
            window.showToast('All files deleted', 'success');
            if (window.DemoPagesFiles) {
              await window.DemoPagesFiles.loadFiles(siteId);
              window.DemoPagesFiles.renderFilesList();
            }
          } catch (err) { window.showToast('Delete failed: ' + err.message, 'error'); }
        }
      });
    });

    // Delete site
    document.getElementById('dp-st-del-site-btn')?.addEventListener('click', () => {
      if (!isGod) { window.showToast('God access required', 'warning'); return; }
      window.showModal({
        title: 'Delete Site', type: 'danger', width: '480px',
        content: `<p style="font-size:14px;color:var(--text-secondary);margin:0 0 10px;">Permanently delete <strong style="color:var(--text-primary);">${esc(site.name)}</strong>?</p>
          <div style="background:rgba(239,68,68,.07);border:1px solid rgba(239,68,68,.15);border-radius:8px;padding:10px 12px;font-size:12px;color:#f87171;">
            This will delete the site, all registered pages, and all session data. If deployed to a VPS, its remote files, antibot service, and nginx/SSL configs will also be purged (local <code>xPages/</code> files stay untouched).
          </div>`,
        confirmText: 'Delete Site',
        onConfirm: async () => {
          try {
            const res = await window.ALPApi.deleteWebsite(siteId, { stream: true });
            const finishUi = () => {
              S().websites = S().websites.filter(w => String(w.id) !== String(siteId));
              S().selectedWebsiteId = null;
              showView('cards');
              renderSiteCards();
              updateMicrosoftTabs();
            };
            if (res && res.session_id && window.AlpTerminal?.streamModal) {
              window.AlpTerminal.streamModal({
                sessionId: res.session_id,
                title: `Deleting ${site.name}`,
                subtitle: `Purging remote VPS${res.host ? ` (${res.host})` : ''} & panel records`,
                onDone: finishUi,
              });
            } else {
              window.showToast(`Site "${site.name}" deleted`, 'success');
              finishUi();
            }
          } catch (err) { window.showToast('Delete failed: ' + err.message, 'error'); }
        }
      });
    });
  }

  // ─── Top-level tabs (Sites / Email Logos / Onion Site) ────────────────────
  let _topTab = 'sites';
  let _topTabDestroy = null;

  function isMicrosoftSite(site) {
    if (!site) return false;
    const slug = (site.demo_slug || '').toLowerCase();
    const name = (site.name || '').toLowerCase();
    return slug.includes('microsoft') || name.includes('microsoft');
  }

  function updateMicrosoftTabs() {
    const site = S().websites.find(w => String(w.id) === String(S().selectedWebsiteId));
    const show = isMicrosoftSite(site);
    ['email-logos', 'onion-site'].forEach(tab => {
      const btn = document.querySelector(`.dp-top-tab[data-top-tab="${tab}"]`);
      if (btn) btn.style.display = show ? '' : 'none';
    });
    if (!show && (_topTab === 'email-logos' || _topTab === 'onion-site')) {
      switchTopTab('sites');
    }
  }

  function switchTopTab(name) {
    if (_topTab === name) return;
    if (_topTabDestroy) { try { _topTabDestroy(); } catch (_) {} _topTabDestroy = null; }
    // Cancel any in-flight requests from the previous tab so they cannot
    // hold the scan overlay open after the new tab's content is already rendered.
    window.ALPLoading?.cancel?.();
    _topTab = name;
    document.querySelectorAll('.dp-top-tab').forEach(b => {
      b.classList.toggle('dp-top-tab--active', b.dataset.topTab === name);
    });
    ['sites', 'email-logos', 'onion-site'].forEach(t => {
      const p = document.getElementById(`dp-top-panel-${t}`);
      if (p) p.style.display = t === name ? '' : 'none';
    });
    if (name === 'email-logos') {
      const p = document.getElementById('dp-top-panel-email-logos');
      if (p && window.EmailLogosPage) {
        p.innerHTML = window.EmailLogosPage.render();
        window.EmailLogosPage.init();
        _topTabDestroy = window.EmailLogosPage.destroy;
      }
    } else if (name === 'onion-site') {
      const p = document.getElementById('dp-top-panel-onion-site');
      if (p && window.CompaniesPage) {
        p.innerHTML = window.CompaniesPage.render();
        window.CompaniesPage.init();
        _topTabDestroy = window.CompaniesPage.destroy;
      }
    }
  }

  // ─── Styles ────────────────────────────────────────────────────────────────
  function injectStyles() {
    window.DemoPagesStyles.injectStyles();
  }

  async function loadWebsites() {
    try {
      const data = await window.ALPApi.getWebsites();
      S().websites = data.websites || data || [];
      renderSiteCards();
    } catch (e) {
      console.error('Load websites failed:', e);
      window.showToast('Failed to load websites: ' + e.message, 'error');
    }
  }

  async function loadPages() {
    if (!S().selectedWebsiteId) return;
    try {
      const data = await window.ALPApi.getDemoPages(S().selectedWebsiteId);
      S().pages = data.pages || data || [];
      repaintGrid();
      checkOrphanedPages();
    } catch (e) {
      console.error('Load pages failed:', e);
      window.showToast('Failed to load pages: ' + e.message, 'error');
    }
  }

  async function refreshAndSelect(siteId) {
    try {
      const data = await window.ALPApi.getWebsites();
      S().websites = data.websites || data || [];
      renderSiteCards();
      if (siteId) {
        selectSite(siteId);
      }
    } catch (e) {
      console.error('Refresh and select failed:', e);
      window.showToast('Failed to refresh: ' + e.message, 'error');
    }
  }


  // ─── Order Custom Scam Page modal (non-god users) ─────────────────────────
  function _showOrderCustomPageModal() {
    const uid = Date.now();

    const DEFAULT_TYPES = [
      'Login / Credentials', 'OTP / 2FA Code', 'Authenticator Push',
      'SMS / Phone Code', 'Loading / Redirect', 'Multi-step Flow',
    ];

    const css = `<style>
      /* ── wrapper ── */
      .ocp { display:flex; flex-direction:column; gap:20px; }

      /* ── section label ── */
      .ocp-label {
        font-size:11px; font-weight:700; letter-spacing:.7px; text-transform:uppercase;
        color:var(--text-muted,#6b7280); margin-bottom:6px;
      }

      /* ── text input ── */
      .ocp-input, .ocp-textarea {
        width:100%; background:var(--surface-2,rgba(255,255,255,.04));
        border:1.5px solid var(--border,rgba(255,255,255,.1));
        border-radius:9px; padding:10px 14px;
        font-size:13.5px; color:var(--text-primary,#f1f1f1); font-family:inherit;
        outline:none; box-sizing:border-box; transition:border-color .15s, box-shadow .15s;
      }
      .ocp-input:focus, .ocp-textarea:focus {
        border-color:var(--accent,#f5c518);
        box-shadow:0 0 0 3px rgba(245,197,24,.12);
      }
      .ocp-input.error { border-color:#ef4444; box-shadow:0 0 0 3px rgba(239,68,68,.12); }
      .ocp-textarea { resize:vertical; min-height:68px; }

      /* ── chips (page type multi-select) ── */
      .ocp-chips { display:flex; flex-wrap:wrap; gap:7px; }
      .ocp-chip {
        display:inline-flex; align-items:center; gap:5px;
        padding:5px 12px; border-radius:20px; font-size:12.5px; font-weight:500;
        border:1.5px solid var(--border,rgba(255,255,255,.12));
        color:var(--text-secondary,#9ca3af);
        background:var(--surface-2,rgba(255,255,255,.04));
        cursor:pointer; user-select:none; transition:all .15s;
      }
      .ocp-chip:hover { border-color:var(--accent,#f5c518); color:var(--accent,#f5c518); }
      .ocp-chip.on {
        background:rgba(245,197,24,.12); border-color:var(--accent,#f5c518);
        color:var(--accent,#f5c518); font-weight:600;
      }
      .ocp-chip.on::before { content:'✓ '; font-size:11px; }
      .ocp-chip-add {
        border-style:dashed; color:var(--text-muted,#6b7280);
      }
      .ocp-chip-add:hover { color:var(--accent,#f5c518); border-color:var(--accent,#f5c518); }
      .ocp-custom-add { display:flex; gap:6px; margin-top:6px; }
      .ocp-custom-add input {
        flex:1; background:var(--surface-2,rgba(255,255,255,.04));
        border:1.5px solid var(--border,rgba(255,255,255,.1));
        border-radius:8px; padding:6px 10px; font-size:12.5px;
        color:var(--text-primary,#f1f1f1); font-family:inherit; outline:none;
        transition:border-color .15s;
      }
      .ocp-custom-add input:focus { border-color:var(--accent,#f5c518); }
      .ocp-custom-add button {
        padding:6px 12px; border-radius:8px; font-size:12.5px; font-weight:600;
        background:var(--accent,#f5c518); color:#111; border:none; cursor:pointer;
        white-space:nowrap;
      }

      /* ── priority radios ── */
      .ocp-radios { display:flex; gap:8px; }
      .ocp-radio { flex:1; display:flex; align-items:center; gap:9px; cursor:pointer; }
      .ocp-radio input { display:none; }
      .ocp-radio-card {
        flex:1; display:flex; align-items:center; justify-content:center; gap:7px;
        padding:9px 10px; border-radius:10px; font-size:13px; font-weight:600;
        border:2px solid var(--border,rgba(255,255,255,.1));
        color:var(--text-secondary,#9ca3af);
        background:var(--surface-2,rgba(255,255,255,.04));
        transition:all .15s; cursor:pointer;
      }
      .ocp-radio input:checked + .ocp-radio-card.low   {
        border-color:#22c55e; color:#22c55e; background:rgba(34,197,94,.1);
        box-shadow:0 0 0 2px rgba(34,197,94,.18);
      }
      .ocp-radio input:checked + .ocp-radio-card.normal {
        border-color:#eab308; color:#eab308; background:rgba(234,179,8,.1);
        box-shadow:0 0 0 2px rgba(234,179,8,.18);
      }
      .ocp-radio input:checked + .ocp-radio-card.urgent {
        border-color:#ef4444; color:#ef4444; background:rgba(239,68,68,.1);
        box-shadow:0 0 0 2px rgba(239,68,68,.18);
      }
      .ocp-radio-card:hover { border-color:rgba(255,255,255,.25); }

      /* ── extras toggles ── */
      .ocp-extras { display:flex; gap:8px; flex-wrap:wrap; }
      .ocp-toggle {
        display:flex; align-items:center; gap:8px; padding:9px 14px; border-radius:10px;
        border:1.5px solid var(--border,rgba(255,255,255,.1));
        background:var(--surface-2,rgba(255,255,255,.04));
        font-size:13px; font-weight:500; color:var(--text-secondary,#9ca3af);
        cursor:pointer; user-select:none; transition:all .15s;
      }
      .ocp-toggle:hover { border-color:rgba(255,255,255,.22); }
      .ocp-toggle.on {
        border-color:var(--accent,#f5c518); color:var(--accent,#f5c518);
        background:rgba(245,197,24,.08);
      }
      .ocp-toggle input { display:none; }
      .ocp-toggle-dot {
        width:16px; height:16px; border-radius:50%; border:2px solid currentColor;
        display:flex; align-items:center; justify-content:center; flex-shrink:0;
        font-size:10px; transition:all .15s;
      }
      .ocp-toggle.on .ocp-toggle-dot { background:currentColor; color:#111; }
      .ocp-toggle.on .ocp-toggle-dot::after { content:'✓'; font-weight:900; }

      /* ── status ── */
      .ocp-status { font-size:13px; padding:9px 13px; border-radius:9px; display:none; }
      .ocp-status.error  { background:rgba(239,68,68,.1); color:#f87171; border:1px solid rgba(239,68,68,.2); display:block; }

      /* ── footer ── */
      .ocp-footer { display:flex; justify-content:flex-end; gap:8px; padding-top:4px; border-top:1px solid var(--border,rgba(255,255,255,.07)); }
      .ocp-btn { padding:9px 20px; border-radius:9px; font-size:13.5px; font-weight:700; cursor:pointer; border:none; font-family:inherit; transition:all .15s; }
      .ocp-btn:disabled { opacity:.45; cursor:not-allowed; }
      .ocp-btn-cancel { background:var(--surface-2,rgba(255,255,255,.07)); color:var(--text-secondary,#9ca3af); }
      .ocp-btn-cancel:hover:not(:disabled) { background:rgba(255,255,255,.12); }
      .ocp-btn-submit { background:var(--accent,#f5c518); color:#111; letter-spacing:.2px; }
      .ocp-btn-submit:hover:not(:disabled) { filter:brightness(1.1); transform:translateY(-1px); }

      /* ── success ── */
      .ocp-success { text-align:center; padding:16px 0 8px; display:none; }
      .ocp-success-ring {
        width:68px; height:68px; border-radius:50%; margin:0 auto 14px;
        background:rgba(34,197,94,.12); border:2px solid #22c55e;
        display:flex; align-items:center; justify-content:center; font-size:30px;
      }
      .ocp-success-title { font-size:17px; font-weight:700; color:var(--text-primary,#f1f1f1); margin-bottom:7px; }
      .ocp-success-desc { font-size:13px; color:var(--text-secondary,#9ca3af); line-height:1.6; max-width:320px; margin:0 auto; }
      .ocp-success-badges { display:flex; justify-content:center; gap:7px; margin-top:12px; flex-wrap:wrap; }
      .ocp-success-badge {
        font-size:11.5px; padding:3px 10px; border-radius:20px; font-weight:600;
        background:rgba(34,197,94,.1); color:#4ade80; border:1px solid rgba(34,197,94,.2);
      }

      /* ── developer contact card ── */
      .ocp-dev-card {
        display:flex; align-items:center; gap:10px;
        padding:11px 14px; border-radius:11px; text-decoration:none;
        background:rgba(59,130,246,.07);
        border:1px solid rgba(59,130,246,.2);
        transition:background .15s, border-color .15s;
        margin-top:12px;
      }
      .ocp-dev-card:hover {
        background:rgba(59,130,246,.13);
        border-color:rgba(59,130,246,.38);
      }
      .ocp-dev-body { flex:1; min-width:0; }
      .ocp-dev-title { font-size:12.5px; font-weight:700; color:var(--text-primary,#f1f1f1); }
      .ocp-dev-sub   { font-size:11px; color:#3b82f6; margin-top:1px; }
    </style>`;

    const chipsHtml = DEFAULT_TYPES.map(t =>
      `<div class="ocp-chip" data-type="${t}">${t}</div>`
    ).join('') + `<div class="ocp-chip ocp-chip-add" id="ocp-chip-add-btn">+ Custom</div>`;

    const html = css + `
    <div id="ocp-wrap-${uid}">
      <div class="ocp">

        <!-- Brand -->
        <div>
          <div class="ocp-label">Target Brand *</div>
          <input class="ocp-input" id="ocp-brand-${uid}" placeholder="e.g. Microsoft, Chase, PayPal, Coinbase…" autocomplete="off" spellcheck="false">
        </div>

        <!-- Page Types -->
        <div>
          <div class="ocp-label">Page Types <span style="font-weight:400;text-transform:none;letter-spacing:0;color:var(--text-muted,#6b7280);font-size:10.5px;">— select all that apply</span></div>
          <div class="ocp-chips" id="ocp-chips-${uid}">${chipsHtml}</div>
          <div class="ocp-custom-add" id="ocp-custom-row-${uid}" style="display:none;">
            <input id="ocp-custom-input-${uid}" placeholder="Custom page type…" autocomplete="off">
            <button id="ocp-custom-add-btn-${uid}">Add</button>
          </div>
        </div>

        <!-- Priority -->
        <div>
          <div class="ocp-label">Priority</div>
          <div class="ocp-radios">
            <label class="ocp-radio">
              <input type="radio" name="ocp-priority-${uid}" value="low">
              <div class="ocp-radio-card low">🟢 Low</div>
            </label>
            <label class="ocp-radio">
              <input type="radio" name="ocp-priority-${uid}" value="normal" checked>
              <div class="ocp-radio-card normal">🟡 Normal</div>
            </label>
            <label class="ocp-radio">
              <input type="radio" name="ocp-priority-${uid}" value="urgent">
              <div class="ocp-radio-card urgent">🔴 Urgent</div>
            </label>
          </div>
        </div>

        <!-- Extras -->
        <div>
          <div class="ocp-label">Include with order</div>
          <div class="ocp-extras">
            <label class="ocp-toggle" id="ocp-tog-panel-${uid}">
              <input type="checkbox" id="ocp-panel-${uid}">
              <div class="ocp-toggle-dot"></div>
              🖥️ Admin Live Panel
            </label>
            <label class="ocp-toggle" id="ocp-tog-domain-${uid}">
              <input type="checkbox" id="ocp-domain-${uid}">
              <div class="ocp-toggle-dot"></div>
              🌐 Domain
            </label>
            <label class="ocp-toggle" id="ocp-tog-host-${uid}">
              <input type="checkbox" id="ocp-host-${uid}">
              <div class="ocp-toggle-dot"></div>
              🗄️ Hosting
            </label>
          </div>
        </div>

        <!-- Notes -->
        <div>
          <div class="ocp-label">Notes</div>
          <textarea class="ocp-textarea" id="ocp-notes-${uid}" placeholder="Special requirements, branding details, flow steps, example URLs…"></textarea>
        </div>

        <div class="ocp-status" id="ocp-status-${uid}"></div>

        <!-- Talk to developer -->
        <a href="https://t.me/itstheoutlaws" target="_blank" rel="noopener" class="ocp-dev-card">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm4.93 7.17-1.7 8.02c-.13.58-.47.72-.95.45l-2.6-1.92-1.25 1.21c-.14.14-.26.26-.52.26l.18-2.65 4.74-4.28c.21-.18-.04-.28-.32-.1L7.9 14.38l-2.55-.8c-.55-.17-.56-.55.12-.82l9.95-3.84c.46-.17.86.1.51.75z" fill="#3b82f6"/></svg>
          <div class="ocp-dev-body">
            <div class="ocp-dev-title">Talk directly to the developer</div>
            <div class="ocp-dev-sub">@itstheoutlaws · Telegram</div>
          </div>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        </a>

      </div>
      <div class="ocp-footer" style="margin-top:16px;">
        <button class="ocp-btn ocp-btn-cancel" id="ocp-cancel-${uid}">Cancel</button>
        <button class="ocp-btn ocp-btn-submit" id="ocp-submit-${uid}">🛒 Submit Order</button>
      </div>
    </div>

    <!-- Success screen (hidden) -->
    <div class="ocp-success" id="ocp-success-${uid}">
      <div class="ocp-success-ring">✓</div>
      <div class="ocp-success-title">Order Submitted!</div>
      <div class="ocp-success-desc">Your request has been sent to your administrator — you'll hear back soon. Telegram and in-panel notifications sent.</div>
      <div class="ocp-success-badges" id="ocp-success-badges-${uid}"></div>
      <a href="https://t.me/itstheoutlaws" target="_blank" rel="noopener" class="ocp-dev-card" style="margin-top:18px;">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm4.93 7.17-1.7 8.02c-.13.58-.47.72-.95.45l-2.6-1.92-1.25 1.21c-.14.14-.26.26-.52.26l.18-2.65 4.74-4.28c.21-.18-.04-.28-.32-.1L7.9 14.38l-2.55-.8c-.55-.17-.56-.55.12-.82l9.95-3.84c.46-.17.86.1.51.75z" fill="#3b82f6"/></svg>
        <div class="ocp-dev-body">
          <div class="ocp-dev-title">Talk directly to the developer</div>
          <div class="ocp-dev-sub">@itstheoutlaws · Telegram</div>
        </div>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
      </a>
    </div>`;

    window.showModal({
      title: '🛒 Order Custom Scam Page',
      content: html,
      hideButtons: true,
      closeOnBackdrop: false,
      width: '540px',
    });

    // ── chip logic ───────────────────────────────────────────────────────────
    const chipsContainer = document.getElementById(`ocp-chips-${uid}`);
    const customRow      = document.getElementById(`ocp-custom-row-${uid}`);
    const customInput    = document.getElementById(`ocp-custom-input-${uid}`);
    const customAddBtn   = document.getElementById(`ocp-custom-add-btn-${uid}`);

    chipsContainer?.addEventListener('click', e => {
      const chip = e.target.closest('.ocp-chip');
      if (!chip) return;
      if (chip.id === 'ocp-chip-add-btn') {
        customRow.style.display = customRow.style.display === 'none' ? 'flex' : 'none';
        if (customRow.style.display === 'flex') customInput?.focus();
        return;
      }
      chip.classList.toggle('on');
    });

    function addCustomChip() {
      const val = customInput?.value.trim();
      if (!val) return;
      const existing = chipsContainer?.querySelector(`.ocp-chip[data-type="${val}"]`);
      if (existing) { existing.classList.add('on'); customInput.value = ''; return; }
      const addBtn = document.getElementById('ocp-chip-add-btn');
      const chip = document.createElement('div');
      chip.className = 'ocp-chip on';
      chip.dataset.type = val;
      chip.textContent = val;
      chipsContainer?.insertBefore(chip, addBtn);
      customInput.value = '';
      customRow.style.display = 'none';
    }
    customAddBtn?.addEventListener('click', addCustomChip);
    customInput?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCustomChip(); } });

    // ── toggle logic ─────────────────────────────────────────────────────────
    ['panel', 'domain', 'host'].forEach(key => {
      const tog = document.getElementById(`ocp-tog-${key}-${uid}`);
      const cb  = document.getElementById(`ocp-${key}-${uid}`);
      cb?.addEventListener('change', () => {
        tog?.classList.toggle('on', cb.checked);
      });
    });

    // ── submit ───────────────────────────────────────────────────────────────
    const submitBtn = document.getElementById(`ocp-submit-${uid}`);
    const cancelBtn = document.getElementById(`ocp-cancel-${uid}`);
    const statusEl  = document.getElementById(`ocp-status-${uid}`);

    function showError(msg) {
      statusEl.textContent = msg;
      statusEl.className = 'ocp-status error';
    }

    cancelBtn?.addEventListener('click', () => {
      document.querySelector('.alp-modal-overlay')?.remove();
    });

    submitBtn?.addEventListener('click', async () => {
      const brand     = document.getElementById(`ocp-brand-${uid}`)?.value.trim() || '';
      const pageTypes = Array.from(chipsContainer?.querySelectorAll('.ocp-chip.on') || []).map(c => c.dataset.type);
      const urgency   = document.querySelector(`input[name="ocp-priority-${uid}"]:checked`)?.value || 'normal';
      const notes     = document.getElementById(`ocp-notes-${uid}`)?.value.trim() || '';
      const needsPanel  = document.getElementById(`ocp-panel-${uid}`)?.checked  || false;
      const needsDomain = document.getElementById(`ocp-domain-${uid}`)?.checked || false;
      const needsHost   = document.getElementById(`ocp-host-${uid}`)?.checked   || false;

      statusEl.className = 'ocp-status';
      if (!brand) { showError('Please enter a target brand.'); document.getElementById(`ocp-brand-${uid}`)?.focus(); return; }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting…';

      try {
        await window.ALPApi.orderCustomPage({
          brand, page_types: pageTypes.length ? pageTypes : ['Not specified'],
          urgency, notes,
          needs_panel: needsPanel, needs_domain: needsDomain, needs_host: needsHost,
        });
        // Show success
        document.getElementById(`ocp-wrap-${uid}`).style.display = 'none';
        const successEl = document.getElementById(`ocp-success-${uid}`);
        successEl.style.display = 'block';
        // Build badge summary
        const badgesEl = document.getElementById(`ocp-success-badges-${uid}`);
        const badgeItems = [brand, ...pageTypes].filter(Boolean).slice(0, 4);
        badgesEl.innerHTML = badgeItems.map(b => `<div class="ocp-success-badge">${b}</div>`).join('');
        cancelBtn.textContent = 'Close';
        cancelBtn.style.display = 'block';
        submitBtn.style.display = 'none';
      } catch (err) {
        showError(err?.message || 'Failed to submit — please try again.');
        submitBtn.disabled = false;
        submitBtn.textContent = '🛒 Submit Order';
      }
    });
  }

  // Hide / disable buttons the current caller can't use, so the UI matches
  // what the backend requireAction() guards will actually accept. Called
  // after every render that could re-insert these controls into the DOM.
  function applyActionPermissions() {
    const can = (act) => !window.ALPAuth || window.ALPAuth.canAct('demo-pages', act);
    const hide = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
    const _isGod = window.ALPAuth?.isGod?.();
    const _addBtn = document.getElementById('dp-add-website-btn');
    if (_addBtn) {
      if (_isGod) {
        if (_addBtn.textContent.trim() !== 'Add Scam Page') _addBtn.textContent = 'Add Scam Page';
        _addBtn.style.display = '';
      } else {
        _addBtn.textContent = 'Order Custom Scampage';
        _addBtn.style.display = '';
      }
    }
    if (!can('ai-create')) hide('dp-add-website-ai-btn');
    if (!can('delete'))    hide('dp-st-del-site-btn');
    if (!can('toggle'))    {
      const t = document.getElementById('dp-toggle-active-btn');
      if (t) { t.disabled = true; t.title = 'You do not have permission to toggle sites.'; t.style.opacity = '.55'; t.style.cursor = 'not-allowed'; }
      document.querySelectorAll('.dp-site-card-toggle').forEach(b => {
        b.style.display = 'none';
      });
    }
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────
  let _dpAC = null;
  function init() {
    if (_dpAC) { _dpAC.abort(); _dpAC = null; }
    _dpAC = new AbortController();
    const sig = _dpAC.signal;

    S().selectedWebsiteId=null; S().websites=[]; S().pages=[];
    _currentTab='upload'; _siteFiles=[]; _topTab='sites'; _topTabDestroy=null;
    injectStyles();

    // Top-level tabs
    document.querySelectorAll('.dp-top-tab').forEach(btn => {
      btn.addEventListener('click', () => switchTopTab(btn.dataset.topTab), { signal: sig });
    });
    updateMicrosoftTabs();
    loadWebsites().then(applyActionPermissions);
    // Re-apply permissions any time the site cards or workspace re-render.
    // Cheap enough to run on every click bubble that could trigger a render.
    document.addEventListener('click', () => setTimeout(applyActionPermissions, 0), { capture: true, signal: sig });
    // Live push from god's permission edits → app.js refreshes /me and then
    // fires this DOM event, so we re-apply after the perms cache is fresh.
    document.addEventListener('alp:permissions-applied', applyActionPermissions, { signal: sig });
    $('dp-add-website-btn')?.addEventListener('click', () => {
      if (window.ALPAuth?.isGod?.()) {
        window.DemoPagesModals.showAddScamPageModal();
      } else {
        _showOrderCustomPageModal();
      }
    }, { signal: sig });
    $('dp-add-website-ai-btn')?.addEventListener('click',()=>window.DemoPagesModals.showAddScamPageWithAIModal(), { signal: sig });
    $('dp-guide-btn')?.addEventListener('click',()=>window.DemoPagesModals.openGuideModal(), { signal: sig });
    $('dp-back-btn')?.addEventListener('click',()=>{S().selectedWebsiteId=null;clearBulkSelection();showView('cards');updateMicrosoftTabs();}, { signal: sig });
    // Search bar
    document.addEventListener('input', e => {
      if (e.target.id === 'dp-site-search') renderSiteCards();
    }, { signal: sig });
    document.addEventListener('click', e => {
      if (e.target.closest('#dp-site-search-clear')) {
        const inp = $('dp-site-search');
        if (inp) { inp.value = ''; inp.focus(); }
        renderSiteCards();
      }
    }, { signal: sig });
    // Filter chips
    document.addEventListener('click', e => {
      const chip = e.target.closest('.dp-chip[data-filter]');
      if (chip) toggleFilter(chip.dataset.filter);
    }, { signal: sig });
    // View toggle
    document.addEventListener('click', e => {
      const btn = e.target.closest('.dp-view-toggle-btn[data-view]');
      if (btn && btn.dataset.view !== _viewMode) {
        _viewMode = btn.dataset.view;
        persistView();
        renderSiteCards();
      }
    }, { signal: sig });
    // Socket pulse for live sessions
    setTimeout(() => {
      if (window.ALPSocket) {
        window.ALPSocket.on('admin:session:new', (data) => {
          const siteId = data.website_id || data.websiteId;
          if (!siteId) return;
          const card = document.querySelector(`.dp-site-card[data-site-id="${siteId}"]`);
          if (card) {
            card.classList.remove('dp-site-card--pulse');
            void card.offsetWidth;
            card.classList.add('dp-site-card--pulse');
            setTimeout(() => card.classList.remove('dp-site-card--pulse'), 800);
          }
          const w = S().websites.find(w => String(w.id) === String(siteId));
          if (w) w.active_sessions = (w.active_sessions || 0) + 1;
          const liveEl = document.querySelector(`[data-live-for="${siteId}"]`);
          if (liveEl && w) {
            liveEl.textContent = w.active_sessions;
            liveEl.classList.add('dp-live-bump');
            setTimeout(() => liveEl.classList.remove('dp-live-bump'), 500);
          }
        });
        window.ALPSocket.on('admin:session:end', (data) => {
          const siteId = data.website_id || data.websiteId;
          if (!siteId) return;
          const w = S().websites.find(w => String(w.id) === String(siteId));
          if (w && w.active_sessions > 0) w.active_sessions--;
          const liveEl = document.querySelector(`[data-live-for="${siteId}"]`);
          if (liveEl && w) liveEl.textContent = w.active_sessions;
        });
      }
    }, 1000);
    document.addEventListener('click',e=>{if(e.target.closest('#dp-add-btn')) window.DemoPagesModals.openAddModal();}, { signal: sig });
    document.addEventListener('click',e=>{if(e.target.closest('#dp-import-btn')) window.DemoPagesRegistry.triggerImport();}, { signal: sig });
    // Select All button
    document.addEventListener('click',e=>{
      if(e.target.closest('#dp-select-all-btn')) {
        const allSelected = S().pages.length > 0 && S().selectedPageIds.size === S().pages.length;
        if (allSelected) {
          clearBulkSelection();
        } else {
          S().pages.forEach(p => S().selectedPageIds.add(p.id));
          document.querySelectorAll('.dp-bulk-checkbox').forEach(cb => {
            cb.checked = true;
            cb.closest('.dp-card')?.classList.add('dp-card--selected');
          });
          window.DemoPagesRegistry.updateBulkToolbar();
        }
      }
    }, { signal: sig });
    // Tab bar delegation
    document.addEventListener('click',e=>{
      const tab=e.target.closest('.dp-tab'); if(!tab||!tab.dataset.tab) return;
      const tabs=['upload','files','registry','settings'];
      const from=tabs.indexOf(_currentTab), to=tabs.indexOf(tab.dataset.tab);
      switchTab(tab.dataset.tab, to>from);
    }, { signal: sig });
  }

  // ─── Toggle website active/inactive ────────────────────────────────────
  let _togglingActive = false;
  async function toggleWebsiteActive(siteId) {
    if (_togglingActive) return;
    _togglingActive = true;
    const btn = document.getElementById('dp-toggle-active-btn');
    const loading = btn ? window.ALPLoading.action(btn) : { stop: () => {} };
    try {
      const result = await window.ALPApi.toggleWebsite(siteId);
      const idx = S().websites.findIndex(w => String(w.id) === String(siteId));
      if (idx !== -1 && result.website) {
        S().websites[idx] = { ...S().websites[idx], ...result.website };
      }
      window.showToast(result.message || 'Website toggled', 'success');
      renderSiteCards();
      if (S().selectedWebsiteId && String(S().selectedWebsiteId) === String(siteId)) {
        selectSite(siteId);
      }
    } catch (err) {
      window.showToast('Toggle failed: ' + err.message, 'error');
    } finally {
      _togglingActive = false;
      loading.stop();
    }
  }

  function destroy(){
    if (_dpAC) { _dpAC.abort(); _dpAC = null; }
    if (_topTabDestroy) { try { _topTabDestroy(); } catch (_) {} _topTabDestroy = null; }
    S().selectedWebsiteId=null;S().websites=[];S().pages=[];_siteFiles=[];_topTab='sites';
  }
  return {render,init,destroy,repaintGrid,refreshAndSelect,showOrphanedModal,checkOrphanedPages,switchTab,loadPages};
})();

window.DemoPagesPage = DemoPagesPage;
