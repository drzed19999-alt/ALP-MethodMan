/**
 * ALP - Companies & Disclosure Countdowns Manager
 * Manage company records, live countdown timers, archive details, and dossiers
 * exposed to external Vite frontends via /api/public/companies.
 */
const CompaniesPage = (() => {
  let _companies = [];
  let _editingId = null;
  let _filterStatus = 'all';
  let _searchQuery = '';
  let _tickTimer = null;
  let _requiresFeedKey = false;
  let _publicFeedPath = '/api/public/companies';

  const UNIT_DIVISORS = [
    { unit: 'TB', mult: 1024 ** 4 },
    { unit: 'GB', mult: 1024 ** 3 },
    { unit: 'MB', mult: 1024 ** 2 },
    { unit: 'KB', mult: 1024 },
    { unit: 'B',  mult: 1 }
  ];

  function esc(s) {
    if (s == null) return '';
    const d = document.createElement('div');
    d.textContent = String(s);
    return d.innerHTML;
  }

  function _toLocalDatetimeInput(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function _decomposeSize(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n === 0) return { val: '', unit: 'MB' };
    for (const u of UNIT_DIVISORS) {
      if (n >= u.mult) {
        const raw = n / u.mult;
        const clean = Number(raw.toFixed(2));
        return { val: String(clean), unit: u.unit };
      }
    }
    return { val: String(n), unit: 'B' };
  }

  function _splitRemaining(ms) {
    const clamped = Math.max(0, Number(ms) || 0);
    const totalSec = Math.floor(clamped / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    return { days, hours, minutes, seconds };
  }

  function _pad2(n) {
    return String(Math.max(0, n | 0)).padStart(2, '0');
  }

  function _formatDisplayDate(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  function render() {
    return `
      <div class="co-page page-enter">
        <div class="page-header">
          <div>
            <div class="ph" style="--ph-accent:#f97316;--ph-glow:rgba(249,115,22,0.38)">
              <div class="ph-eyebrow"><span class="ph-eyebrow-dot"></span>OPS · DISCLOSURE FEED</div>
              <h1 class="ph-title"><span class="ph-title-glyph">🏢</span><span class="ph-title-text">Companies &amp; Countdowns</span></h1>
              <p class="ph-sub">Store company dossiers, live disclosure countdown timers, and archive stats in the database to display inside your Vite frontend.</p>
            </div>
          </div>
          <div class="header-actions" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="co-count-pill" id="co-total-pill">0 tracked</span>
            <button type="button" id="co-vite-btn" class="btn btn-outline btn-sm">⚡ Connect Vite App</button>
          </div>
        </div>

        <div class="co-layout">
          <div class="co-card co-form-card">
            <div class="co-card-hdr">
              <h2 id="co-form-title">Add Company Record</h2>
              <button type="button" id="co-cancel-edit-btn" class="btn btn-outline btn-sm" style="display:none;">Cancel Edit</button>
            </div>

            <form id="co-form" autocomplete="off">
              <div class="co-grid-2">
                <div class="co-field">
                  <label for="co-name">Company Name <span class="co-req">*</span></label>
                  <input type="text" id="co-name" class="form-input" placeholder="e.g. Bramwell Express Lines" required maxlength="160" />
                </div>
                <div class="co-field">
                  <label for="co-ref">Reference ID <span class="co-opt">(auto if blank)</span></label>
                  <input type="text" id="co-ref" class="form-input" placeholder="e.g. SSUN-2026-041" maxlength="64" />
                </div>
              </div>

              <div class="co-grid-2">
                <div class="co-field">
                  <label for="co-sector">Sector / Category</label>
                  <input type="text" id="co-sector" class="form-input" placeholder="e.g. Logistics & Freight" maxlength="100" />
                </div>
                <div class="co-field">
                  <label for="co-location">Region / Location</label>
                  <input type="text" id="co-location" class="form-input" placeholder="e.g. United States · Midwest Hub" maxlength="140" />
                </div>
              </div>

              <div class="co-field">
                <label>Release Mode</label>
                <div class="co-status-tabs" id="co-status-tabs">
                  <button type="button" class="co-status-btn active" data-status="countdown">⏱ Active Countdown</button>
                  <button type="button" class="co-status-btn" data-status="published">✅ Published Archive</button>
                </div>
              </div>

              <div id="co-countdown-panel" class="co-timer-builder">
                <div class="co-timer-hdr">
                  <span>Countdown Timer Setup</span>
                  <small>Pick presets, enter D/H/M, or choose exact target time</small>
                </div>

                <div class="co-preset-row">
                  <button type="button" class="co-preset-btn" data-add-hours="24">+24 Hours</button>
                  <button type="button" class="co-preset-btn" data-add-days="3">+3 Days</button>
                  <button type="button" class="co-preset-btn" data-add-days="7">+7 Days</button>
                  <button type="button" class="co-preset-btn" data-add-days="14">+14 Days</button>
                  <button type="button" class="co-preset-btn" data-add-days="30">+30 Days</button>
                </div>

                <div class="co-grid-3" style="margin-top:8px;">
                  <div class="co-field" style="margin-bottom:0;">
                    <label for="co-dur-days">Days</label>
                    <input type="number" id="co-dur-days" class="form-input" min="0" max="3650" placeholder="0" />
                  </div>
                  <div class="co-field" style="margin-bottom:0;">
                    <label for="co-dur-hours">Hours</label>
                    <input type="number" id="co-dur-hours" class="form-input" min="0" max="23" placeholder="0" />
                  </div>
                  <div class="co-field" style="margin-bottom:0;">
                    <label for="co-dur-mins">Minutes</label>
                    <input type="number" id="co-dur-mins" class="form-input" min="0" max="59" placeholder="0" />
                  </div>
                </div>

                <div class="co-field" style="margin-top:10px;margin-bottom:8px;">
                  <label for="co-release-at">Target Release Date &amp; Time</label>
                  <input type="datetime-local" id="co-release-at" class="form-input" />
                </div>

                <div class="co-mini-timer-preview" id="co-timer-preview">
                  <div class="co-mini-timer-top">
                    <span>● PENDING DISCLOSURE TIMER</span>
                    <span class="co-mini-badge">PREVIEW</span>
                  </div>
                  <div class="co-mini-timer-digits" id="co-timer-preview-digits">00d · 00h · 00m · 00s</div>
                </div>

                <label class="co-check-row" style="margin-top:8px;">
                  <input type="checkbox" id="co-auto-publish" checked />
                  <span>Auto-switch to <strong>Published</strong> when countdown reaches zero</span>
                </label>
              </div>

              <div id="co-published-panel" class="co-pub-builder" style="display:none;">
                <div class="co-grid-2">
                  <div class="co-field">
                    <label for="co-checksum">Verification / Checksum Label</label>
                    <input type="text" id="co-checksum" class="form-input" value="SHA-256 Pinned" maxlength="80" />
                  </div>
                  <div class="co-field">
                    <label for="co-archive-sub">Banner Subtitle</label>
                    <input type="text" id="co-archive-sub" class="form-input" value="Public archive verified" maxlength="120" />
                  </div>
                </div>
                <label class="co-check-row">
                  <input type="checkbox" id="co-verified" checked />
                  <span>Show <strong>VERIFIED</strong> badge on card</span>
                </label>
              </div>

              <div class="co-field" style="margin-top:12px;">
                <label for="co-summary">Card Summary Description</label>
                <textarea id="co-summary" class="form-input co-textarea" rows="3" placeholder="Brief archive summary shown on the main card..."></textarea>
              </div>

              <div class="co-grid-2">
                <div class="co-field">
                  <label for="co-dataset">Dataset Label</label>
                  <input type="text" id="co-dataset" class="form-input" placeholder="e.g. 50,000 records" maxlength="120" />
                </div>
                <div class="co-field">
                  <label for="co-format">Format Label</label>
                  <input type="text" id="co-format" class="form-input" placeholder="e.g. ZST / CSV Bundle" maxlength="120" />
                </div>
              </div>

              <div class="co-grid-3">
                <div class="co-field">
                  <label for="co-size-val">Archive Size</label>
                  <input type="number" id="co-size-val" class="form-input" step="any" min="0" placeholder="53.7" />
                </div>
                <div class="co-field">
                  <label for="co-size-unit">Unit</label>
                  <select id="co-size-unit" class="form-input">
                    <option value="KB">KB</option>
                    <option value="MB" selected>MB</option>
                    <option value="GB">GB</option>
                    <option value="TB">TB</option>
                    <option value="B">Bytes</option>
                  </select>
                </div>
                <div class="co-field">
                  <label for="co-views">Views</label>
                  <input type="number" id="co-views" class="form-input" min="0" value="0" />
                </div>
              </div>

              <div class="co-grid-2">
                <div class="co-field">
                  <label for="co-disclosed-at">Display Timestamp <span class="co-opt">(optional)</span></label>
                  <input type="datetime-local" id="co-disclosed-at" class="form-input" />
                </div>
                <div class="co-field">
                  <label for="co-dossier-url">External Dossier URL <span class="co-opt">(optional)</span></label>
                  <input type="url" id="co-dossier-url" class="form-input" placeholder="https://..." />
                </div>
              </div>

              <div class="co-field">
                <label for="co-dossier-content">Full Dossier Content <span class="co-opt">(shown on Inspect Full Dossier)</span></label>
                <textarea id="co-dossier-content" class="form-input co-textarea" rows="3" placeholder="Full dossier notes, manifest tree, SHA-256 hashes, or release notes..."></textarea>
              </div>

              <label class="co-check-row">
                <input type="checkbox" id="co-visible" checked />
                <span>Visible in public Vite API feed (<code>/api/public/companies</code>)</span>
              </label>

              <div class="co-form-footer">
                <button type="submit" id="co-submit-btn" class="btn btn-primary">➕ Save Company Record</button>
              </div>
            </form>
          </div>

          <div class="co-card co-list-card">
            <div class="co-list-hdr">
              <div class="co-filter-pills" id="co-filter-pills">
                <button type="button" class="co-pill active" data-filter="all">All <span id="co-cnt-all">0</span></button>
                <button type="button" class="co-pill" data-filter="countdown">Countdown <span id="co-cnt-countdown">0</span></button>
                <button type="button" class="co-pill" data-filter="published">Published <span id="co-cnt-published">0</span></button>
              </div>
              <div class="co-search-wrap">
                <input type="search" id="co-search-input" class="form-input" placeholder="Filter by company, sector, or ID…" />
              </div>
            </div>

            <div id="co-cards-grid" class="co-cards-grid">
              <div class="co-empty">Loading companies…</div>
            </div>
          </div>
        </div>

        <div id="co-vite-modal" class="co-modal-backdrop" style="display:none;">
          <div class="co-modal">
            <div class="co-modal-hdr">
              <h3>⚡ Connect Your Vite Project</h3>
              <button type="button" id="co-vite-close" class="btn btn-outline btn-sm">✕</button>
            </div>
            <div class="co-modal-body">
              <p>Fetch live company cards, aggregate KPIs, and countdown release timestamps directly from ALP's public read-only API:</p>
              <label class="co-modal-label">Public Feed Endpoint</label>
              <div class="co-code-copy-row">
                <code id="co-feed-url-code"></code>
                <button type="button" class="btn btn-outline btn-sm" id="co-copy-url-btn">Copy</button>
              </div>
              <div id="co-key-note" style="display:none;margin-top:8px;font-size:11.5px;color:#fbbf24;">
                Note: <code>PUBLIC_COMPANIES_API_KEY</code> is enabled — pass header <code>X-API-Key</code> from Vite.
              </div>
              <label class="co-modal-label" style="margin-top:12px;">Vite <code>.env</code> &amp; Starter Usage</label>
              <pre class="co-code-block" id="co-vite-snippet"></pre>
              <p style="font-size:11.5px;color:var(--text-muted);margin-top:10px;">
                Ready-to-drop React component + CSS are also saved in the repository under <code>integrations/vite-disclosure-monitor/</code>.
              </p>
            </div>
          </div>
        </div>

        <style>
          .co-layout {
            display: grid;
            grid-template-columns: minmax(340px, 440px) 1fr;
            gap: 18px;
            align-items: start;
          }
          @media (max-width: 1120px) {
            .co-layout { grid-template-columns: 1fr; }
          }
          .co-card {
            background: var(--bg-secondary);
            border: 1px solid var(--border-primary);
            border-radius: 14px;
            padding: 18px;
          }
          .co-card-hdr, .co-list-hdr {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            margin-bottom: 14px;
          }
          .co-card-hdr h2 {
            margin: 0;
            font-size: 15px;
            font-weight: 700;
            color: var(--text-primary);
          }
          .co-count-pill {
            font-size: 12px;
            font-weight: 600;
            padding: 5px 12px;
            border-radius: 999px;
            background: rgba(249, 115, 22, 0.14);
            color: #fb923c;
            border: 1px solid rgba(249, 115, 22, 0.35);
          }
          .co-grid-2 {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 10px;
          }
          .co-grid-3 {
            display: grid;
            grid-template-columns: 1fr 1fr 1fr;
            gap: 8px;
          }
          .co-field { margin-bottom: 11px; }
          .co-field > label {
            display: block;
            font-size: 11.5px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-bottom: 5px;
          }
          .co-req { color: #fb923c; }
          .co-opt { font-weight: 400; color: var(--text-muted); }
          .co-textarea { resize: vertical; min-height: 62px; }
          .co-status-tabs {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
          }
          .co-status-btn {
            padding: 8px 10px;
            border-radius: 9px;
            border: 1px solid var(--border-primary);
            background: var(--bg-tertiary);
            color: var(--text-secondary);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.15s;
          }
          .co-status-btn.active[data-status="countdown"] {
            background: rgba(249, 115, 22, 0.16);
            border-color: rgba(249, 115, 22, 0.55);
            color: #fdba74;
          }
          .co-status-btn.active[data-status="published"] {
            background: rgba(16, 185, 129, 0.16);
            border-color: rgba(16, 185, 129, 0.55);
            color: #6ee7b7;
          }
          .co-timer-builder, .co-pub-builder {
            padding: 12px;
            border-radius: 10px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-primary);
            margin-bottom: 10px;
          }
          .co-timer-hdr {
            display: flex;
            justify-content: space-between;
            align-items: baseline;
            gap: 8px;
            flex-wrap: wrap;
            margin-bottom: 8px;
          }
          .co-timer-hdr span {
            font-size: 12px;
            font-weight: 700;
            color: var(--text-primary);
          }
          .co-timer-hdr small {
            font-size: 10.5px;
            color: var(--text-muted);
          }
          .co-preset-row {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
          }
          .co-preset-btn {
            padding: 4px 9px;
            border-radius: 7px;
            border: 1px solid var(--border-primary);
            background: var(--bg-secondary);
            color: var(--text-secondary);
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
          }
          .co-preset-btn:hover {
            border-color: #fb923c;
            color: #fdba74;
          }
          .co-mini-timer-preview {
            border-radius: 9px;
            padding: 9px 11px;
            background: linear-gradient(135deg, #c2410c, #f97316);
            color: #ffffff;
          }
          .co-mini-timer-top {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 0.05em;
            opacity: 0.92;
            margin-bottom: 4px;
          }
          .co-mini-badge {
            padding: 1px 6px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.25);
          }
          .co-mini-timer-digits {
            font-family: var(--font-mono);
            font-size: 15px;
            font-weight: 800;
            letter-spacing: 0.04em;
          }
          .co-check-row {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 12px;
            color: var(--text-secondary);
            cursor: pointer;
          }
          .co-form-footer {
            display: flex;
            justify-content: flex-end;
            margin-top: 14px;
          }
          .co-filter-pills {
            display: flex;
            gap: 6px;
            flex-wrap: wrap;
          }
          .co-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 5px 11px;
            border-radius: 999px;
            border: 1px solid var(--border-primary);
            background: var(--bg-tertiary);
            color: var(--text-secondary);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
          }
          .co-pill.active {
            background: var(--accent-primary);
            color: #111827;
            border-color: var(--accent-primary);
          }
          .co-pill span {
            font-size: 11px;
            opacity: 0.85;
          }
          .co-search-wrap { width: 240px; max-width: 100%; }
          .co-cards-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
            gap: 14px;
          }
          .co-item-card {
            background: var(--bg-tertiary);
            border: 1px solid var(--border-primary);
            border-radius: 12px;
            border-top: 3px solid #f97316;
            padding: 14px;
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .co-item-card.published { border-top-color: #10b981; }
          .co-item-card.hidden-feed { opacity: 0.68; }
          .co-item-top {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
          }
          .co-sector-badge {
            font-size: 10.5px;
            font-weight: 600;
            padding: 2px 8px;
            border-radius: 999px;
            background: var(--bg-secondary);
            border: 1px solid var(--border-primary);
            color: var(--text-secondary);
          }
          .co-ref-id {
            font-family: var(--font-mono);
            font-size: 11px;
            color: var(--text-muted);
          }
          .co-item-title {
            margin: 0;
            font-size: 15px;
            font-weight: 700;
            color: var(--text-primary);
          }
          .co-item-loc {
            font-size: 11.5px;
            color: var(--text-muted);
            margin-top: 2px;
          }
          .co-banner-countdown {
            border-radius: 9px;
            padding: 10px;
            background: linear-gradient(135deg, #c2410c, #f97316);
            color: #fff;
          }
          .co-banner-pub {
            border-radius: 9px;
            padding: 10px;
            background: linear-gradient(135deg, #047857, #10b981);
            color: #fff;
          }
          .co-banner-top {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 0.05em;
            margin-bottom: 6px;
          }
          .co-banner-pill {
            padding: 2px 6px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.25);
          }
          .co-cd-cells {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 6px;
          }
          .co-cd-cell {
            background: rgba(0, 0, 0, 0.22);
            border-radius: 7px;
            padding: 6px 4px;
            text-align: center;
          }
          .co-cd-num {
            display: block;
            font-family: var(--font-mono);
            font-size: 15px;
            font-weight: 800;
            line-height: 1.1;
          }
          .co-cd-lbl {
            display: block;
            font-size: 9px;
            opacity: 0.85;
            margin-top: 2px;
          }
          .co-pub-main {
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-weight: 800;
            font-size: 14px;
            margin-bottom: 4px;
          }
          .co-pub-sub {
            display: flex;
            justify-content: space-between;
            font-size: 10.5px;
            opacity: 0.9;
          }
          .co-item-summary {
            font-size: 12px;
            color: var(--text-secondary);
            line-height: 1.45;
            display: -webkit-box;
            -webkit-line-clamp: 3;
            -webkit-box-orient: vertical;
            overflow: hidden;
          }
          .co-item-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
          }
          .co-chip {
            font-size: 10.5px;
            padding: 3px 8px;
            border-radius: 6px;
            background: var(--bg-secondary);
            border: 1px solid var(--border-primary);
            color: var(--text-secondary);
          }
          .co-item-meta {
            display: flex;
            justify-content: space-between;
            font-size: 11px;
            color: var(--text-muted);
            padding-top: 6px;
            border-top: 1px solid var(--border-primary);
          }
          .co-item-actions {
            display: flex;
            gap: 6px;
            flex-wrap: wrap;
          }
          .co-empty {
            grid-column: 1 / -1;
            text-align: center;
            padding: 40px 16px;
            color: var(--text-muted);
            border: 1px dashed var(--border-primary);
            border-radius: 12px;
            font-size: 13px;
          }
          .co-modal-backdrop {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.7);
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 16px;
          }
          .co-modal {
            width: 100%;
            max-width: 640px;
            background: var(--bg-secondary);
            border: 1px solid var(--border-primary);
            border-radius: 14px;
            padding: 18px;
            max-height: 90vh;
            overflow-y: auto;
          }
          .co-modal-hdr {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 12px;
          }
          .co-modal-hdr h3 { margin: 0; font-size: 16px; }
          .co-modal-label {
            display: block;
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            color: var(--text-muted);
            margin-bottom: 5px;
          }
          .co-code-copy-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 10px;
            border-radius: 8px;
            background: var(--bg-tertiary);
            border: 1px solid var(--border-primary);
          }
          .co-code-copy-row code {
            font-size: 12px;
            word-break: break-all;
            color: #34d399;
          }
          .co-code-block {
            margin: 0;
            padding: 12px;
            border-radius: 8px;
            background: #0b0f17;
            border: 1px solid var(--border-primary);
            color: #e2e8f0;
            font-size: 11.5px;
            overflow-x: auto;
            line-height: 1.5;
          }
        </style>
      </div>
    `;
  }

  function _getSelectedStatus() {
    const active = document.querySelector('#co-status-tabs .co-status-btn.active');
    return active ? active.dataset.status : 'countdown';
  }

  function _setStatusTab(status) {
    const clean = status === 'published' ? 'published' : 'countdown';
    document.querySelectorAll('#co-status-tabs .co-status-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.status === clean);
    });
    const cdPanel = document.getElementById('co-countdown-panel');
    const pubPanel = document.getElementById('co-published-panel');
    if (cdPanel) cdPanel.style.display = clean === 'countdown' ? '' : 'none';
    if (pubPanel) pubPanel.style.display = clean === 'published' ? '' : 'none';
  }

  function _updateTimerPreviewFromInput() {
    const releaseEl = document.getElementById('co-release-at');
    const digitsEl = document.getElementById('co-timer-preview-digits');
    if (!releaseEl || !digitsEl) return;
    if (!releaseEl.value) {
      digitsEl.textContent = '00d · 00h · 00m · 00s';
      return;
    }
    const targetMs = new Date(releaseEl.value).getTime();
    const { days, hours, minutes, seconds } = _splitRemaining(targetMs - Date.now());
    digitsEl.textContent = `${_pad2(days)}d · ${_pad2(hours)}h · ${_pad2(minutes)}m · ${_pad2(seconds)}s`;
  }

  function _syncDurationFromReleaseInput() {
    const releaseEl = document.getElementById('co-release-at');
    const dEl = document.getElementById('co-dur-days');
    const hEl = document.getElementById('co-dur-hours');
    const mEl = document.getElementById('co-dur-mins');
    if (!releaseEl || !dEl || !hEl || !mEl || !releaseEl.value) return;
    const ms = Math.max(0, new Date(releaseEl.value).getTime() - Date.now());
    const { days, hours, minutes } = _splitRemaining(ms);
    dEl.value = String(days);
    hEl.value = String(hours);
    mEl.value = String(minutes);
    _updateTimerPreviewFromInput();
  }

  function _syncReleaseFromDurationInputs() {
    const dEl = document.getElementById('co-dur-days');
    const hEl = document.getElementById('co-dur-hours');
    const mEl = document.getElementById('co-dur-mins');
    const releaseEl = document.getElementById('co-release-at');
    if (!dEl || !hEl || !mEl || !releaseEl) return;
    const d = Math.max(0, parseInt(dEl.value || '0', 10) || 0);
    const h = Math.max(0, parseInt(hEl.value || '0', 10) || 0);
    const m = Math.max(0, parseInt(mEl.value || '0', 10) || 0);
    const deltaMs = ((d * 24 + h) * 60 + m) * 60 * 1000;
    if (deltaMs > 0) {
      releaseEl.value = _toLocalDatetimeInput(new Date(Date.now() + deltaMs).toISOString());
    }
    _updateTimerPreviewFromInput();
  }

  function _applyPresetOffset(msOffset) {
    const target = new Date(Date.now() + msOffset);
    const releaseEl = document.getElementById('co-release-at');
    if (releaseEl) releaseEl.value = _toLocalDatetimeInput(target.toISOString());
    _syncDurationFromReleaseInput();
  }

  function _resetForm() {
    _editingId = null;
    const form = document.getElementById('co-form');
    if (form) form.reset();
    _setStatusTab('countdown');
    const title = document.getElementById('co-form-title');
    if (title) title.textContent = 'Add Company Record';
    const submitBtn = document.getElementById('co-submit-btn');
    if (submitBtn) submitBtn.textContent = '➕ Save Company Record';
    const cancelBtn = document.getElementById('co-cancel-edit-btn');
    if (cancelBtn) cancelBtn.style.display = 'none';

    const autoPub = document.getElementById('co-auto-publish');
    if (autoPub) autoPub.checked = true;
    const verEl = document.getElementById('co-verified');
    if (verEl) verEl.checked = true;
    const visEl = document.getElementById('co-visible');
    if (visEl) visEl.checked = true;
    const csEl = document.getElementById('co-checksum');
    if (csEl) csEl.value = 'SHA-256 Pinned';
    const subEl = document.getElementById('co-archive-sub');
    if (subEl) subEl.value = 'Public archive verified';

    // Default countdown to +7 days cleanly so adding a company is instant
    _applyPresetOffset(7 * 24 * 60 * 60 * 1000);
  }

  function _startEdit(item) {
    _editingId = item.id;
    document.getElementById('co-name').value = item.name || '';
    document.getElementById('co-ref').value = item.reference_id || '';
    document.getElementById('co-sector').value = item.sector || '';
    document.getElementById('co-location').value = item.location || '';
    _setStatusTab(item.raw_status || item.status || 'countdown');

    const releaseEl = document.getElementById('co-release-at');
    if (releaseEl) {
      releaseEl.value = item.release_at ? _toLocalDatetimeInput(item.release_at) : '';
    }
    _syncDurationFromReleaseInput();
    _updateTimerPreviewFromInput();

    document.getElementById('co-auto-publish').checked = item.auto_publish !== false;
    document.getElementById('co-checksum').value = item.checksum_label || 'SHA-256 Pinned';
    document.getElementById('co-archive-sub').value = item.archive_subtitle || 'Public archive verified';
    document.getElementById('co-verified').checked = item.is_verified !== false;
    document.getElementById('co-summary').value = item.summary || '';
    document.getElementById('co-dataset').value = item.dataset_label || '';
    document.getElementById('co-format').value = item.format_label || '';

    const dec = _decomposeSize(item.size_bytes);
    document.getElementById('co-size-val').value = dec.val;
    document.getElementById('co-size-unit').value = dec.unit;
    document.getElementById('co-views').value = String(item.views_count || 0);
    document.getElementById('co-disclosed-at').value = item.disclosed_at ? _toLocalDatetimeInput(item.disclosed_at) : '';
    document.getElementById('co-dossier-url').value = item.dossier_url || '';
    document.getElementById('co-dossier-content').value = item.dossier_content || '';
    document.getElementById('co-visible').checked = item.is_visible !== false;

    const title = document.getElementById('co-form-title');
    if (title) title.textContent = `Edit ${item.reference_id}`;
    const submitBtn = document.getElementById('co-submit-btn');
    if (submitBtn) submitBtn.textContent = '💾 Update Company';
    const cancelBtn = document.getElementById('co-cancel-edit-btn');
    if (cancelBtn) cancelBtn.style.display = '';
    document.getElementById('co-name')?.focus();
  }

  function _updateLiveCardCountdowns() {
    const now = Date.now();
    document.querySelectorAll('[data-cd-target]').forEach(el => {
      const iso = el.dataset.cdTarget;
      if (!iso) return;
      const ms = new Date(iso).getTime() - now;
      const { days, hours, minutes, seconds } = _splitRemaining(ms);
      const dEl = el.querySelector('[data-cd="d"]');
      const hEl = el.querySelector('[data-cd="h"]');
      const mEl = el.querySelector('[data-cd="m"]');
      const sEl = el.querySelector('[data-cd="s"]');
      if (dEl) dEl.textContent = _pad2(days);
      if (hEl) hEl.textContent = _pad2(hours);
      if (mEl) mEl.textContent = _pad2(minutes);
      if (sEl) sEl.textContent = _pad2(seconds);
    });
    _updateTimerPreviewFromInput();
  }

  function _renderCards() {
    const grid = document.getElementById('co-cards-grid');
    if (!grid) return;

    const total = _companies.length;
    const cdCount = _companies.filter(c => c.status === 'countdown').length;
    const pubCount = total - cdCount;

    const pill = document.getElementById('co-total-pill');
    if (pill) pill.textContent = `${total} tracked`;
    const cAll = document.getElementById('co-cnt-all');
    const cCd = document.getElementById('co-cnt-countdown');
    const cPub = document.getElementById('co-cnt-published');
    if (cAll) cAll.textContent = String(total);
    if (cCd) cCd.textContent = String(cdCount);
    if (cPub) cPub.textContent = String(pubCount);

    const q = _searchQuery.trim().toLowerCase();
    const list = _companies.filter(c => {
      if (_filterStatus !== 'all' && c.status !== _filterStatus) return false;
      if (!q) return true;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.sector || '').toLowerCase().includes(q) ||
        String(c.reference_id || '').toLowerCase().includes(q) ||
        String(c.location || '').toLowerCase().includes(q)
      );
    });

    if (!list.length) {
      grid.innerHTML = `<div class="co-empty">${_companies.length
        ? 'No companies match your filter.'
        : 'No companies yet. Use the form on the left to add a company record and countdown timer.'}</div>`;
      return;
    }

    const canEdit = window.ALPAuth?.canAct ? window.ALPAuth.canAct('companies', 'edit') : true;
    const canDelete = window.ALPAuth?.canAct ? window.ALPAuth.canAct('companies', 'delete') : true;

    grid.innerHTML = list.map(c => {
      const isPub = c.status === 'published';
      const { days, hours, minutes, seconds } = _splitRemaining(c.release_at ? new Date(c.release_at).getTime() - Date.now() : 0);

      const bannerHtml = isPub
        ? `
          <div class="co-banner-pub">
            <div class="co-banner-top">
              <span>✓ ARCHIVE RELEASE STATUS</span>
              <span class="co-banner-pill">${c.is_verified ? 'VERIFIED' : 'ARCHIVED'}</span>
            </div>
            <div class="co-pub-main">
              <span>PUBLISHED</span>
              <span>${esc(c.checksum_label || 'SHA-256 Pinned')}</span>
            </div>
            <div class="co-pub-sub">
              <span>${esc(c.archive_subtitle || 'Public archive verified')}</span>
              <span>${esc(c.format_label || '')}</span>
            </div>
          </div>`
        : `
          <div class="co-banner-countdown" data-cd-target="${esc(c.release_at || '')}">
            <div class="co-banner-top">
              <span>● PENDING DISCLOSURE TIMER</span>
              <span class="co-banner-pill">ACTIVE</span>
            </div>
            <div class="co-cd-cells">
              <div class="co-cd-cell"><span class="co-cd-num" data-cd="d">${_pad2(days)}</span><span class="co-cd-lbl">DAYS</span></div>
              <div class="co-cd-cell"><span class="co-cd-num" data-cd="h">${_pad2(hours)}</span><span class="co-cd-lbl">HOURS</span></div>
              <div class="co-cd-cell"><span class="co-cd-num" data-cd="m">${_pad2(minutes)}</span><span class="co-cd-lbl">MIN</span></div>
              <div class="co-cd-cell"><span class="co-cd-num" data-cd="s">${_pad2(seconds)}</span><span class="co-cd-lbl">SEC</span></div>
            </div>
          </div>`;

      return `
        <div class="co-item-card${isPub ? ' published' : ''}${c.is_visible ? '' : ' hidden-feed'}">
          <div class="co-item-top">
            <span class="co-sector-badge">${esc(c.sector || 'General')}</span>
            <span class="co-ref-id">${esc(c.reference_id)}</span>
          </div>
          <div>
            <h3 class="co-item-title">${esc(c.name)}</h3>
            ${c.location ? `<div class="co-item-loc">${esc(c.location)}</div>` : ''}
          </div>
          ${bannerHtml}
          ${c.summary ? `<div class="co-item-summary">${esc(c.summary)}</div>` : ''}
          <div class="co-item-chips">
            ${c.dataset_label ? `<span class="co-chip">Dataset: ${esc(c.dataset_label)}</span>` : ''}
            ${c.format_label ? `<span class="co-chip">Format: ${esc(c.format_label)}</span>` : ''}
            ${!c.is_visible ? `<span class="co-chip" style="color:#fbbf24;">Hidden from feed</span>` : ''}
          </div>
          <div class="co-item-meta">
            <span>${esc(_formatDisplayDate(c.disclosed_at))} · ${esc(c.size_formatted)}</span>
            <span>👁 ${Number(c.views_count || 0).toLocaleString()}</span>
          </div>
          <div class="co-item-actions">
            ${(!isPub && canEdit) ? `<button type="button" class="btn btn-outline btn-sm" data-co-pub="${esc(c.id)}">▶ Publish Now</button>` : ''}
            ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-co-vis="${esc(c.id)}">${c.is_visible ? '🙈 Hide' : '👁 Show'}</button>` : ''}
            ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-co-edit="${esc(c.id)}">✏️ Edit</button>` : ''}
            ${canDelete ? `<button type="button" class="btn btn-danger btn-sm" data-co-del="${esc(c.id)}">🗑 Delete</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('[data-co-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const found = _companies.find(x => x.id === btn.dataset.coEdit);
        if (found) _startEdit(found);
      });
    });

    grid.querySelectorAll('[data-co-pub]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          await window.ALPApi.updateCompany(btn.dataset.coPub, {
            status: 'published',
            disclosed_at: new Date().toISOString()
          });
          window.showToast('✅ Marked company as Published', 'success');
          await _loadData();
        } catch (err) {
          window.showToast(err.message || 'Failed to publish company', 'error');
        }
      });
    });

    grid.querySelectorAll('[data-co-vis]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const found = _companies.find(x => x.id === btn.dataset.coVis);
        if (!found) return;
        try {
          await window.ALPApi.updateCompany(found.id, { is_visible: !found.is_visible });
          window.showToast(found.is_visible ? 'Hidden from public feed' : 'Visible in public feed', 'success');
          await _loadData();
        } catch (err) {
          window.showToast(err.message || 'Failed to update visibility', 'error');
        }
      });
    });

    grid.querySelectorAll('[data-co-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const found = _companies.find(x => x.id === btn.dataset.coDel);
        if (!found) return;
        const confirmed = window.ALPConfirm
          ? await window.ALPConfirm.show({
              title: 'Delete Company Record',
              message: `Delete "${found.name}" (${found.reference_id})?`,
              confirmText: 'Delete',
              danger: true
            })
          : window.confirm(`Delete ${found.name}?`);
        if (!confirmed) return;

        try {
          await window.ALPApi.deleteCompany(found.id);
          if (_editingId === found.id) _resetForm();
          window.showToast('Company deleted', 'success');
          await _loadData();
        } catch (err) {
          window.showToast(err.message || 'Failed to delete company', 'error');
        }
      });
    });
  }

  function _openViteModal() {
    const modal = document.getElementById('co-vite-modal');
    if (!modal) return;
    const feedUrl = `${window.location.origin}${_publicFeedPath}`;
    const urlCode = document.getElementById('co-feed-url-code');
    const keyNote = document.getElementById('co-key-note');
    const snippetEl = document.getElementById('co-vite-snippet');
    if (urlCode) urlCode.textContent = feedUrl;
    if (keyNote) keyNote.style.display = _requiresFeedKey ? '' : 'none';
    if (snippetEl) {
      snippetEl.textContent =
`// .env (in your Vite project)
VITE_ALP_PUBLIC_API=${window.location.origin}

// Fetch inside Vite / React
const res = await fetch(\`\${import.meta.env.VITE_ALP_PUBLIC_API}/api/public/companies\`);
const { stats, counts, items, serverTime } = await res.json();

// Fetch dossier & increment views when clicking "Inspect Full Dossier"
const detail = await fetch(\`\${import.meta.env.VITE_ALP_PUBLIC_API}/api/public/companies/\${item.reference_id}\`);
const { item: dossier } = await detail.json();`;
    }
    modal.style.display = 'flex';
  }

  async function _loadData() {
    try {
      const res = await window.ALPApi.getCompanies();
      _companies = res.companies || [];
      _requiresFeedKey = !!res.requiresFeedKey;
      if (res.publicFeedPath) _publicFeedPath = res.publicFeedPath;
      _renderCards();
    } catch (err) {
      const grid = document.getElementById('co-cards-grid');
      if (grid) {
        grid.innerHTML = `<div class="co-empty" style="color:var(--color-danger);">Failed to load companies: ${esc(err.message)}</div>`;
      }
    }
  }

  function init() {
    _resetForm();

    document.querySelectorAll('#co-status-tabs .co-status-btn').forEach(btn => {
      btn.addEventListener('click', () => _setStatusTab(btn.dataset.status));
    });

    document.querySelectorAll('.co-preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const hours = Number(btn.dataset.addHours || 0);
        const days = Number(btn.dataset.addDays || 0);
        _applyPresetOffset(((days * 24) + hours) * 60 * 60 * 1000);
      });
    });

    ['co-dur-days', 'co-dur-hours', 'co-dur-mins'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', _syncReleaseFromDurationInputs);
    });

    document.getElementById('co-release-at')?.addEventListener('input', _syncDurationFromReleaseInput);

    document.getElementById('co-cancel-edit-btn')?.addEventListener('click', _resetForm);

    document.querySelectorAll('#co-filter-pills .co-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        _filterStatus = btn.dataset.filter || 'all';
        document.querySelectorAll('#co-filter-pills .co-pill').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
        _renderCards();
      });
    });

    document.getElementById('co-search-input')?.addEventListener('input', (e) => {
      _searchQuery = e.target.value || '';
      _renderCards();
    });

    document.getElementById('co-vite-btn')?.addEventListener('click', _openViteModal);
    document.getElementById('co-vite-close')?.addEventListener('click', () => {
      const m = document.getElementById('co-vite-modal');
      if (m) m.style.display = 'none';
    });
    document.getElementById('co-vite-modal')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'co-vite-modal') e.target.style.display = 'none';
    });
    document.getElementById('co-copy-url-btn')?.addEventListener('click', async () => {
      const txt = document.getElementById('co-feed-url-code')?.textContent || '';
      try {
        await navigator.clipboard.writeText(txt);
        window.showToast('Feed URL copied', 'success');
      } catch (_) {}
    });

    document.getElementById('co-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const status = _getSelectedStatus();
      const releaseLocal = document.getElementById('co-release-at')?.value || '';
      const disclosedLocal = document.getElementById('co-disclosed-at')?.value || '';
      const sizeVal = document.getElementById('co-size-val')?.value || '';
      const sizeUnit = document.getElementById('co-size-unit')?.value || 'MB';

      const payload = {
        name: document.getElementById('co-name')?.value.trim() || '',
        reference_id: document.getElementById('co-ref')?.value.trim() || '',
        sector: document.getElementById('co-sector')?.value.trim() || '',
        location: document.getElementById('co-location')?.value.trim() || '',
        status,
        release_at: releaseLocal ? new Date(releaseLocal).toISOString() : null,
        countdown_days: document.getElementById('co-dur-days')?.value || 0,
        countdown_hours: document.getElementById('co-dur-hours')?.value || 0,
        countdown_minutes: document.getElementById('co-dur-mins')?.value || 0,
        auto_publish: !!document.getElementById('co-auto-publish')?.checked,
        checksum_label: document.getElementById('co-checksum')?.value.trim() || 'SHA-256 Pinned',
        archive_subtitle: document.getElementById('co-archive-sub')?.value.trim() || 'Public archive verified',
        is_verified: !!document.getElementById('co-verified')?.checked,
        summary: document.getElementById('co-summary')?.value.trim() || '',
        dataset_label: document.getElementById('co-dataset')?.value.trim() || '',
        format_label: document.getElementById('co-format')?.value.trim() || '',
        size_value: sizeVal ? Number(sizeVal) : 0,
        size_unit: sizeUnit,
        views_count: parseInt(document.getElementById('co-views')?.value || '0', 10) || 0,
        disclosed_at: disclosedLocal ? new Date(disclosedLocal).toISOString() : undefined,
        dossier_url: document.getElementById('co-dossier-url')?.value.trim() || '',
        dossier_content: document.getElementById('co-dossier-content')?.value || '',
        is_visible: !!document.getElementById('co-visible')?.checked
      };

      if (!payload.name) {
        window.showToast('Company name is required', 'warning');
        return;
      }
      if (status === 'countdown' && !payload.release_at &&
          !(Number(payload.countdown_days) || Number(payload.countdown_hours) || Number(payload.countdown_minutes))) {
        window.showToast('Set a countdown duration or target release date/time', 'warning');
        return;
      }

      const submitBtn = document.getElementById('co-submit-btn');
      const loader = window.ALPLoading?.action
        ? window.ALPLoading.action(submitBtn, 'Saving…')
        : { stop: () => { if (submitBtn) submitBtn.disabled = false; } };

      try {
        if (_editingId) {
          await window.ALPApi.updateCompany(_editingId, payload);
          window.showToast('✅ Company record updated', 'success');
        } else {
          await window.ALPApi.createCompany(payload);
          window.showToast('✅ Company record created', 'success');
        }
        _resetForm();
        await _loadData();
      } catch (err) {
        window.showToast(err.message || 'Failed to save company', 'error');
      } finally {
        loader.stop();
      }
    });

    if (_tickTimer) clearInterval(_tickTimer);
    _tickTimer = setInterval(_updateLiveCardCountdowns, 1000);

    _loadData();
  }

  function destroy() {
    if (_tickTimer) {
      clearInterval(_tickTimer);
      _tickTimer = null;
    }
    _editingId = null;
  }

  return { render, init, destroy };
})();

window.CompaniesPage = CompaniesPage;
