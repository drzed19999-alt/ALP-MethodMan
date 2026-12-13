/**
 * ALP - Session Redirect Modal
 * Handles custom redirect prompts, quick-redirect presets, and context-aware recommendations.
 */
const SessionRedirectModal = (() => {
  async function show(sessionId) {
    const hideLoadingCbHtml = (window.AlpCheckbox && window.AlpCheckbox.render)
      ? window.AlpCheckbox.render({
          id: 'modal-hide-loading-pages',
          label: 'Hide loading pages',
          checked: true,
          size: 'sm',
          title: 'Hide loading / hold transition screens from quick redirect buttons',
        })
      : `<label class="alp-checkbox alp-checkbox--sm"><input type="checkbox" id="modal-hide-loading-pages" class="alp-checkbox-input" checked /><span class="alp-checkbox-box" aria-hidden="true"><svg class="alp-checkbox-tick" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="2.5 7.3 5.8 10.5 11.6 3.7"/></svg></span><span class="alp-checkbox-label">Hide loading pages</span></label>`;

    // Show modal immediately with loading state
    window.showModal({
      title: '↗ Redirect Session',
      content: `
        <div class="redirect-modal-content">
          <div id="redirect-context-banner" class="redirect-context-banner" style="display:none;"></div>
          <div class="redirect-pages-section">
            <div class="redirect-pages-hdr">
              <div class="redirect-pages-label">Quick Redirect Pages</div>
              ${hideLoadingCbHtml}
            </div>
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

    // Wire up the custom URL send button
    setTimeout(() => {
      const sendBtn = document.getElementById('modal-redirect-send');
      const urlInput = document.getElementById('modal-redirect-url');
      if (sendBtn && urlInput) {
        const doSend = async () => {
          const url = urlInput.value.trim();
          if (!url) { window.showToast('Enter a target URL', 'warning'); return; }
          // showModal replaces any open modal automatically — no need to close first
          const savedUrl = url;
          window.showModal({
            title: '⚠️ Confirm Redirect',
            content: `<p style="color:var(--text-secondary);font-size:14px;">Are you sure you want to redirect this session to:</p>
              <div style="background:var(--bg-tertiary);border:1px solid var(--border-primary);border-radius:10px;padding:12px 16px;margin-top:10px;font-family:var(--font-mono);font-size:13px;color:var(--accent-primary);word-break:break-all;">${SessionTemplates.escapeHtml(savedUrl)}</div>`,
            onConfirm: async () => {
              try {
                await window.ALPApi.redirectSession(sessionId, savedUrl);
                window.showToast('✅ Redirect sent!', 'success');
              } catch (err) {
                window.showToast(`Redirect failed: ${err.message || 'Unknown error'}`, 'error');
              }
            }
          });
        };
        sendBtn.addEventListener('click', doSend);
        urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSend(); });
      }
    }, 50);

    // Fetch session details first (need website_id), then fetch pages for that website only
    let sessionData = null;
    let funnelData = null;
    let suggestedUrl = null;
    let previousPageLabel = null;

    try {
      // Step 1: get session to resolve website_id
      sessionData = await window.ALPApi.getSession(sessionId);
      const s = sessionData.session || sessionData;
      const pageViews = sessionData.page_views || sessionData.pageViews || [];

      // Step 2: fetch demo pages scoped to this session's website only
      const pagesRes = await window.ALPApi.getDemoPages(s.website_id || null);

      // Step 2b: resolve website slug for building correct redirect URLs
      let websiteSlug = '';
      try {
        const wsRes = await window.ALPApi.getWebsites();
        const wsList = wsRes.websites || wsRes || [];
        const ws = wsList.find(w => w.id === s.website_id);
        if (ws) websiteSlug = ws.demo_slug || '';
      } catch {}


      // --- Compute previous page (last page before /loading) ---
      const cleanPath = (url) => (url || '').split('?')[0].replace(/\/$/, '').toLowerCase();
      const isLoadingPage = SessionTemplates.isLoadingPage;

      // Walk backwards through page_views to find last non-loading page
      let prevView = null;
      for (let i = pageViews.length - 1; i >= 0; i--) {
        if (!isLoadingPage(pageViews[i].page_url)) {
          prevView = pageViews[i];
          break;
        }
      }
      if (prevView) {
        previousPageLabel = prevView.page_title || prevView.page_url;
      }

      // --- Fetch funnel to determine suggested next step ---
      if (s.website_id) {
        try {
          funnelData = await window.ALPApi.getFunnel(s.website_id);
        } catch { /* no funnel configured – that's fine */ }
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
        if (metadata.hasOwnProperty('currentStepIndex')) {
          currentIdx = parseInt(metadata.currentStepIndex, 10);
        } else if (prevView) {
          const prevPath = cleanPath(prevView.page_url);
          currentIdx = steps.findIndex(step => cleanPath(step.url) === prevPath);
        }

        // Find the next non-loading step after currentIdx
        if (currentIdx >= 0) {
          let nextIdx = currentIdx + 1;
          while (nextIdx < steps.length) {
            if (isLoadingPage(steps[nextIdx].url)) { nextIdx++; }
            else break;
          }
          if (nextIdx < steps.length) {
            suggestedUrl = cleanPath(steps[nextIdx].url);
          }
        }
      }

      // --- Render context banner ---
      const banner = document.getElementById('redirect-context-banner');
      const currentPage = cleanPath(s.current_page || '');
      const isHolding = s.is_active && isLoadingPage(currentPage, s.current_page_type);

      if (banner && (previousPageLabel || isHolding)) {
        let bannerHtml = '';
        if (isHolding) {
          bannerHtml += `
            <div class="rctx-row rctx-holding">
              <span class="rctx-icon">⏳</span>
              <span class="rctx-text"><strong>Visitor is waiting</strong> on the loading screen</span>
            </div>`;
        }
        if (previousPageLabel) {
          bannerHtml += `
            <div class="rctx-row rctx-prev">
              <span class="rctx-icon">📍</span>
              <span class="rctx-text">Last page: <strong>${SessionTemplates.escapeHtml(previousPageLabel)}</strong></span>
            </div>`;
        }
        if (suggestedUrl) {
          bannerHtml += `
            <div class="rctx-row rctx-suggest">
              <span class="rctx-icon">✨</span>
              <span class="rctx-text">Suggested next step: <strong>${SessionTemplates.escapeHtml(suggestedUrl)}</strong></span>
            </div>`;
        }
        banner.innerHTML = bannerHtml;
        banner.style.display = 'flex';
      }

      // --- Populate page buttons grid ---
      const pages = pagesRes.pages || pagesRes || [];
      const grid = document.getElementById('redirect-pages-grid');
      if (!grid) return;

      if (pages.length === 0) {
        grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:14px;color:var(--text-muted);font-size:12px;">No pages configured</div>`;
        return;
      }

      const iconMap = {
        general: '📄',
        loading: '⏳',
        login: '🔐',
        credit_card: '💳',
        otp: '📱',
        email_verify: '📧',
        authenticator: '🔑',
        id_upload: '🪪',
        banking: '🏦',
        personal_info: '👤',
        kyc: '🪪'
      };

      const isPageLoadingItem = (p) => {
        if (!p) return false;
        if (p.form_type === 'loading') return true;
        if (isLoadingPage(p.url || '', p.form_type)) return true;
        if (/(?:^|[\s_-])(loading|loader|waiting|holdscreen|standby)(?:[\s_-]|$)/i.test(p.name || '')) return true;
        return false;
      };

      const hideLoadingCb = document.getElementById('modal-hide-loading-pages');

      const MICROSOFT_ERROR_PAGES = new Set([
        'approve-number',
        'approve-signin',
        'authenticator-code',
        'enter-code',
        'login',
        'okla-authenticator',
        'okla-code',
        'okla-login',
        'okla-phone-code',
        'okla-sms',
        'okta-password',
        'okta-push',
        'okta-verify-email',
        'password',
        'recovery-code',
        'salesforce-login',
        'salesforce-password',
        'salesforce-verify',
        'verify-email'
      ]);

      const getPageSlugName = (url) => {
        const pathOnly = String(url || '').split('?')[0].split('/').filter(Boolean).pop() || '';
        return pathOnly.replace(/\.html?$/i, '').toLowerCase();
      };

      const renderPageButtons = () => {
        const hideLoading = hideLoadingCb ? hideLoadingCb.checked : true;
        const visiblePages = hideLoading ? pages.filter(p => !isPageLoadingItem(p)) : pages;

        if (visiblePages.length === 0) {
          const hiddenCount = pages.length;
          grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:16px;color:var(--text-muted);font-size:12px;">${hiddenCount > 0 ? `All ${hiddenCount} loading page${hiddenCount > 1 ? 's' : ''} hidden — uncheck "Hide loading pages" to show` : 'No pages configured'}</div>`;
          return;
        }

        const supportsMicrosoftErrors = /^microsoft([-_]|$)/i.test(websiteSlug || '')
          || pages.some(p => /^\/?(?:demo\/)?microsoft\//i.test(p.url || '') || getPageSlugName(p.url) === 'approve-signin');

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

        const pairedEntries = [];
        const utilityEntries = [];

        visiblePages.forEach(p => {
          const normalizedUrl = buildNormalizedUrl(p);
          const slugName = getPageSlugName(normalizedUrl);
          const canShowError = supportsMicrosoftErrors
            && !isPageLoadingItem(p)
            && MICROSOFT_ERROR_PAGES.has(slugName)
            && !/[?&]err=/i.test(normalizedUrl);

          const baseItem = { p, normalizedUrl, isError: false };
          if (canShowError) {
            const sep = normalizedUrl.includes('?') ? '&' : '?';
            pairedEntries.push(baseItem);
            pairedEntries.push({
              p: { ...p, name: `${p.name} Error` },
              normalizedUrl: `${normalizedUrl}${sep}err=1`,
              isError: true
            });
          } else {
            utilityEntries.push(baseItem);
          }
        });

        const gridItems = pairedEntries.concat(utilityEntries);

        grid.innerHTML = gridItems.map(({ p, normalizedUrl, isError }) => {
          const icon = isError ? '⚠️' : (iconMap[p.form_type] || '📄');
          const pClean = cleanPath(normalizedUrl);
          const isSuggested = !isError && suggestedUrl && pClean === suggestedUrl;
          return `
            <button class="redirect-page-btn${isError ? ' is-error-btn' : ''}${isSuggested ? ' suggested' : ''}" data-url="${SessionTemplates.escapeHtml(normalizedUrl)}" title="${SessionTemplates.escapeHtml(normalizedUrl)}">
              ${isSuggested ? '<span class="rctx-badge">✨ Recommended</span>' : ''}
              <span class="redirect-page-icon">${icon}</span>
              <span class="redirect-page-name">${SessionTemplates.escapeHtml(p.name)}</span>
              <span class="redirect-page-url">${SessionTemplates.escapeHtml(normalizedUrl)}</span>
            </button>
          `;
        }).join('');

        // Wire up click handlers on page buttons
        grid.querySelectorAll('.redirect-page-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const url = btn.dataset.url;
            const pageName = btn.querySelector('.redirect-page-name')?.textContent || url;
            const isErrorRedirect = btn.classList.contains('is-error-btn');
            // showModal replaces any open modal automatically — no need to close first
            window.showModal({
              title: isErrorRedirect ? '⚠️ Confirm Error Redirect' : '⚠️ Confirm Redirect',
              content: `<p style="color:var(--text-secondary);font-size:14px;">Are you sure you want to redirect this session to:</p>
                <div style="background:${isErrorRedirect ? 'rgba(239,68,68,0.10)' : 'var(--bg-tertiary)'};border:1px solid ${isErrorRedirect ? 'rgba(239,68,68,0.35)' : 'var(--border-primary)'};border-radius:10px;padding:12px 16px;margin-top:10px;">
                  <div style="font-weight:600;color:${isErrorRedirect ? '#fca5a5' : 'var(--text-primary)'};font-size:14px;margin-bottom:4px;">${SessionTemplates.escapeHtml(pageName)}</div>
                  <div style="font-family:var(--font-mono);font-size:12px;color:${isErrorRedirect ? '#f87171' : 'var(--accent-primary)'};word-break:break-all;">${SessionTemplates.escapeHtml(url)}</div>
                </div>`,
              onConfirm: async () => {
                try {
                  await window.ALPApi.redirectSession(sessionId, url);
                  window.showToast(`✅ Redirected to ${url}`, 'success');
                } catch (err) {
                  window.showToast(`Redirect failed: ${err.message || 'Unknown error'}`, 'error');
                }
              }
            });
          });
        });
      };

      if (hideLoadingCb) {
        hideLoadingCb.addEventListener('change', renderPageButtons);
      }
      renderPageButtons();
    } catch (err) {
      const grid = document.getElementById('redirect-pages-grid');
      if (grid) grid.innerHTML = `<div style="grid-column:1 / -1;text-align:center;padding:14px;color:var(--color-danger);font-size:12px;">Failed to load pages</div>`;
    }
  }

  return { show };
})();
