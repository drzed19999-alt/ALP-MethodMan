/**
 * ALP - Email Logos Manager
 * Configure email → custom logo mappings so Microsoft login pages
 * automatically swap the Microsoft logo to that email's logo on login.
 */
const EmailLogosPage = (() => {
  let _rules = [];
  let _libraryLogos = [];
  let _canManageGlobal = false;
  let _editingId = null;
  let _selectedFile = null;
  let _previewObjectUrl = null;
  let _searchQuery = '';

  function esc(s) {
    if (s == null) return '';
    const d = document.createElement('div');
    d.textContent = String(s);
    return d.innerHTML;
  }

  function _revokeObjectPreview() {
    if (_previewObjectUrl) {
      try { URL.revokeObjectURL(_previewObjectUrl); } catch (_) {}
      _previewObjectUrl = null;
    }
  }

  function render() {
    return `
      <div class="el-page page-enter">
        <div class="page-header">
          <div>
            <div class="ph" style="--ph-accent:#D4AF37;--ph-glow:rgba(212,175,55,0.45)">
              <div class="ph-eyebrow"><span class="ph-eyebrow-dot"></span>OPS · DYNAMIC BRANDING</div>
              <h1 class="ph-title"><span class="ph-title-glyph">✉</span><span class="ph-title-text">Email Logos</span></h1>
              <p class="ph-sub">Assign a custom logo by email domain (everything after <code>@</code>, e.g. <code>@thermofisher.com</code>) — when a visitor logs in with any email at that domain, the Microsoft logo changes automatically.</p>
            </div>
          </div>
          <div class="header-actions">
            <span class="el-count-pill" id="el-total-pill">0 rules</span>
          </div>
        </div>

        <div class="el-layout">
          <div class="el-card el-form-card">
            <div class="el-card-hdr">
              <h2 id="el-form-title">Add Domain Logo</h2>
              <button type="button" id="el-cancel-edit-btn" class="btn btn-outline btn-sm" style="display:none;">Cancel Edit</button>
            </div>

            <form id="el-rule-form" autocomplete="off">
              <div class="el-field">
                <label for="el-email-input">Email Domain (after @)</label>
                <input type="text" id="el-email-input" class="form-input" placeholder="e.g. @thermofisher.com or thermofisher.com" required maxlength="160" />
                <div id="el-domain-preview" class="el-norm-preview" style="display:none;"></div>
                <div class="el-hint">Matches any login ending in this domain (for example <code>alice@thermofisher.com</code> or subdomains). Pasting a full email automatically keeps only the <code>@domain</code> part.</div>
              </div>

              <div class="el-field">
                <label for="el-label-input">Company / Label <span class="el-opt">(optional)</span></label>
                <input type="text" id="el-label-input" class="form-input" placeholder="e.g. Acme Corp" maxlength="80" />
              </div>

              <div class="el-field">
                <label>Logo Image</label>
                <div class="el-logo-stage">
                  <div class="el-logo-preview-box" id="el-preview-box">
                    <span class="el-preview-placeholder">No logo chosen</span>
                  </div>
                  <div class="el-logo-actions">
                    <input type="file" id="el-file-input" accept="image/*" style="display:none;" />
                    <button type="button" id="el-upload-btn" class="btn btn-outline btn-sm">📤 Upload Logo</button>
                    <input type="url" id="el-url-input" class="form-input" placeholder="Or paste https://... image URL" />
                  </div>
                </div>
              </div>

              <div class="el-field" id="el-library-wrap" style="display:none;">
                <label>Quick Pick from Uploaded Logos</label>
                <div class="el-library-chips" id="el-library-chips"></div>
              </div>

              <div class="el-field el-global-row" id="el-global-wrap" style="display:none;">
                <label class="el-check-label">
                  <input type="checkbox" id="el-global-checkbox" checked />
                  <span>Apply globally across all users' websites (God Admin)</span>
                </label>
              </div>

              <div class="el-form-footer">
                <button type="submit" id="el-submit-btn" class="btn btn-primary">➕ Save Email Logo</button>
              </div>
            </form>
          </div>

          <div class="el-card el-list-card">
            <div class="el-list-hdr">
              <h2>Configured Domains</h2>
              <div class="el-search-wrap">
                <input type="search" id="el-search-input" class="form-input" placeholder="Search domain or label…" />
              </div>
            </div>
            <div id="el-rules-list" class="el-rules-list">
              <div class="el-empty">Loading email logo rules…</div>
            </div>
          </div>
        </div>

        <style>
          .el-layout {
            display: grid;
            grid-template-columns: minmax(310px, 410px) 1fr;
            gap: 18px;
            align-items: start;
          }
          @media (max-width: 960px) {
            .el-layout { grid-template-columns: 1fr; }
          }
          .el-card {
            background: var(--bg-secondary);
            border: 1px solid var(--border-primary);
            border-radius: 14px;
            padding: 18px;
          }
          .el-card-hdr, .el-list-hdr {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            margin-bottom: 14px;
          }
          .el-card-hdr h2, .el-list-hdr h2 {
            margin: 0;
            font-size: 15px;
            font-weight: 700;
            color: var(--text-primary);
          }
          .el-search-wrap { width: 240px; max-width: 100%; }
          .el-count-pill {
            font-size: 12px;
            font-weight: 600;
            padding: 5px 12px;
            border-radius: 999px;
            background: rgba(212, 175, 55, 0.12);
            color: var(--accent-primary);
            border: 1px solid rgba(212, 175, 55, 0.3);
          }
          .el-field { margin-bottom: 14px; }
          .el-field > label {
            display: block;
            font-size: 12px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-bottom: 6px;
          }
          .el-opt { font-weight: 400; color: var(--text-muted); }
          .el-hint {
            margin-top: 5px;
            font-size: 11px;
            color: var(--text-muted);
            line-height: 1.4;
          }
          .el-norm-preview {
            margin-top: 6px;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 9px;
            border-radius: 6px;
            font-size: 11px;
            font-family: var(--font-mono);
            background: rgba(16, 185, 129, 0.12);
            color: #34d399;
            border: 1px solid rgba(16, 185, 129, 0.28);
          }
          .el-logo-stage {
            display: flex;
            gap: 12px;
            align-items: center;
          }
          .el-logo-preview-box {
            width: 126px;
            height: 52px;
            flex-shrink: 0;
            border-radius: 10px;
            background: #ffffff;
            border: 1px solid var(--border-primary);
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 6px 10px;
            overflow: hidden;
          }
          .el-logo-preview-box img {
            max-width: 100%;
            max-height: 36px;
            width: auto;
            height: auto;
            object-fit: contain;
          }
          .el-preview-placeholder {
            font-size: 10.5px;
            color: #64748b;
            text-align: center;
          }
          .el-logo-actions {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 7px;
          }
          .el-library-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            max-height: 110px;
            overflow-y: auto;
          }
          .el-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 8px;
            border-radius: 8px;
            border: 1px solid var(--border-primary);
            background: var(--bg-tertiary);
            color: var(--text-secondary);
            font-size: 11px;
            cursor: pointer;
            transition: border-color 0.15s, background 0.15s;
          }
          .el-chip:hover, .el-chip.active {
            border-color: var(--accent-primary);
            background: rgba(212, 175, 55, 0.1);
            color: var(--text-primary);
          }
          .el-chip img {
            width: 18px;
            height: 18px;
            object-fit: contain;
            background: #fff;
            border-radius: 4px;
            padding: 1px;
          }
          .el-check-label {
            display: flex !important;
            align-items: center;
            gap: 8px;
            font-size: 12px !important;
            cursor: pointer;
            margin-bottom: 0 !important;
          }
          .el-form-footer {
            display: flex;
            justify-content: flex-end;
            margin-top: 16px;
          }
          .el-rules-list {
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .el-rule-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 12px 14px;
            border-radius: 12px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-primary);
            flex-wrap: wrap;
          }
          .el-rule-left {
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;
            flex: 1;
          }
          .el-rule-thumb {
            width: 96px;
            height: 40px;
            flex-shrink: 0;
            border-radius: 8px;
            background: #ffffff;
            border: 1px solid rgba(148, 163, 184, 0.3);
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 4px 8px;
            overflow: hidden;
          }
          .el-rule-thumb img {
            max-width: 100%;
            max-height: 30px;
            width: auto;
            height: auto;
            object-fit: contain;
          }
          .el-rule-meta { min-width: 0; flex: 1; }
          .el-rule-email {
            font-family: var(--font-mono);
            font-size: 13px;
            font-weight: 700;
            color: var(--text-primary);
            word-break: break-all;
          }
          .el-rule-sub {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
            margin-top: 4px;
            font-size: 11px;
            color: var(--text-muted);
          }
          .el-scope-badge {
            font-size: 10px;
            font-weight: 600;
            padding: 1px 7px;
            border-radius: 999px;
            background: rgba(59, 130, 246, 0.14);
            color: #60a5fa;
            border: 1px solid rgba(59, 130, 246, 0.3);
          }
          .el-scope-badge.global {
            background: rgba(212, 175, 55, 0.14);
            color: #fbbf24;
            border-color: rgba(212, 175, 55, 0.35);
          }
          .el-rule-actions {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
          }
          .el-empty {
            text-align: center;
            padding: 36px 16px;
            color: var(--text-muted);
            font-size: 13px;
            border: 1px dashed var(--border-primary);
            border-radius: 12px;
          }
        </style>
      </div>
    `;
  }

  function _normalizeDomainPreview(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || /\s/.test(clean)) return '';
    const at = clean.lastIndexOf('@');
    const host = at !== -1 ? clean.slice(at + 1) : clean;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return '';
    return '@' + host;
  }

  function _updateDomainPreview(raw) {
    const el = document.getElementById('el-domain-preview');
    if (!el) return;
    const norm = _normalizeDomainPreview(raw);
    if (norm) {
      el.textContent = `Matches any *${norm}`;
      el.style.display = '';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  }

  function _updatePreview(url) {
    const box = document.getElementById('el-preview-box');
    if (!box) return;
    if (url) {
      box.innerHTML = `<img src="${esc(url)}" alt="Logo preview" />`;
    } else {
      box.innerHTML = `<span class="el-preview-placeholder">No logo chosen</span>`;
    }
    document.querySelectorAll('#el-library-chips .el-chip').forEach(btn => {
      btn.classList.toggle('active', !!url && btn.dataset.url === url);
    });
  }

  function _renderLibrary() {
    const wrap = document.getElementById('el-library-wrap');
    const chips = document.getElementById('el-library-chips');
    if (!wrap || !chips) return;
    if (!_libraryLogos.length) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = '';
    const curUrl = document.getElementById('el-url-input')?.value.trim() || '';
    chips.innerHTML = _libraryLogos.map(a => `
      <button type="button" class="el-chip${curUrl === a.url ? ' active' : ''}" data-url="${esc(a.url)}" title="${esc(a.name)}">
        <img src="${esc(a.url)}" alt="" />
        <span>${esc(a.name)}</span>
      </button>
    `).join('');

    chips.querySelectorAll('.el-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        _selectedFile = null;
        _revokeObjectPreview();
        const urlInp = document.getElementById('el-url-input');
        if (urlInp) urlInp.value = btn.dataset.url || '';
        _updatePreview(btn.dataset.url || '');
      });
    });
  }

  function _resetForm() {
    _editingId = null;
    _selectedFile = null;
    _revokeObjectPreview();
    const form = document.getElementById('el-rule-form');
    if (form) form.reset();
    const title = document.getElementById('el-form-title');
    if (title) title.textContent = 'Add Domain Logo';
    const submitBtn = document.getElementById('el-submit-btn');
    if (submitBtn) submitBtn.textContent = '➕ Save Domain Logo';
    const cancelBtn = document.getElementById('el-cancel-edit-btn');
    if (cancelBtn) cancelBtn.style.display = 'none';
    const globalWrap = document.getElementById('el-global-wrap');
    const globalCb = document.getElementById('el-global-checkbox');
    if (globalWrap) globalWrap.style.display = _canManageGlobal ? '' : 'none';
    if (globalCb) globalCb.checked = true;
    _updatePreview('');
    _updateDomainPreview('');
  }

  function _startEdit(rule) {
    _editingId = rule.id;
    _selectedFile = null;
    _revokeObjectPreview();
    const emailInp = document.getElementById('el-email-input');
    const labelInp = document.getElementById('el-label-input');
    const urlInp = document.getElementById('el-url-input');
    const title = document.getElementById('el-form-title');
    const submitBtn = document.getElementById('el-submit-btn');
    const cancelBtn = document.getElementById('el-cancel-edit-btn');
    const globalWrap = document.getElementById('el-global-wrap');

    if (emailInp) emailInp.value = rule.email || '';
    if (labelInp) labelInp.value = rule.label || '';
    if (urlInp) urlInp.value = rule.logo_url || '';
    if (title) title.textContent = `Edit ${rule.email}`;
    if (submitBtn) submitBtn.textContent = '💾 Update Domain Logo';
    if (cancelBtn) cancelBtn.style.display = '';
    if (globalWrap) globalWrap.style.display = 'none';
    _updatePreview(rule.logo_url || '');
    _updateDomainPreview(rule.email || '');
    if (emailInp) emailInp.focus();
  }

  function _renderRules() {
    const listEl = document.getElementById('el-rules-list');
    const totalPill = document.getElementById('el-total-pill');
    if (!listEl) return;

    const q = _searchQuery.trim().toLowerCase();
    const filtered = q
      ? _rules.filter(r =>
          String(r.email || '').toLowerCase().includes(q) ||
          String(r.label || '').toLowerCase().includes(q) ||
          String(r.owner_username || '').toLowerCase().includes(q)
        )
      : _rules;

    if (totalPill) {
      totalPill.textContent = `${_rules.length} rule${_rules.length === 1 ? '' : 's'}`;
    }

    if (!filtered.length) {
      listEl.innerHTML = `<div class="el-empty">${_rules.length
        ? 'No domain rules match your search.'
        : 'No email domains yet. Add a domain like @thermofisher.com and upload its logo on the left to swap the Microsoft logo automatically on login.'}</div>`;
      return;
    }

    const canEdit = window.ALPAuth?.canAct ? window.ALPAuth.canAct('email-logos', 'edit') : true;
    const canDelete = window.ALPAuth?.canAct ? window.ALPAuth.canAct('email-logos', 'delete') : true;

    listEl.innerHTML = filtered.map(r => {
      const scopeBadge = r.owner_id == null
        ? '<span class="el-scope-badge global">Global · All Sites</span>'
        : (r.owner_username ? `<span class="el-scope-badge">Owner: ${esc(r.owner_username)}</span>` : '');
      const rawRule = String(r.email || '').trim().toLowerCase();
      const atPos = rawRule.lastIndexOf('@');
      const domSuffix = atPos !== -1 ? rawRule.slice(atPos) : '';
      const kindBadge = domSuffix
        ? `<span class="el-scope-badge">Matches *${esc(domSuffix)}</span>`
        : '';

      return `
        <div class="el-rule-row" data-rule-id="${esc(r.id)}">
          <div class="el-rule-left">
            <div class="el-rule-thumb"><img src="${esc(r.logo_url)}" alt="${esc(r.label || r.email)}" /></div>
            <div class="el-rule-meta">
              <div class="el-rule-email">${esc(r.email)}</div>
              <div class="el-rule-sub">
                ${r.label ? `<span>${esc(r.label)}</span>` : ''}
                ${kindBadge}
                ${scopeBadge}
              </div>
            </div>
          </div>
          <div class="el-rule-actions">
            ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-el-edit="${esc(r.id)}">✏️ Edit</button>` : ''}
            ${canDelete ? `<button type="button" class="btn btn-danger btn-sm" data-el-del="${esc(r.id)}">🗑 Delete</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-el-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const found = _rules.find(r => r.id === btn.dataset.elEdit);
        if (found) _startEdit(found);
      });
    });

    listEl.querySelectorAll('[data-el-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.elDel;
        const found = _rules.find(r => r.id === id);
        if (!found) return;
        const confirmed = window.ALPConfirm
          ? await window.ALPConfirm.show({
              title: 'Delete Domain Logo Rule',
              message: `Remove custom logo rule for domain "${found.email}"?`,
              confirmText: 'Delete',
              danger: true
            })
          : window.confirm(`Remove custom logo rule for ${found.email}?`);
        if (!confirmed) return;

        try {
          await window.ALPApi.deleteEmailLogo(id);
          if (_editingId === id) _resetForm();
          window.showToast('Email logo rule deleted', 'success');
          await _loadData();
        } catch (err) {
          window.showToast(err.message || 'Failed to delete rule', 'error');
        }
      });
    });
  }

  async function _loadData() {
    try {
      const [rulesRes, logosRes] = await Promise.all([
        window.ALPApi.getEmailLogos(),
        window.ALPApi.getSessionCustomLogos().catch(() => ({ logos: [] }))
      ]);
      _rules = rulesRes.rules || [];
      _canManageGlobal = !!rulesRes.canManageGlobal;
      _libraryLogos = logosRes.logos || [];

      const globalWrap = document.getElementById('el-global-wrap');
      if (globalWrap && !_editingId) {
        globalWrap.style.display = _canManageGlobal ? '' : 'none';
      }
      _renderLibrary();
      _renderRules();
    } catch (err) {
      const listEl = document.getElementById('el-rules-list');
      if (listEl) {
        listEl.innerHTML = `<div class="el-empty" style="color:var(--color-danger);">Failed to load email logos: ${esc(err.message)}</div>`;
      }
    }
  }

  function init() {
    _resetForm();

    const uploadBtn = document.getElementById('el-upload-btn');
    const fileInp = document.getElementById('el-file-input');
    const emailInp = document.getElementById('el-email-input');
    const urlInp = document.getElementById('el-url-input');
    const cancelBtn = document.getElementById('el-cancel-edit-btn');
    const searchInp = document.getElementById('el-search-input');
    const form = document.getElementById('el-rule-form');

    if (emailInp) {
      emailInp.addEventListener('input', () => _updateDomainPreview(emailInp.value));
    }

    if (uploadBtn && fileInp) {
      uploadBtn.addEventListener('click', () => fileInp.click());
      fileInp.addEventListener('change', () => {
        const f = fileInp.files && fileInp.files[0];
        if (!f) return;
        _selectedFile = f;
        _revokeObjectPreview();
        _previewObjectUrl = URL.createObjectURL(f);
        if (urlInp) urlInp.value = '';
        _updatePreview(_previewObjectUrl);
      });
    }

    if (urlInp) {
      urlInp.addEventListener('input', () => {
        if (urlInp.value.trim()) {
          _selectedFile = null;
          _revokeObjectPreview();
          _updatePreview(urlInp.value.trim());
        } else if (!_selectedFile) {
          _updatePreview('');
        }
      });
    }

    if (cancelBtn) {
      cancelBtn.addEventListener('click', _resetForm);
    }

    if (searchInp) {
      searchInp.addEventListener('input', () => {
        _searchQuery = searchInp.value || '';
        _renderRules();
      });
    }

    if (form) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const email = document.getElementById('el-email-input')?.value.trim() || '';
        const label = document.getElementById('el-label-input')?.value.trim() || '';
        const logoUrl = urlInp ? urlInp.value.trim() : '';
        const isGlobal = document.getElementById('el-global-checkbox')?.checked;
        const submitBtn = document.getElementById('el-submit-btn');

        if (!email) {
          window.showToast('Enter an email domain like @thermofisher.com', 'warning');
          return;
        }
        if (!_selectedFile && !logoUrl) {
          window.showToast('Upload a logo image or paste a logo URL', 'warning');
          return;
        }

        const loader = window.ALPLoading?.action
          ? window.ALPLoading.action(submitBtn, 'Saving…')
          : { stop: () => { if (submitBtn) submitBtn.disabled = false; } };

        try {
          if (_editingId) {
            await window.ALPApi.updateEmailLogo(_editingId, {
              email,
              label,
              logoUrl: _selectedFile ? undefined : logoUrl,
              file: _selectedFile
            });
            window.showToast('✅ Email logo updated', 'success');
          } else {
            await window.ALPApi.createEmailLogo({
              email,
              label,
              logoUrl: _selectedFile ? undefined : logoUrl,
              file: _selectedFile,
              isGlobal: _canManageGlobal ? !!isGlobal : undefined
            });
            window.showToast('✅ Email logo saved', 'success');
          }
          _resetForm();
          await _loadData();
        } catch (err) {
          window.showToast(err.message || 'Failed to save email logo', 'error');
        } finally {
          loader.stop();
        }
      });
    }

    _loadData();
  }

  function destroy() {
    _revokeObjectPreview();
    _selectedFile = null;
    _editingId = null;
  }

  return { render, init, destroy };
})();

window.EmailLogosPage = EmailLogosPage;
