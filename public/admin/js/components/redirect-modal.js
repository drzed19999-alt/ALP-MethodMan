/**
 * ALP - Session Redirect Modal
 * Context-aware page ranking, inline search, flow grouping, and send history.
 */
const SessionRedirectModal = (() => {
  const HIST_LIMIT = 3;

  function histKey(sid) { return `alp_rh_${sid}`; }
  function getHistory(sid) {
    try { return JSON.parse(sessionStorage.getItem(histKey(sid)) || '[]'); } catch { return []; }
  }
  function pushHistory(sid, entry) {
    const h = getHistory(sid).filter(x => x.url !== entry.url);
    h.unshift(entry);
    try { sessionStorage.setItem(histKey(sid), JSON.stringify(h.slice(0, HIST_LIMIT))); } catch {}
  }

  const getBrand = (url) => {
    const m = String(url).match(/\/demo\/([^/]+)\//);
    return m ? m[1].toLowerCase() : '';
  };
  const BRAND_LABELS = { microsoft: 'Microsoft', salesforce: 'Salesforce' };
  const brandLabel = (b) => BRAND_LABELS[b] || (b ? b.charAt(0).toUpperCase() + b.slice(1) : 'Other');

  async function show(sessionId) {
    const hideLoadingCbHtml = (window.AlpCheckbox && window.AlpCheckbox.render)
      ? window.AlpCheckbox.render({ id: 'modal-hide-loading-pages', label: 'Hide loading pages', checked: true, size: 'sm', title: 'Hide loading / hold transition screens from quick redirect buttons' })
      : `<label class="alp-checkbox alp-checkbox--sm"><input type="checkbox" id="modal-hide-loading-pages" class="alp-checkbox-input" checked /><span class="alp-checkbox-box" aria-hidden="true"><svg class="alp-checkbox-tick" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="2.5 7.3 5.8 10.5 11.6 3.7"/></svg></span><span class="alp-checkbox-label">Hide loading pages</span></label>`;

    window.showModal({
      title: '↗ Redirect Session',
      content: `
        <div class="redirect-modal-content">
          <div id="redirect-context-banner" class="redirect-context-banner" style="display:none;"></div>
          <div id="redirect-recent-section" class="redirect-recent-section" style="display:none;">
            <div class="redirect-pages-label">Recent</div>
            <div id="redirect-recent-chips" class="redirect-recent-chips"></div>
            <div class="redirect-divider" style="margin:10px 0 0;"></div>
          </div>
          <div class="redirect-pages-section">
            <div class="redirect-pages-hdr">
              <div class="redirect-pages-label">Quick Redirect Pages</div>
              ${hideLoadingCbHtml}
            </div>
            <input type="text" id="redirect-search" class="redirect-search-input" placeholder="Search pages…" autocomplete="off" />
            <div class="redirect-pages-grid" id="redirect-pages-grid">
              <div style="grid-column:1 / -1;text-align:center;padding:18px;color:var(--text-muted);font-size:12px;">Loading pages…</div>
            </div>
          </div>
          <div class="redirect-divider"></div>
          <div class="redirect-custom-section">
            <div class="redirect-pages-label">Custom URL</div>
            <div style="display:flex;gap:8px;">
              <input type="url" id="modal-redirect-url" placeholder="https://example.com" class="redirect-custom-input" />
              <button id="modal-redirect-send" class="redirect-send-btn">Send</button>
            </div>
          </div>
        </div>
      `,
      hideButtons: true,
      onConfirm: () => {}
    });

    // Shared confirm-and-send helper
    const confirmAndSend = (url, name, isError = false) => {
      window.showModal({
        title: isError ? '⚠️ Confirm Error Redirect' : '⚠️ Confirm Redirect',
        content: `<p style="color:var(--text-secondary);font-size:14px;">Are you sure you want to redirect this session to:</p>
          <div style="background:${isError ? 'rgba(239,68,68,0.10)' : 'var(--bg-tertiary)'};border:1px solid ${isError ? 'rgba(239,68,68,0.35)' : 'var(--border-primary)'};border-radius:10px;padding:12px 16px;margin-top:10px;">
            <div style="font-weight:600;color:${isError ? '#fca5a5' : 'var(--text-primary)'};font-size:14px;margin-bottom:4px;">${SessionTemplates.escapeHtml(name)}</div>
            <div style="font-family:var(--font-mono);font-size:12px;color:${isError ? '#f87171' : 'var(--accent-primary)'};word-break:break-all;">${SessionTemplates.escapeHtml(url)}</div>
          </div>`,
        onConfirm: async () => {
          try {
            await window.ALPApi.redirectSession(sessionId, url);
            pushHistory(sessionId, { url, name });
            window.showToast(`✅ Redirected to ${url}`, 'success');
          } catch (err) {
            window.showToast(`Redirect failed: ${err.message || 'Unknown error'}`, 'error');
          }
        }
      });
    };

    // Render recent chips (reads sessionStorage)
    const renderRecent = () => {
      const hist = getHistory(sessionId);
      const section = document.getElementById('redirect-recent-section');
      const chips = document.getElementById('redirect-recent-chips');
      if (!section || !chips) return;
      if (hist.length === 0) { section.style.display = 'none'; return; }
      chips.innerHTML = hist.map(h =>
        `<button class="redirect-recent-chip" data-url="${SessionTemplates.escapeHtml(h.url)}" data-name="${SessionTemplates.escapeHtml(h.name)}" title="${SessionTemplates.escapeHtml(h.url)}">
          <span class="redirect-recent-chip-name">${SessionTemplates.escapeHtml(h.name)}</span>
          <span class="redirect-recent-chip-url">${SessionTemplates.escapeHtml(h.url)}</span>
        </button>`
      ).join('');
      section.style.display = '';
      chips.querySelectorAll('.redirect-recent-chip').forEach(btn => {
        btn.addEventListener('click', () => confirmAndSend(btn.dataset.url, btn.dataset.name, false));
      });
    };

    // Wire up custom URL send + initial recent render
    setTimeout(() => {
      const sendBtn = document.getElementById('modal-redirect-send');
      const urlInput = document.getElementById('modal-redirect-url');
      if (sendBtn && urlInput) {
        const doSend = () => {
          const url = urlInput.value.trim();
          if (!url) { window.showToast('Enter a target URL', 'warning'); return; }
          confirmAndSend(url, url, false);
        };
        sendBtn.addEventListener('click', doSend);
        urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSend(); });
      }
      renderRecent();
    }, 50);

    // ── Load data ──────────────────────────────────────────────────────
    let suggestedUrl = null;
    let previousPageLabel = null;
    let lastPageBrand = '';

    try {
      const sessionData = await window.ALPApi.getSession(sessionId);
      const s = sessionData.session || sessionData;
      const pageViews = sessionData.page_views || sessionData.pageViews || [];

      const pagesRes = await window.ALPApi.getDemoPages(s.website_id || null);

      let websiteSlug = '';
      try {
        const wsRes = await window.ALPApi.getWebsites();
        const wsList = wsRes.websites || wsRes || [];
        const ws = wsList.find(w => w.id === s.website_id);
        if (ws) websiteSlug = ws.demo_slug || '';
      } catch {}

      const cleanPath = (url) => (url || '').split('?')[0].replace(/\/$/, '').toLowerCase();
      const isLoadingPage = SessionTemplates.isLoadingPage;

      let prevView = null;
      for (let i = pageViews.length - 1; i >= 0; i--) {
        if (!isLoadingPage(pageViews[i].page_url)) { prevView = pageViews[i]; break; }
      }
      if (prevView) {
        previousPageLabel = prevView.page_title || prevView.page_url;
        lastPageBrand = getBrand(prevView.page_url);
      }

      let funnelData = null;
      if (s.website_id) {
        try { funnelData = await window.ALPApi.getFunnel(s.website_id); } catch {}
      }

      if (funnelData && funnelData.funnel && funnelData.funnel.steps) {
        const steps = funnelData.funnel.steps;
        let metadata = {};
        try {
          const raw = s.metadata;
          if (raw && typeof raw === 'object') metadata = raw;
          else if (typeof raw === 'string' && raw.trim()) metadata = JSON.parse(raw);
        } catch {}

        let currentIdx = -1;
        if (Object.prototype.hasOwnProperty.call(metadata, 'currentStepIndex')) {
          currentIdx = parseInt(metadata.currentStepIndex, 10);
        } else if (prevView) {
          const prevPath = cleanPath(prevView.page_url);
          currentIdx = steps.findIndex(step => cleanPath(step.url) === prevPath);
        }

        if (currentIdx >= 0) {
          let nextIdx = currentIdx + 1;
          while (nextIdx < steps.length) {
            if (isLoadingPage(steps[nextIdx].url)) nextIdx++;
            else break;
          }
          if (nextIdx < steps.length) suggestedUrl = cleanPath(steps[nextIdx].url);
        }
      }

      // ── Context banner ─────────────────────────────────────────────
      const banner = document.getElementById('redirect-context-banner');
      const currentPage = cleanPath(s.current_page || '');
      const isHolding = s.is_active && isLoadingPage(currentPage, s.current_page_type);

      if (banner && (previousPageLabel || isHolding)) {
        let bannerHtml = '';
        if (isHolding) bannerHtml += `<div class="rctx-row rctx-holding"><span class="rctx-icon">⏳</span><span class="rctx-text"><strong>Visitor is waiting</strong> on the loading screen</span></div>`;
        if (previousPageLabel) bannerHtml += `<div class="rctx-row rctx-prev"><span class="rctx-icon">📍</span><span class="rctx-text">Last page: <strong>${SessionTemplates.escapeHtml(previousPageLabel)}</strong></span></div>`;
        if (suggestedUrl) bannerHtml += `<div class="rctx-row rctx-suggest"><span class="rctx-icon">✨</span><span class="rctx-text">Suggested next step: <strong>${SessionTemplates.escapeHtml(suggestedUrl)}</strong></span></div>`;
        banner.innerHTML = bannerHtml;
        banner.style.display = 'flex';
      }

      // ── Page data setup ────────────────────────────────────────────
      const pages = pagesRes.pages || pagesRes || [];
      const grid = document.getElementById('redirect-pages-grid');
      if (!grid) return;

      if (pages.length === 0) {
        grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:14px;color:var(--text-muted);font-size:12px;">No pages configured</div>`;
        return;
      }

      const iconMap = {
        general: '📄', loading: '⏳', login: '🔐', credit_card: '💳',
        otp: '📱', email_verify: '📧', authenticator: '🔑',
        id_upload: '🪪', banking: '🏦', personal_info: '👤', kyc: '🪪'
      };

      const isPageLoadingItem = (p) => {
        if (!p) return false;
        if (p.form_type === 'loading') return true;
        if (isLoadingPage(p.url || '', p.form_type)) return true;
        if (/(?:^|[\s_-])(loading|loader|waiting|holdscreen|standby)(?:[\s_-]|$)/i.test(p.name || '')) return true;
        return false;
      };

      const hideLoadingCb = document.getElementById('modal-hide-loading-pages');
      const searchInput = document.getElementById('redirect-search');

      const MICROSOFT_ERROR_PAGES = new Set([
        'approve-number', 'approve-signin', 'authenticator-code', 'enter-code', 'login',
        'okla-authenticator', 'okla-code', 'okla-login', 'okla-phone-code', 'okla-sms',
        'okta-password', 'okta-push', 'okta-verify-email', 'password', 'recovery-code',
        'salesforce-login', 'salesforce-password', 'salesforce-verify', 'verify-email'
      ]);

      const ANZ_ERROR_PAGES = new Set(['login']);

      const getPageSlugName = (url) => {
        const pathOnly = String(url || '').split('?')[0].split('/').filter(Boolean).pop() || '';
        return pathOnly.replace(/\.html?$/i, '').toLowerCase();
      };

      const supportsMicrosoftErrors = /^microsoft([-_]|$)/i.test(websiteSlug || '')
        || pages.some(p => /^\/?(?:demo\/)?microsoft\//i.test(p.url || '') || getPageSlugName(p.url) === 'approve-signin');

      const supportsAnzErrors = /^anz([-_]|$)/i.test(websiteSlug || '')
        || pages.some(p => /^\/?(?:demo\/)?anz\//i.test(p.url || ''));

      const buildNormalizedUrl = (p) => {
        let normalizedUrl = (p.url || '').replace(/^\/demo\//, '/');
        if (websiteSlug) {
          const segments = normalizedUrl.split('/').filter(Boolean);
          const pagePart = segments[segments.length - 1] || normalizedUrl;
          if (!normalizedUrl.startsWith('/demo/' + websiteSlug + '/') && !normalizedUrl.startsWith('http')) {
            normalizedUrl = '/demo/' + websiteSlug + '/' + pagePart;
          }
        }
        return normalizedUrl;
      };

      const renderPageButtons = () => {
        const hideLoading = hideLoadingCb ? hideLoadingCb.checked : true;
        const searchVal = (searchInput ? searchInput.value : '').toLowerCase().trim();
        const visiblePages = hideLoading ? pages.filter(p => !isPageLoadingItem(p)) : pages;

        if (visiblePages.length === 0) {
          const hiddenCount = pages.length;
          grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:16px;color:var(--text-muted);font-size:12px;">${hiddenCount > 0 ? `All ${hiddenCount} loading page${hiddenCount > 1 ? 's' : ''} hidden — uncheck "Hide loading pages" to show` : 'No pages configured'}</div>`;
          return;
        }

        // Build all entries (normal + error pairs)
        const allEntries = [];
        visiblePages.forEach(p => {
          const normalizedUrl = buildNormalizedUrl(p);
          const slugName = getPageSlugName(normalizedUrl);
          const supportsPageError = (supportsMicrosoftErrors && MICROSOFT_ERROR_PAGES.has(slugName))
            || (supportsAnzErrors && ANZ_ERROR_PAGES.has(slugName));
          const canShowError = supportsPageError
            && !isPageLoadingItem(p)
            && !/[?&]err=/i.test(normalizedUrl);

          allEntries.push({ p, normalizedUrl, isError: false });
          if (canShowError) {
            const sep = normalizedUrl.includes('?') ? '&' : '?';
            allEntries.push({
              p: { ...p, name: `${p.name} Error` },
              normalizedUrl: `${normalizedUrl}${sep}err=1`,
              isError: true
            });
          }
        });

        // Apply search filter
        const filtered = searchVal
          ? allEntries.filter(({ p, normalizedUrl }) =>
              (p.name || '').toLowerCase().includes(searchVal) ||
              normalizedUrl.toLowerCase().includes(searchVal))
          : allEntries;

        if (filtered.length === 0) {
          grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:16px;color:var(--text-muted);font-size:12px;">No pages match "${SessionTemplates.escapeHtml(searchVal)}"</div>`;
          return;
        }

        // Group by brand
        const groupOrder = [];
        const groups = {};
        filtered.forEach(entry => {
          const brand = getBrand(entry.normalizedUrl) || 'other';
          if (!groups[brand]) { groups[brand] = []; groupOrder.push(brand); }
          groups[brand].push(entry);
        });

        // Sort groups: lastPageBrand first, then alphabetically
        groupOrder.sort((a, b) => {
          if (a === lastPageBrand && b !== lastPageBrand) return -1;
          if (b === lastPageBrand && a !== lastPageBrand) return 1;
          return a.localeCompare(b);
        });

        // Within each group: suggested first, then normal, then errors
        for (const brand of groupOrder) {
          groups[brand].sort((a, b) => {
            const aS = !a.isError && suggestedUrl && cleanPath(a.normalizedUrl) === suggestedUrl;
            const bS = !b.isError && suggestedUrl && cleanPath(b.normalizedUrl) === suggestedUrl;
            if (aS && !bS) return -1;
            if (bS && !aS) return 1;
            if (!a.isError && b.isError) return -1;
            if (a.isError && !b.isError) return 1;
            return 0;
          });
        }

        const showHeaders = groupOrder.length > 1;

        let html = '';
        for (const brand of groupOrder) {
          if (showHeaders) {
            html += `<div class="redirect-brand-header">${SessionTemplates.escapeHtml(brandLabel(brand))}</div>`;
          }
          html += groups[brand].map(({ p, normalizedUrl, isError }) => {
            const icon = isError ? '⚠️' : (iconMap[p.form_type] || '📄');
            const pClean = cleanPath(normalizedUrl);
            const isSuggested = !isError && suggestedUrl && pClean === suggestedUrl;
            return `
              <button class="redirect-page-btn${isError ? ' is-error-btn' : ''}${isSuggested ? ' suggested' : ''}"
                data-url="${SessionTemplates.escapeHtml(normalizedUrl)}"
                data-name="${SessionTemplates.escapeHtml(p.name)}"
                data-is-error="${isError}"
                title="${SessionTemplates.escapeHtml(normalizedUrl)}">
                ${isSuggested ? '<span class="rctx-badge">✨ Next Step</span>' : ''}
                <span class="redirect-page-icon">${icon}</span>
                <span class="redirect-page-name">${SessionTemplates.escapeHtml(p.name)}</span>
                <span class="redirect-page-url">${SessionTemplates.escapeHtml(normalizedUrl)}</span>
              </button>`;
          }).join('');
        }
        grid.innerHTML = html;

        grid.querySelectorAll('.redirect-page-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            confirmAndSend(btn.dataset.url, btn.dataset.name, btn.dataset.isError === 'true');
          });
        });
      };

      if (hideLoadingCb) hideLoadingCb.addEventListener('change', renderPageButtons);
      if (searchInput) searchInput.addEventListener('input', renderPageButtons);
      renderPageButtons();

    } catch (err) {
      const grid = document.getElementById('redirect-pages-grid');
      if (grid) grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:14px;color:var(--color-danger);font-size:12px;">Failed to load pages</div>`;
    }
  }

  return { show };
})();
