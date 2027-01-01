/**
 * ALP - Settings Website Management Component
 * Encapsulates all Website Management UI rendering, modals, and event delegations.
 */
const SettingsWebsites = (() => {
  let websites = [];

  function setWebsites(w) {
    websites = w || [];
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function getInitialsColor(name) {
    const cols = ['#6366f1','#10b981','#f59e0b','#ef4444','#3b82f6','#8b5cf6','#ec4899','#14b8a6'];
    let h = 0; const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = s.charCodeAt(i) + ((h << 5) - h);
    return cols[Math.abs(h) % cols.length];
  }

  function renderWebsitesList(listEl, emptyEl) {
    if (!listEl) return;

    if (websites.length === 0) {
      listEl.innerHTML = '';
      if (emptyEl) emptyEl.style.display = 'none';
      listEl.innerHTML = `
        <div class="website-empty-cta" id="website-empty-cta-card">
          <svg class="website-empty-icon" width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
            <circle cx="12" cy="12" r="10"/>
            <line x1="2" y1="12" x2="22" y2="12"/>
            <path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/>
          </svg>
          <h3>No websites yet</h3>
          <p>Add your first website to start tracking visitors and managing pages.</p>
          <button class="website-empty-cta-btn" id="website-empty-add-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            ${window.ALPAuth?.isGod?.() ? 'Add Scam Page' : 'Order Custom Scampage'}
          </button>
        </div>
      `;
      // Wire empty state add button to the real add button
      const emptyBtn = document.getElementById('website-empty-add-btn');
      const realBtn = document.getElementById('add-website-btn');
      if (emptyBtn && realBtn) emptyBtn.addEventListener('click', () => realBtn.click());
      return;
    }
    if (emptyEl) emptyEl.style.display = 'none';

    const sorted = [...websites].sort((a, b) => {
      const aLive = a.is_active ? 1 : 0;
      const bLive = b.is_active ? 1 : 0;
      if (bLive !== aLive) return bLive - aLive;
      const aDom = a.managed_domain ? 1 : 0;
      const bDom = b.managed_domain ? 1 : 0;
      return bDom - aDom;
    });

    const isGod = window.ALPAuth?.isGod?.() || false;

    listEl.innerHTML = sorted.map((w, idx) => {
      const initial = (w.name || '?')[0].toUpperCase();
      const initColor = w.color || getInitialsColor(w.name || w.id);
      // Parse RGB from hex for CSS vars
      const hex = initColor.replace('#', '');
      const r = parseInt(hex.substring(0,2), 16);
      const g = parseInt(hex.substring(2,4), 16);
      const b = parseInt(hex.substring(4,6), 16);

      const logoHtml = w.logo_url
        ? `<img src="${escapeHtml(w.logo_url)}" alt="${escapeHtml(w.name)}" onerror="this.outerHTML='<div class=&quot;website-logo-avatar&quot; style=&quot;background:${initColor};&quot;>${escapeHtml(initial)}</div>'" style="background:transparent;" />`
        : `<div class="website-logo-avatar" style="background:${initColor};">${escapeHtml(initial)}</div>`;

      const activeSessions = w.active_sessions || 0;
      const totalSessions = w.total_sessions || 0;
      const animDelay = `animation-delay:${Math.min(idx * 0.07, 0.5)}s;`;

      return `
        <div class="website-card" data-website-id="${w.id}" style="--wc-r:${r};--wc-g:${g};--wc-b:${b};${animDelay}">
          <div class="website-card-accent"></div>
          <div class="website-status-dot ${w.is_active ? 'active' : 'inactive'}" title="${w.is_active ? 'Active' : 'Inactive'}"></div>

          <div class="website-card-inner">
            <!-- Identity row -->
            <div class="website-card-identity">
              <div class="website-logo-wrap">${logoHtml}</div>
              <div class="website-info">
                <div class="website-name" title="${escapeHtml(w.name)}">${escapeHtml(w.name)}</div>
                ${(() => {
                  const list = (Array.isArray(w.managed_domains) && w.managed_domains.length)
                    ? w.managed_domains
                    : (w.managed_domain ? [{ domain: w.managed_domain, live: true, up: 1, flagged: w.domain_flagged }] : []);
                  if (!list.length) return '';
                  const glyph = (d) => d.flagged ? '🔴' : (d.live ? (d.up === 0 ? '🔴' : '🟢') : '🟡');
                  const shown = list.slice(0, 3);
                  const extra = list.length - shown.length;
                  return `<div class="website-domains" style="display:flex;flex-direction:column;gap:2px;margin-top:2px;">
                    ${shown.map(d => `<div class="website-domain" title="${escapeHtml(d.domain)}${d.live ? '' : ' (' + escapeHtml(d.status || 'provisioning') + ')'}" style="font-size:10px;">${glyph(d)} ${escapeHtml(d.domain)}</div>`).join('')}
                    ${extra > 0 ? `<div class="website-domain" style="font-size:10px;color:var(--text-muted);" title="${escapeHtml(list.slice(3).map(d => d.domain).join(', '))}">+${extra} more</div>` : ''}
                  </div>`;
                })()}
                ${w.demo_slug ? `
                  <a href="/demo/${escapeHtml(w.demo_slug)}" target="_blank" class="website-slug-badge" title="Open demo page">
                    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    /demo/${escapeHtml(w.demo_slug)}
                  </a>` : ''}
              </div>
            </div>

            <!-- Stats bar -->
            <div class="website-stats-bar">
              <div class="website-stat-item">
                <div class="website-stat-value active-count">${activeSessions}</div>
                <div class="website-stat-label">🟢 Live</div>
              </div>
              <div class="website-stat-item">
                <div class="website-stat-value">${totalSessions}</div>
                <div class="website-stat-label">Total Sessions</div>
              </div>
              <div class="website-stat-item">
                <div class="website-stat-value">${w.page_views_today || 0}</div>
                <div class="website-stat-label">Views Today</div>
              </div>
            </div>

            <!-- API Key row -->
            <div class="website-apikey-row">
              <div class="website-key-label">API Key</div>
              <div class="website-apikey-pill">
                <span class="key-text" id="key-text-${w.id}" data-key="${escapeHtml(w.api_key)}" data-shown="0">
                  ${escapeHtml(w.api_key.slice(0,4))}••••••••••••••••${escapeHtml(w.api_key.slice(-4))}
                </span>
                <span class="key-actions">
                  <button class="website-key-btn website-key-toggle-btn" data-id="${w.id}" title="Show/Hide key">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                  </button>
                  <button class="website-key-btn" onclick="window.copyToClipboard('${escapeHtml(w.api_key)}','API key copied!')" title="Copy key">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                  </button>
                </span>
              </div>
            </div>

            <!-- VPS badge -->
            <div class="website-vps-badge ${w.vps_host ? 'website-vps-badge--ok' : ''}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="${w.vps_host ? '#14b8a6' : 'var(--text-muted)'}" stroke-width="2" style="flex-shrink:0;"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><circle cx="6" cy="6" r="1" ${w.vps_host ? 'fill="#14b8a6"' : ''}/><circle cx="6" cy="18" r="1" ${w.vps_host ? 'fill="#14b8a6"' : ''}/></svg>
              ${w.vps_host
                ? `<span class="website-vps-tag">VPS</span><span class="website-vps-host">${escapeHtml(w.vps_host)}</span>`
                : `<span style="font-size:10px;font-weight:600;color:var(--text-muted);">No VPS configured</span>`}
            </div>

            <!-- Active toggle row -->
            <div style="display:flex;align-items:center;gap:10px;">
              <label class="toggle-switch" style="margin:0;">
                <input type="checkbox" class="toggle-cb website-active-toggle" data-id="${w.id}" ${w.is_active ? 'checked' : ''} />
                <span class="toggle-slider"></span>
              </label>
              <span class="website-status-text ${w.is_active ? 'active' : ''}">
                ${w.is_active ? 'Active — tracking visitors' : 'Inactive — tracking paused'}
              </span>
            </div>
          </div>

          <!-- Action row -->
          <div class="website-action-row">
            <button class="website-action-btn code-btn website-snippet-btn"
              data-id="${w.id}" data-name="${escapeHtml(w.name)}" data-key="${escapeHtml(w.api_key)}"
              title="Get tracking code">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
              Code
            </button>
            ${isGod ? `<button class="website-action-btn edit-btn website-edit-btn" data-id="${w.id}" title="Edit website">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              Edit
            </button>` : ''}
            ${isGod ? `<button class="website-action-btn website-deploy-btn"
              data-id="${w.id}" data-name="${escapeHtml(w.name)}" data-slug="${escapeHtml(w.demo_slug || '')}"
              title="Host on VPS">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s5-6 10-6 10 6 10 6-5 6-10 6-10-6-10-6z"/><path d="M12 4v2m0 12v2M5 12h2m10 0h2"/></svg>
              Host
            </button>` : ''}
            ${isGod && w.vps_host ? `<button class="website-action-btn website-quick-deploy-btn"
              data-id="${w.id}"
              title="Quick redeploy files to VPS">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              Redeploy
            </button>` : ''}
            ${isGod ? `<button class="website-action-btn delete-btn website-delete-btn" data-id="${w.id}" title="Delete website">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>
              Delete
            </button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  // Opens a beautiful modern modal showing the tracking script tag
  function showTrackingCodeModal(websiteName, apiKey) {
    const scriptUrl = `${window.location.origin}/tracker.js`;
    const snippet = `<script src="${scriptUrl}" data-api-key="${apiKey}"></script>`;
    window.showModal({
      title: `🌐 Tracking Code — ${escapeHtml(websiteName)}`,
      width: '560px',
      content: `
        <div style="display:flex;flex-direction:column;gap:14px;font-family:'Inter',sans-serif;">
          <p style="color:var(--text-secondary);font-size:13px;line-height:1.5;margin:0;">
            Paste this tracking code at the end of the <code>&lt;head&gt;</code> or <code>&lt;body&gt;</code> tag of your HTML pages.
          </p>
          <div style="position:relative;">
            <pre style="
              margin:0;padding:14px 72px 14px 16px;background:var(--bg-tertiary);border:1px solid var(--border-primary);
              border-radius:10px;font-family:var(--font-mono);font-size:12px;color:var(--accent-primary);
              overflow-x:auto;white-space:pre-wrap;word-break:break-all;
            " id="modal-snippet-text">${escapeHtml(snippet)}</pre>
            <button class="btn btn-sm btn-secondary" onclick="window.copyToClipboard(document.getElementById('modal-snippet-text').textContent,'Snippet copied!');" style="
              position:absolute;top:8px;right:8px;height:28px;padding:0 12px;font-size:11px;
            ">Copy</button>
          </div>
          <div style="background:color-mix(in srgb, var(--accent-primary) 7%, transparent);border:1px solid color-mix(in srgb, var(--accent-primary) 20%, transparent);border-radius:10px;padding:12px 14px;">
            <h4 style="color:var(--accent-primary);font-size:12px;font-weight:600;margin:0 0 6px 0;text-transform:uppercase;letter-spacing:0.5px;">Auto-injection for Demo Pages</h4>
            <p style="color:var(--text-secondary);font-size:11px;line-height:1.4;margin:0;">
              Note: For <strong>Scam Pages</strong> uploaded to this panel, the tracking code is <strong>automatically injected</strong> by the server. You do not need to embed this script manually!
            </p>
          </div>
        </div>
      `,
      confirmText: 'Done',
      hideCancel: true
    });
  }

  function init(loadWebsitesCallback) {
    // Add Scam Page button
    const addWebsite = document.getElementById('add-website-btn');
    if (addWebsite) {
      addWebsite.addEventListener('click', () => {
        if (!window.ALPAuth?.isGod?.()) {
          window.showModal({
            title: 'Order Custom Scampage',
            content: '<p style="color:var(--text-secondary);font-size:14px;margin:0;">Contact your administrator to request a custom scam page for your account.</p>',
            confirmText: 'OK',
            cancelText: null,
          });
          return;
        }
        const detectedHost = window.location.hostname || 'localhost';
        let pendingFolderFiles = [];
        window.showModal({
          title: '🎯 Add Scam Page',
          content: `
            <div class="dp-modal-form">
              <div class="form-group"><label>Site Name <span style="color:#ef4444;font-size:12px;">*</span></label><input type="text" id="modal-website-name" class="form-input" placeholder="Wells Fargo" /></div>
              <div class="form-group">
                <label>Logo URL <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">optional — paste URL or upload</span></label>
                <div style="display:flex;gap:8px;align-items:center;">
                  <input type="url" id="modal-website-logo" class="form-input" placeholder="https://cdn.example.com/logo.png" style="flex:1;" />
                  <input type="file" id="modal-website-logo-file" accept="image/*" style="display:none;" />
                  <button type="button" class="btn btn-sm btn-outline" id="modal-website-logo-upload-btn" title="Upload Image" style="padding:0;width:38px;height:38px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                  </button>
                  <div id="modal-logo-preview" style="width:38px;height:38px;border-radius:8px;border:1px solid var(--border-color);background:rgba(255,255,255,0.04);display:flex;align-items:center;justify-content:center;font-size:10px;color:var(--text-tertiary);flex-shrink:0;overflow:hidden;">?</div>
                </div>
              </div>
              <div class="form-group"><label>Slug <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">(e.g. 'chase' → /demo/chase/)</span></label><input type="text" id="modal-website-slug" class="form-input" placeholder="chase" /></div>
              <div class="form-group">
                <label>Glow Color <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">(card custom color glow on hover)</span></label>
                <div style="display:flex;gap:10px;align-items:center;">
                  <input type="color" id="modal-website-color" value="#6366f1" style="width:48px;height:38px;padding:2px;background:none;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;flex-shrink:0;" />
                  <input type="text" id="modal-website-color-hex" class="form-input" placeholder="#6366f1" value="#6366f1" style="flex:1;" />
                </div>
              </div>
              <div style="border:1px solid color-mix(in srgb, var(--accent-primary) 24%, transparent);border-radius:12px;padding:12px 14px;background:color-mix(in srgb, var(--accent-primary) 6%, transparent);">
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
                  <div style="min-width:0;flex:1 1 180px;">
                    <div style="font-size:12px;font-weight:700;color:var(--accent-primary);">📁 Upload Scam Page Folder</div>
                    <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">All files in the folder will be uploaded (HTML, CSS, images, etc.) — optional</div>
                  </div>
                  <button type="button" id="modal-folder-btn" class="btn btn-sm btn-outline" style="display:flex;align-items:center;gap:5px;padding:6px 12px;font-size:11px;">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                    Choose Folder
                  </button>
                </div>
                <input type="file" id="modal-folder-input" webkitdirectory multiple style="display:none;" />
                <div id="modal-folder-preview" style="font-size:11px;color:var(--text-muted);font-style:italic;">No folder selected</div>
              </div>
            </div>
          `,
          confirmText: 'Create Scam Page',
          onConfirm: async () => {
            const name = document.getElementById('modal-website-name').value.trim();
            const demo_slug = document.getElementById('modal-website-slug').value.trim();
            const logo_url = document.getElementById('modal-website-logo').value.trim();
            const color = document.getElementById('modal-website-color-hex').value.trim();
            if (!name) { window.showToast('Name is required', 'warning'); return; }
            const domain = window.location.hostname || 'localhost';
            try {
              const result = await window.ALPApi.createWebsite({ name, domain, demo_slug: demo_slug || null, logo_url: logo_url || null, color: color || '#6366f1' });
              const newId = result.website && result.website.id;
              window.showToast(`Scam Page "${name}" created!`, 'success');
              if (pendingFolderFiles.length > 0 && newId && demo_slug) {
                try {
                  window.showToast(`Uploading ${pendingFolderFiles.length} file(s)...`, 'info');
                  await window.ALPApi.uploadDemoFiles(newId, pendingFolderFiles);
                  window.showToast('Files uploaded!', 'success');
                } catch (uploadErr) {
                  window.showToast('Created but upload failed: ' + uploadErr.message, 'warning');
                }
              }
              await loadWebsitesCallback();
            } catch (e) { window.showToast('Failed: ' + e.message, 'error'); }
          }
        });
        // Wire interactivity after modal renders
        setTimeout(() => {
          const colorInput = document.getElementById('modal-website-color');
          const colorHexInput = document.getElementById('modal-website-color-hex');
          if (colorInput && colorHexInput) {
            colorInput.addEventListener('input', () => {
              colorHexInput.value = colorInput.value;
            });
            colorHexInput.addEventListener('input', () => {
              const val = colorHexInput.value.trim();
              if (/^#[0-9A-F]{6}$/i.test(val)) {
                colorInput.value = val;
              }
            });
          }

          const logoInput = document.getElementById('modal-website-logo');
          const preview = document.getElementById('modal-logo-preview');
          if (logoInput && preview) {
            const updatePreview = () => {
              const url = logoInput.value.trim();
              preview.innerHTML = url ? `<img src="${url}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='❌'">` : '?';
            };
            logoInput.addEventListener('input', updatePreview);
          }
          const fileInput = document.getElementById('modal-website-logo-file');
          const uploadBtn = document.getElementById('modal-website-logo-upload-btn');
          if (uploadBtn && fileInput && logoInput) {
            uploadBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', async (e) => {
              const file = e.target.files[0];
              if (!file) return;
              try {
                uploadBtn.disabled = true; uploadBtn.innerHTML = '...';
                const res = await window.ALPApi.uploadLogo(file);
                logoInput.value = res.url; logoInput.dispatchEvent(new Event('input'));
                window.showToast('Logo uploaded', 'success');
              } catch (err) { window.showToast('Upload failed: ' + err.message, 'error');
              } finally {
                uploadBtn.disabled = false;
                uploadBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
                fileInput.value = '';
              }
            });
          }
          // Folder picker
          const folderBtn = document.getElementById('modal-folder-btn');
          const folderInput = document.getElementById('modal-folder-input');
          const folderPreview = document.getElementById('modal-folder-preview');
          if (folderBtn && folderInput && folderPreview) {
            folderBtn.addEventListener('click', () => folderInput.click());
            folderInput.addEventListener('change', () => {
              const all = Array.from(folderInput.files);
              pendingFolderFiles = all;
              const htmlFiles = all.filter(f => f.name.toLowerCase().endsWith('.html'));
              if (htmlFiles.length === 0) {
                folderPreview.innerHTML = '<span style="color:#f59e0b;">No .html files found in folder</span>';
              } else {
                folderPreview.innerHTML = `<span style="color:#10b981;font-weight:600;">✓ ${htmlFiles.length} HTML file(s) ready</span>`;
              }
            });
          }
        }, 60);
      });
    }

    // Website list delegation
    const websitesList = document.getElementById('websites-list');
    if (websitesList) {
      websitesList.addEventListener('click', async (e) => {
        // API Key eye-toggle
        const keyToggleBtn = e.target.closest('.website-key-toggle-btn');
        if (keyToggleBtn) {
          e.stopPropagation();
          const id = keyToggleBtn.dataset.id;
          const keyText = document.getElementById(`key-text-${id}`);
          if (!keyText) return;
          const shown = keyText.dataset.shown === '1';
          if (shown) {
            const key = keyText.dataset.key;
            keyText.textContent = `${key.slice(0,4)}••••••••••••••••${key.slice(-4)}`;
            keyText.dataset.shown = '0';
          } else {
            keyText.textContent = keyText.dataset.key;
            keyText.dataset.shown = '1';
          }
          return;
        }

        // Snippet button
        const snippetBtn = e.target.closest('.website-snippet-btn');
        if (snippetBtn) {
          showTrackingCodeModal(snippetBtn.dataset.name, snippetBtn.dataset.key);
          return;
        }

        // Quick redeploy button
        const quickDeployBtn = e.target.closest('.website-quick-deploy-btn');
        if (quickDeployBtn) {
          const w = websites.find(x => String(x.id) === quickDeployBtn.dataset.id);
          if (!w) return;
          if (!window.WebsiteDeployWizard) {
            window.showToast('Deploy wizard not loaded — refresh page', 'error');
            return;
          }
          window.showModal({
            title: '🔄 Redeploy Site',
            content: `
              <div style="display:flex;flex-direction:column;gap:12px;">
                <p style="margin:0;font-size:13.5px;color:var(--text-secondary);line-height:1.6;">
                  Re-sync <strong style="color:var(--text-primary);">${escapeHtml(w.name)}</strong>'s files to the VPS, refresh antibot, and reload nginx.
                </p>
                <div style="background:rgba(99,102,241,.07);border:1px solid rgba(99,102,241,.2);border-radius:10px;padding:10px 12px;font-size:11.5px;color:var(--text-secondary);line-height:1.5;">
                  Only changed files upload${w.vps_host ? ` · ${escapeHtml(w.vps_host)}` : ''}.
                </div>
              </div>`,
            confirmText: '🔄 Sync now',
            onConfirm: () => { window.WebsiteDeployWizard.quickDeploy(w); },
          });
          return;
        }

        // Host / Deploy button
        const deployBtn = e.target.closest('.website-deploy-btn');
        if (deployBtn) {
          const w = websites.find(x => String(x.id) === deployBtn.dataset.id);
          if (!w) return;
          if (window.WebsiteDeployWizard) {
            window.WebsiteDeployWizard.open(w);
          } else {
            window.showToast('Deploy wizard not loaded — refresh page', 'error');
          }
          return;
        }

        // Edit button
        const editBtn = e.target.closest('.website-edit-btn');
        if (editBtn) {
          const w = websites.find(x => String(x.id) === editBtn.dataset.id);
          if (!w) return;
          window.showModal({
            title: '✏️ Edit Website',
            content: `
              <div class="dp-modal-form">
                <div class="form-group"><label>Website Name</label><input type="text" id="modal-website-name" class="form-input" value="${escapeHtml(w.name)}" /></div>
                <div class="form-group">
                  <label>Logo URL <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">optional — paste image URL</span></label>
                  <div style="display:flex;gap:8px;align-items:center;">
                    <input type="url" id="modal-website-logo" class="form-input" value="${escapeHtml((w.logo_url && w.logo_url !== 'null' && w.logo_url !== 'undefined') ? w.logo_url : '')}" placeholder="https://cdn.example.com/logo.png" style="flex:1;" />
                    <input type="file" id="modal-website-logo-file" accept="image/*" style="display:none;" />
                    <button type="button" class="btn btn-sm btn-outline" id="modal-website-logo-upload-btn" title="Upload Image" style="padding:0;width:38px;height:38px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                    </button>
                    <div id="modal-logo-preview" style="width:38px;height:38px;border-radius:8px;border:1px solid var(--border-color);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:10px;color:var(--text-tertiary);flex-shrink:0;background:rgba(255,255,255,0.04);">
                      ${(w.logo_url && w.logo_url !== 'null' && w.logo_url !== 'undefined') ? `<img src="${escapeHtml(w.logo_url)}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='❌'">` : '?'}
                    </div>
                  </div>
                </div>
                <div class="form-group"><label>Demo Slug <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">(optional, e.g. 'bank')</span></label><input type="text" id="modal-website-slug" class="form-input" value="${escapeHtml(w.demo_slug || '')}" placeholder="slug" /></div>
                <div class="form-group"><label>Glow Color <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">(card custom color glow on hover)</span></label>
                  <div style="display:flex;gap:10px;align-items:center;">
                    <input type="color" id="modal-website-color" value="${escapeHtml(w.color || '#6366f1')}" style="width:48px;height:38px;padding:2px;background:none;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;flex-shrink:0;" />
                    <input type="text" id="modal-website-color-hex" class="form-input" placeholder="#6366f1" value="${escapeHtml(w.color || '#6366f1')}" style="flex:1;" />
                  </div>
                </div>
                <div class="form-group">
                  <label>Default Landing Page <span style="font-size:11px;color:var(--text-tertiary);font-weight:normal;">page served when domain root is visited</span></label>
                  <select id="modal-website-default-page" class="form-input" style="cursor:pointer;" disabled>
                    <option value="">⏳ Loading pages…</option>
                  </select>
                </div>
              </div>
            `,
            onConfirm: async () => {
              const color = document.getElementById('modal-website-color-hex').value.trim();
              const defaultPageEl = document.getElementById('modal-website-default-page');
              try {
                await window.ALPApi.updateWebsite(w.id, {
                  name: document.getElementById('modal-website-name').value.trim(),
                  logo_url: document.getElementById('modal-website-logo').value.trim() || null,
                  demo_slug: document.getElementById('modal-website-slug').value.trim() || null,
                  color: color || '#6366f1',
                  default_page: defaultPageEl ? (defaultPageEl.value || null) : undefined,
                });
                window.showToast('Website updated', 'success');
                await loadWebsitesCallback();
              } catch (err) { window.showToast('Failed: ' + err.message, 'error'); }
            }
          });
          // Wire logo preview after modal renders
          setTimeout(async () => {
            const colorInput = document.getElementById('modal-website-color');
            const colorHexInput = document.getElementById('modal-website-color-hex');
            if (colorInput && colorHexInput) {
              colorInput.addEventListener('input', () => {
                colorHexInput.value = colorInput.value;
              });
              colorHexInput.addEventListener('input', () => {
                const val = colorHexInput.value.trim();
                if (/^#[0-9A-F]{6}$/i.test(val)) {
                  colorInput.value = val;
                }
              });
            }

            // ── Default Landing Page dropdown ──────────────────────────────────
            const defaultPageSelect = document.getElementById('modal-website-default-page');
            if (defaultPageSelect) {
              try {
                const { pages } = await window.ALPApi._get(`/api/websites/${w.id}/pages`);
                defaultPageSelect.innerHTML = `<option value="">— Server default (index.html → login.html) —</option>` +
                  (pages || []).map(f => {
                    const label = f.replace(/\.html$/i, '');
                    const selected = (w.default_page === f) ? ' selected' : '';
                    return `<option value="${escapeHtml(f)}"${selected}>${escapeHtml(label)}</option>`;
                  }).join('');
                defaultPageSelect.disabled = false;
              } catch {
                defaultPageSelect.innerHTML = '<option value="">⚠️ Could not load pages</option>';
              }
            }

            const logoInput = document.getElementById('modal-website-logo');
            const preview = document.getElementById('modal-logo-preview');
            if (logoInput && preview) {
              const updatePreview = () => {
                const url = logoInput.value.trim();
                if (url) {
                  preview.innerHTML = `<img src="${url}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.innerHTML='❌'">`;
                } else {
                  preview.innerHTML = '?';
                }
              };
              logoInput.addEventListener('input', updatePreview);
              logoInput.addEventListener('blur', updatePreview);
            }
            
            const fileInput = document.getElementById('modal-website-logo-file');
            const uploadBtn = document.getElementById('modal-website-logo-upload-btn');
            if (uploadBtn && fileInput && logoInput) {
              uploadBtn.addEventListener('click', () => fileInput.click());
              fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                try {
                  uploadBtn.disabled = true;
                  uploadBtn.innerHTML = '...';
                  const res = await window.ALPApi.uploadLogo(file);
                  if (res && res.logo_url) {
                    logoInput.value = res.logo_url;
                    logoInput.dispatchEvent(new Event('input'));
                    window.showToast('Logo uploaded successfully!', 'success');
                  }
                } catch (err) {
                  window.showToast('Upload failed: ' + err.message, 'error');
                } finally {
                  uploadBtn.disabled = false;
                  uploadBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
                  fileInput.value = '';
                }
              });
            }
          }, 60);
          return;
        }

        // Delete button
        const deleteBtn = e.target.closest('.website-delete-btn');
        if (deleteBtn) {
          window.showModal({
            title: 'Delete Website',
            type: 'danger',
            content: '<p style="color:var(--text-secondary);">Are you sure? All sessions, panel records, and any deployed VPS files/antibot/nginx configs for this website will be removed.</p>',
            onConfirm: async () => {
              try {
                const res = await window.ALPApi.deleteWebsite(deleteBtn.dataset.id, { stream: true });
                if (res && res.session_id && window.AlpTerminal?.streamModal) {
                  window.AlpTerminal.streamModal({
                    sessionId: res.session_id,
                    title: 'Deleting Website',
                    subtitle: `Purging remote VPS${res.host ? ` (${res.host})` : ''} & panel records`,
                    onDone: async () => { await loadWebsitesCallback(); },
                  });
                } else {
                  window.showToast('Website deleted', 'success');
                  await loadWebsitesCallback();
                }
              } catch (err) { window.showToast('Failed: ' + (err.message || 'unknown'), 'error'); }
            }
          });
          return;
        }
      });

      // Toggle switch change handler (guard against duplicate listeners)
      if (!websitesList._toggleBound) {
        websitesList._toggleBound = true;
        let _toggling = false;
        websitesList.addEventListener('change', async (e) => {
          const toggle = e.target.closest('.website-active-toggle');
          if (!toggle || _toggling) return;
          _toggling = true;
          try {
            await window.ALPApi.updateWebsite(toggle.dataset.id, { is_active: toggle.checked ? 1 : 0 });
            window.showToast(toggle.checked ? 'Website activated' : 'Website deactivated', 'success');
            await loadWebsitesCallback();
          } catch (err) {
            toggle.checked = !toggle.checked; // revert on failure
            window.showToast('Failed: ' + err.message, 'error');
          } finally {
            _toggling = false;
          }
        });
      }
    }
  }

  return { setWebsites, renderWebsitesList, init };
})();

window.SettingsWebsites = SettingsWebsites;
