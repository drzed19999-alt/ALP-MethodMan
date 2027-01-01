/**
 * ALP - Terminal
 * Mac-style dark terminal panel used for streaming deploy/health/scan output.
 * Structure: header (traffic-light dots + title + status dot), optional steps
 * sidebar on the left, live scrolling log on the right, optional summary bar.
 *
 * Usage:
 *   const term = AlpTerminal.mount(container, {
 *     title: 'Deploying panel…',
 *     steps: [{ id: 'pull', label: 'git pull' }, { id: 'restart', label: 'pm2 restart' }],
 *   });
 *   term.log('Fetching origin/main…');
 *   term.log('✓ pulled 4 commits', { color: '#34d399' });
 *   term.setStep('pull', 'done');
 *   term.setStatus('running');
 *   term.done({ ok: true, summary: '2 steps · 4.1s' });
 *
 * `mount` returns a handle: { log, clear, setStep, setStatus, done, root }.
 */
window.AlpTerminal = (function () {
  'use strict';
  const esc = (window.AlpUtil && window.AlpUtil.escapeHtml)
    || function (s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; };

  const STATUS_COLORS = {
    idle:     '#64748b',
    running:  '#febc2e',
    ok:       '#28c840',
    error:    '#ff5f57',
  };

  const BADGE_LABELS = {
    idle:     'IDLE',
    running:  'RUNNING',
    ok:       'DONE',
    error:    'FAILED',
  };

  const MAX_DOM_LINES = 1500;
  const MAX_RAW_LINES = 3000;

  let _activeModal = null;

  function inferLevel(trimmed) {
    if (!trimmed) return 'info';
    if (trimmed.startsWith('✓') || /✓$/.test(trimmed) || /^(ok|done|success)\b[:! ]?/i.test(trimmed)) return 'ok';
    if (trimmed.startsWith('⚠') || /^(warn|warning|skip|skipped)\b[:! ]?/i.test(trimmed)) return 'warn';
    if (trimmed.startsWith('✗') || /^(error:|fatal:|failed\b)/i.test(trimmed)) return 'error';
    if (trimmed.startsWith('$ ') || trimmed.startsWith('── ') || trimmed.startsWith('▸ ') || /^\[(\d+\/\d+|step)\]/i.test(trimmed)) return 'cmd';
    return 'info';
  }

  function normalizeLevel(lvl) {
    if (!lvl) return null;
    if (lvl === 'success') return 'ok';
    if (lvl === 'warning') return 'warn';
    return lvl;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return Promise.resolve();
    } catch (_) {
      return Promise.reject();
    }
  }

  /**
   * Render + mount a terminal into `containerEl`. Returns a handle.
   */
  function mount(containerEl, opts) {
    opts = opts || {};
    const title = esc(opts.title || 'Output');
    const hasSteps = Array.isArray(opts.steps) && opts.steps.length > 0;
    const stepsHtml = hasSteps
      ? `<div class="alp-term-steps">${opts.steps.map(s => stepHtml(s)).join('')}</div>`
      : '';
    containerEl.innerHTML = `
      <div class="alp-term">
        <div class="alp-term-hdr">
          <div class="alp-term-dots">
            <span class="alp-term-dot" style="background:#ff5f57"></span>
            <span class="alp-term-dot" style="background:#febc2e"></span>
            <span class="alp-term-dot" style="background:#28c840"></span>
          </div>
          <span class="alp-term-title">${title}</span>
          <div class="alp-term-hdr-right">
            <span class="alp-term-elapsed" style="display:none;">0.0s</span>
            <span class="alp-term-badge" data-state="idle">
              <span class="alp-term-status" data-status="idle" style="background:${STATUS_COLORS.idle};"></span>
              <span class="alp-term-badge-txt">IDLE</span>
            </span>
            <button type="button" class="alp-term-copy-btn" title="Copy terminal output">Copy</button>
          </div>
        </div>
        <div class="alp-term-main${hasSteps ? ' has-steps' : ''}">
          ${stepsHtml}
          <div class="alp-term-log-wrap">
            <div class="alp-term-log" role="log" aria-live="polite"></div>
            <button type="button" class="alp-term-jump" style="display:none;">↓ Jump to live</button>
          </div>
        </div>
        <div class="alp-term-summary" style="display:none;"></div>
      </div>
    `;

    const root       = containerEl.querySelector('.alp-term');
    const mainEl     = root.querySelector('.alp-term-main');
    const logEl      = root.querySelector('.alp-term-log');
    const titleEl    = root.querySelector('.alp-term-title');
    const elapsedEl  = root.querySelector('.alp-term-elapsed');
    const badgeEl    = root.querySelector('.alp-term-badge');
    const badgeTxtEl = root.querySelector('.alp-term-badge-txt');
    const statusEl   = root.querySelector('.alp-term-status');
    const copyBtn    = root.querySelector('.alp-term-copy-btn');
    const jumpBtn    = root.querySelector('.alp-term-jump');
    const summaryEl  = root.querySelector('.alp-term-summary');
    let   stepsEl    = root.querySelector('.alp-term-steps');

    const rawLines = [];
    const _stepStart = {};
    let _startedAt = null;
    let _timerId   = null;
    let _copyTimeout = null;

    function stepHtml(s) {
      const label = esc(s.label || s.id);
      const state = esc(s.state || 'pending');
      return `<div class="alp-term-step alp-term-step--${state}" data-step="${esc(s.id)}">
        <span class="alp-term-step-icon"></span>
        <span class="alp-term-step-label">${label}</span>
      </div>`;
    }

    function stopTimer() {
      if (_timerId) { clearInterval(_timerId); _timerId = null; }
    }

    function startTimer() {
      stopTimer();
      _startedAt = Date.now();
      if (elapsedEl) {
        elapsedEl.textContent = '0.0s';
        elapsedEl.style.display = 'inline-block';
      }
      _timerId = setInterval(() => {
        if (!_startedAt || !elapsedEl) return;
        elapsedEl.textContent = ((Date.now() - _startedAt) / 1000).toFixed(1) + 's';
      }, 200);
    }

    function isNearBottom() {
      return (logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight) < 60;
    }

    logEl.addEventListener('scroll', () => {
      if (!jumpBtn) return;
      jumpBtn.style.display = isNearBottom() ? 'none' : 'inline-flex';
    }, { passive: true });

    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        logEl.scrollTop = logEl.scrollHeight;
        jumpBtn.style.display = 'none';
      });
    }

    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        copyText(rawLines.join('\n')).then(() => {
          copyBtn.textContent = '✓ Copied';
          copyBtn.classList.add('copied');
          if (_copyTimeout) clearTimeout(_copyTimeout);
          _copyTimeout = setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('copied');
          }, 1500);
        }).catch(() => {});
      });
    }

    /**
     * Append one or more log lines (multi-line strings are split automatically).
     * @param {string} line
     * @param {{color?:string, level?:'info'|'warn'|'error'|'ok'|'cmd'|'success'}} [lineOpts]
     */
    function log(line, lineOpts) {
      lineOpts = lineOpts || {};
      const str = String(line == null ? '' : line);
      const chunks = str.split(/\r?\n/);
      const nearBottom = isNearBottom();
      const explicitLevel = normalizeLevel(lineOpts.level);

      for (let i = 0; i < chunks.length; i++) {
        const text = chunks[i];
        // Skip trailing empty chunk if original string ended with a single newline
        if (i === chunks.length - 1 && chunks.length > 1 && text === '') continue;

        rawLines.push(text);
        if (rawLines.length > MAX_RAW_LINES) rawLines.shift();

        const level = explicitLevel || (lineOpts.color ? 'info' : inferLevel(text.trim()));
        const row = document.createElement('div');
        row.className = 'alp-term-line alp-term-line--' + level;
        // Use CSS custom property instead of inline color:... so theme-light.css
        // attribute selectors never darken terminal lines on the dark background.
        if (lineOpts.color) row.style.setProperty('--term-line-color', String(lineOpts.color));
        row.textContent = text;
        logEl.appendChild(row);
      }

      while (logEl.childElementCount > MAX_DOM_LINES && logEl.firstChild) {
        logEl.removeChild(logEl.firstChild);
      }

      if (nearBottom) {
        logEl.scrollTop = logEl.scrollHeight;
        if (jumpBtn) jumpBtn.style.display = 'none';
      } else if (jumpBtn) {
        jumpBtn.style.display = 'inline-flex';
      }
    }

    function clear() {
      rawLines.length = 0;
      logEl.innerHTML = '';
      if (jumpBtn) jumpBtn.style.display = 'none';
      if (summaryEl) { summaryEl.style.display = 'none'; summaryEl.textContent = ''; }
      stopTimer();
      _startedAt = null;
      if (elapsedEl) { elapsedEl.style.display = 'none'; elapsedEl.textContent = '0.0s'; }
    }

    function ensureStepsEl() {
      if (stepsEl) return stepsEl;
      stepsEl = document.createElement('div');
      stepsEl.className = 'alp-term-steps';
      mainEl.insertBefore(stepsEl, mainEl.firstChild);
      mainEl.classList.add('has-steps');
      return stepsEl;
    }

    function setStep(id, state) {
      if (!stepsEl) return;
      const el = stepsEl.querySelector(`[data-step="${CSS.escape(String(id))}"]`);
      if (!el) return;
      el.classList.remove('alp-term-step--pending', 'alp-term-step--running', 'alp-term-step--done', 'alp-term-step--error', 'alp-term-step--warn');
      el.classList.add('alp-term-step--' + state);
    }

    function upsertStep(id, label, state) {
      const container = ensureStepsEl();
      let el = container.querySelector(`[data-step="${CSS.escape(String(id))}"]`);
      if (!el) {
        const tmp = document.createElement('div');
        tmp.innerHTML = stepHtml({ id, label: label || id, state: state || 'pending' });
        el = tmp.firstElementChild;
        container.appendChild(el);
      } else {
        // Only overwrite the label when one is actually provided — status-only
        // updates (e.g. 'done') must not clobber the real label with the id.
        if (label) {
          const lbl = el.querySelector('.alp-term-step-label');
          if (lbl) lbl.textContent = String(label);
        }
        if (state) setStep(id, state);
      }
      // Per-step timing: stamp the start when it begins running, append the
      // elapsed seconds to the label when it reaches a terminal state.
      if (state === 'running' && _stepStart[id] == null) _stepStart[id] = Date.now();
      if ((state === 'done' || state === 'error' || state === 'warn') && _stepStart[id] != null) {
        const secs = ((Date.now() - _stepStart[id]) / 1000).toFixed(1);
        const lbl = el.querySelector('.alp-term-step-label');
        if (lbl && !/ · [\d.]+s$/.test(lbl.textContent)) lbl.textContent = `${lbl.textContent} · ${secs}s`;
        _stepStart[id] = null;
      }
    }

    function setStatus(state) {
      const s = state || 'idle';
      const color = STATUS_COLORS[s] || STATUS_COLORS.idle;
      statusEl.style.background = color;
      statusEl.dataset.status = s;
      if (badgeEl) badgeEl.dataset.state = s;
      if (badgeTxtEl) badgeTxtEl.textContent = BADGE_LABELS[s] || s.toUpperCase();
      if (s === 'running') {
        statusEl.classList.add('alp-term-status--pulse');
        if (!_timerId) startTimer();
      } else {
        statusEl.classList.remove('alp-term-status--pulse');
        stopTimer();
        if (_startedAt && elapsedEl) {
          elapsedEl.textContent = ((Date.now() - _startedAt) / 1000).toFixed(1) + 's';
          elapsedEl.style.display = 'inline-block';
        }
      }
    }

    function setTitle(t) { titleEl.textContent = String(t); }

    function done(doneOpts) {
      doneOpts = doneOpts || {};
      setStatus(doneOpts.ok === false ? 'error' : 'ok');
      if (doneOpts.summary != null) {
        summaryEl.textContent = String(doneOpts.summary);
        summaryEl.style.display = 'block';
      }
    }

    function destroy() {
      stopTimer();
      if (_copyTimeout) { clearTimeout(_copyTimeout); _copyTimeout = null; }
    }

    return { root, log, clear, setStep, upsertStep, setStatus, setTitle, done, destroy };
  }

  /**
   * Open a standalone dark/light-aware terminal modal.
   * Options: { title, subtitle, termTitle, steps, initialNote, locked, onClose }
   * Returns { term, close, overlay, setFooterNote, setLocked, unlockForceClose, markFinished }.
   */
  function openModal(opts) {
    opts = opts || {};
    if (_activeModal) {
      try { _activeModal.close({ force: true }); } catch (_) {}
      _activeModal = null;
    }

    let locked = Boolean(opts.locked);

    const overlay = document.createElement('div');
    overlay.className = 'alp-term-modal-overlay';
    overlay.innerHTML = `
      <div class="alp-term-modal" role="dialog" aria-modal="true">
        <div class="alp-term-modal-hdr">
          <div style="min-width:0;">
            <div class="alp-term-modal-title">${esc(opts.title || 'Terminal')}</div>
            ${opts.subtitle ? `<div class="alp-term-modal-sub">${esc(opts.subtitle)}</div>` : ''}
          </div>
          <button type="button" class="alp-term-modal-close" aria-label="Close">×</button>
        </div>
        <div class="alp-term-modal-body"></div>
        <div class="alp-term-modal-ftr">
          <span class="alp-term-modal-note">${esc(opts.initialNote || 'Ready')}</span>
          <div class="alp-term-modal-ftr-actions">
            <button type="button" class="alp-term-modal-force-btn" style="display:none;" title="Stream appears stalled — force close modal">Force close</button>
            <button type="button" class="btn btn-secondary alp-term-modal-done-btn">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const modalEl  = overlay.querySelector('.alp-term-modal');
    const bodyEl   = overlay.querySelector('.alp-term-modal-body');
    const noteEl   = overlay.querySelector('.alp-term-modal-note');
    const forceBtn = overlay.querySelector('.alp-term-modal-force-btn');
    const doneBtn  = overlay.querySelector('.alp-term-modal-done-btn');
    const closeBtn = overlay.querySelector('.alp-term-modal-close');

    const term = mount(bodyEl, {
      title: opts.termTitle || opts.title || 'Output',
      steps: opts.steps,
    });

    let closed = false;
    let nudgeTimer = null;

    function nudgeLocked() {
      if (!modalEl) return;
      modalEl.classList.remove('alp-term-modal--locked-nudge');
      void modalEl.offsetWidth;
      modalEl.classList.add('alp-term-modal--locked-nudge');
      if (noteEl && !noteEl.dataset.prevNote) {
        noteEl.dataset.prevNote = noteEl.textContent || '';
        noteEl.textContent = '⏳ Operation in progress — please wait until it finishes…';
        noteEl.classList.add('is-locked-hint');
        if (nudgeTimer) clearTimeout(nudgeTimer);
        nudgeTimer = setTimeout(() => {
          if (noteEl && noteEl.dataset.prevNote != null) {
            if (locked) noteEl.textContent = noteEl.dataset.prevNote;
            delete noteEl.dataset.prevNote;
            noteEl.classList.remove('is-locked-hint');
          }
        }, 2000);
      }
    }

    function applyLockState() {
      if (closeBtn) {
        closeBtn.disabled = locked;
        closeBtn.setAttribute('aria-disabled', locked ? 'true' : 'false');
        closeBtn.title = locked ? 'Operation in progress — wait until finished' : 'Close';
      }
      if (doneBtn) {
        doneBtn.disabled = locked;
        if (locked) {
          doneBtn.textContent = 'Running…';
          doneBtn.className = 'btn btn-secondary alp-term-modal-done-btn is-locked';
        }
      }
      if (!locked && forceBtn) {
        forceBtn.style.display = 'none';
      }
    }

    function setLocked(nextLocked) {
      locked = Boolean(nextLocked);
      applyLockState();
    }

    function unlockForceClose() {
      if (!locked || closed || !forceBtn) return;
      forceBtn.style.display = 'inline-flex';
      if (noteEl) {
        delete noteEl.dataset.prevNote;
        noteEl.classList.remove('is-locked-hint');
        noteEl.textContent = '⚠ No output for 60s — still waiting, or click Force close';
      }
    }

    const close = (closeOpts) => {
      const force = Boolean(closeOpts && closeOpts.force === true);
      if (closed) return;
      if (locked && !force) {
        nudgeLocked();
        return;
      }
      closed = true;
      locked = false;
      if (nudgeTimer) { clearTimeout(nudgeTimer); nudgeTimer = null; }
      term.destroy();
      overlay.remove();
      if (_activeModal && _activeModal.overlay === overlay) _activeModal = null;
      if (typeof opts.onClose === 'function') {
        try { opts.onClose(); } catch (_) {}
      }
    };

    closeBtn.addEventListener('click', () => close());
    doneBtn.addEventListener('click', () => close());
    if (forceBtn) forceBtn.addEventListener('click', () => close({ force: true }));

    applyLockState();

    function setFooterNote(text) {
      if (!noteEl) return;
      delete noteEl.dataset.prevNote;
      noteEl.classList.remove('is-locked-hint');
      noteEl.textContent = String(text || '');
    }

    function markFinished(ok, note) {
      locked = false;
      applyLockState();
      if (noteEl && note != null) {
        delete noteEl.dataset.prevNote;
        noteEl.classList.remove('is-locked-hint');
        noteEl.textContent = String(note);
      }
      if (doneBtn) {
        doneBtn.disabled = false;
        doneBtn.textContent = 'Done';
        doneBtn.className = ok === false ? 'btn btn-danger alp-term-modal-done-btn' : 'btn btn-primary alp-term-modal-done-btn';
      }
    }

    const handle = { term, close, overlay, setFooterNote, setLocked, unlockForceClose, markFinished, isLocked: () => locked };
    _activeModal = handle;
    return handle;
  }

  /**
   * Open a terminal modal connected via SSE to `/api/deploy/stream` with
   * automatic HTTP `/api/deploy/status` polling fallback + self-restart /
   * DNS-cutover `/api/health` recovery so proxy resets or PM2 restarts never
   * cause false "Stream disconnected" failures.
   * Options: { sessionId, title, subtitle, steps, expectRestart, lockWhileRunning, stallUnlockMs, onDone, onError, onClose }
   */
  function streamModal(opts) {
    opts = opts || {};
    let es = null;
    let finished = false;
    let restarting = false;
    let recoveringHealth = false;
    let healthTimer = null;
    let pollTimer = null;
    let stallTimer = null;
    let pollInFlight = false;
    let nextSeq = 0;
    let netFailures = 0;
    let notFoundCount = 0;
    let lastActivityAt = Date.now();
    const seenSeq = new Set();

    const sid = String(opts.sessionId || '');
    const isPanelOp = Boolean(opts.expectRestart) || /^(panel_|deploy_|setup_|set-panel-vps)/.test(sid);
    const lockWhileRunning = opts.lockWhileRunning !== false;
    const stallUnlockMs = typeof opts.stallUnlockMs === 'number' && opts.stallUnlockMs > 0 ? opts.stallUnlockMs : 60000;

    const stopTimers = () => {
      if (healthTimer) { clearTimeout(healthTimer); healthTimer = null; }
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      if (stallTimer) { clearInterval(stallTimer); stallTimer = null; }
    };

    const stopStream = () => {
      if (es) { try { es.close(); } catch (_) {} es = null; }
    };

    const modal = openModal({
      title: opts.title || 'Live Operation',
      subtitle: opts.subtitle,
      steps: opts.steps,
      locked: lockWhileRunning,
      initialNote: lockWhileRunning ? 'Operation in progress — wait until finished…' : 'Streaming live output…',
      onClose: () => {
        finished = true;
        stopTimers();
        stopStream();
        if (typeof opts.onClose === 'function') opts.onClose();
      },
    });

    const { term, close, markFinished, setFooterNote, unlockForceClose } = modal;
    term.setStatus('running');

    if (lockWhileRunning) {
      stallTimer = setInterval(() => {
        if (finished) {
          clearInterval(stallTimer);
          stallTimer = null;
          return;
        }
        if ((Date.now() - lastActivityAt) >= stallUnlockMs) {
          unlockForceClose();
          clearInterval(stallTimer);
          stallTimer = null;
        }
      }, 2000);
    }

    const token = window.ALPAuth?.getToken?.()
      || localStorage.getItem('alp_token')
      || sessionStorage.getItem('alp_token')
      || '';

    const startHealthRecovery = () => {
      if (finished || recoveringHealth) return;
      recoveringHealth = true;
      lastActivityAt = Date.now();
      stopStream();
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }

      term.log('↻ Panel service restarting / switching — waiting for panel to come back online…', { level: 'cmd' });
      setFooterNote('Waiting for panel health check…');

      let attempts = 0;
      let consecutiveOk = 0;
      const maxAttempts = 30; // ~45s

      const pollHealth = async () => {
        if (finished) return;
        if (modal.overlay && !document.body.contains(modal.overlay)) {
          finished = true;
          return;
        }
        attempts++;
        try {
          const res = await fetch(`${window.location.origin}/api/health?t=${Date.now()}`, { cache: 'no-store' });
          if (res.ok) {
            consecutiveOk++;
            if (consecutiveOk >= 2) {
              finished = true;
              stopTimers();
              term.log('✓ Panel is online and responding!', { level: 'ok' });
              term.done({ ok: true, summary: 'Panel deployed and online' });
              markFinished(true, 'Completed');
              if (typeof opts.onDone === 'function') opts.onDone({ type: 'done', ok: true });
              return;
            }
            healthTimer = setTimeout(pollHealth, 700);
            return;
          }
          consecutiveOk = 0;
        } catch (_) {
          consecutiveOk = 0;
        }

        if (attempts >= maxAttempts) {
          finished = true;
          stopTimers();
          term.log('⚠ Panel health check timed out after 45s — please refresh the page to verify', { level: 'warn' });
          term.done({ ok: false, summary: 'Timed out waiting for panel health' });
          markFinished(false, 'Timed out waiting for restart');
          if (typeof opts.onError === 'function') opts.onError({ type: 'error', message: 'Restart check timed out' });
          return;
        }
        healthTimer = setTimeout(pollHealth, 1500);
      };

      healthTimer = setTimeout(pollHealth, 1200);
    };

    const handleEvent = (evt) => {
      if (finished || !evt || !evt.type) return;
      if (evt.seq != null) {
        if (seenSeq.has(evt.seq)) return;
        seenSeq.add(evt.seq);
        if (evt.seq >= nextSeq) nextSeq = evt.seq + 1;
      }
      lastActivityAt = Date.now();

      if (evt.type === 'log') {
        const text = evt.message != null ? evt.message : (evt.line != null ? evt.line : '');
        term.log(text, evt.level ? { level: evt.level } : undefined);
      } else if (evt.type === 'step') {
        const stepState = evt.state || evt.status || 'running';
        if (evt.id != null) term.upsertStep(evt.id, evt.label, stepState);
        if (evt.label && stepState === 'running') term.log(`── ${evt.label} ──`, { level: 'cmd' });
      } else if (evt.type === 'restarting') {
        restarting = true;
        if (evt.message) term.log(evt.message, { level: 'warn' });
      } else if (evt.type === 'done') {
        finished = true;
        stopTimers();
        stopStream();
        const isOk = evt.ok !== false && evt.success !== false;
        const msg = evt.message || (isOk ? 'Operation completed' : 'Operation finished with errors');
        if (evt.message) term.log(evt.message, { level: evt.warning ? 'warn' : (isOk ? 'ok' : 'error') });
        term.done({ ok: isOk, summary: evt.summary || msg });
        markFinished(isOk, evt.warning ? `Completed with notice: ${evt.warning}` : (isOk ? 'Completed' : 'Finished with errors'));
        if (typeof opts.onDone === 'function') opts.onDone(evt);
      } else if (evt.type === 'error') {
        if ((restarting || isPanelOp) && /session not found/i.test(String(evt.message || ''))) {
          startHealthRecovery();
          return;
        }
        finished = true;
        stopTimers();
        stopStream();
        const msg = evt.message || 'Operation failed';
        term.log(msg, { level: 'error' });
        term.done({ ok: false, summary: msg });
        markFinished(false, msg);
        if (typeof opts.onError === 'function') opts.onError(evt);
        else if (typeof opts.onDone === 'function') opts.onDone(evt);
      }
    };

    const schedulePoll = (delayMs) => {
      if (finished || recoveringHealth) return;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(pollStatus, delayMs);
    };

    const pollStatus = async () => {
      if (finished || recoveringHealth || pollInFlight || !sid) return;
      pollInFlight = true;
      try {
        const statusUrl = `${window.location.origin}/api/deploy/status?id=${encodeURIComponent(sid)}&since=${nextSeq}&t=${Date.now()}`;
        const res = await fetch(statusUrl, {
          method: 'GET',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: 'no-store',
        });

        if (finished || recoveringHealth) return;

        if (res.ok) {
          netFailures = 0;
          notFoundCount = 0;
          const data = await res.json();
          if (Array.isArray(data.logs)) {
            for (let i = 0; i < data.logs.length; i++) {
              handleEvent(data.logs[i]);
              if (finished || recoveringHealth) return;
            }
          }
          if (typeof data.nextSeq === 'number' && data.nextSeq > nextSeq) {
            nextSeq = data.nextSeq;
          }
          if (!finished && (data.status === 'done' || data.status === 'success')) {
            handleEvent({ type: 'done', ok: true, message: 'Operation completed.' });
            return;
          }
          if (!finished && (data.status === 'error' || data.status === 'failed')) {
            handleEvent({ type: 'error', message: 'Operation finished with errors.' });
            return;
          }
          schedulePoll(es ? 2500 : 1100);
          return;
        }

        if (res.status === 404) {
          notFoundCount++;
          if (restarting || isPanelOp) {
            startHealthRecovery();
            return;
          }
          if (notFoundCount < 3) {
            schedulePoll(1200);
            return;
          }
          finished = true;
          stopTimers();
          stopStream();
          term.log('Stream session ended', { level: 'warn' });
          term.done({ ok: false, summary: 'Stream session ended' });
          markFinished(false, 'Session ended');
          if (typeof opts.onError === 'function') opts.onError({ type: 'error', message: 'Stream session ended' });
          return;
        }

        if (res.status === 401 || res.status === 403) {
          finished = true;
          stopTimers();
          stopStream();
          const msg = res.status === 401 ? 'Authentication expired — please sign in again' : 'Insufficient permissions for stream';
          term.log(msg, { level: 'error' });
          term.done({ ok: false, summary: msg });
          markFinished(false, msg);
          if (typeof opts.onError === 'function') opts.onError({ type: 'error', message: msg });
          return;
        }

        // 502 / 503 / 504 gateway error (common during nginx reload or PM2 restart)
        netFailures++;
        if (restarting || isPanelOp) {
          startHealthRecovery();
          return;
        }
        if (netFailures <= 12) {
          schedulePoll(1300);
          return;
        }
      } catch (_) {
        if (finished || recoveringHealth) return;
        netFailures++;
        if (restarting || isPanelOp) {
          startHealthRecovery();
          return;
        }
        if (netFailures <= 12) {
          schedulePoll(1300);
          return;
        }
      } finally {
        pollInFlight = false;
      }

      if (!finished && !recoveringHealth && netFailures > 12) {
        finished = true;
        stopTimers();
        stopStream();
        term.log('Stream disconnected', { level: 'warn' });
        term.done({ ok: false, summary: 'Stream disconnected' });
        markFinished(false, 'Connection closed');
        if (typeof opts.onError === 'function') opts.onError({ type: 'error', message: 'Stream disconnected' });
      }
    };

    const url = `${window.location.origin}/api/deploy/stream?id=${encodeURIComponent(sid)}&token=${encodeURIComponent(token)}`;
    es = new EventSource(url);

    es.onmessage = (e) => {
      let evt;
      try { evt = JSON.parse(e.data); } catch (_) { return; }
      handleEvent(evt);
    };

    es.onerror = () => {
      if (finished || recoveringHealth) { stopStream(); return; }
      stopStream();
      if (restarting) {
        startHealthRecovery();
        return;
      }
      // Do NOT abort immediately — seamlessly fall back to HTTP status polling
      // (which handles buffered proxies, brief drops, AND panel self-restarts).
      schedulePoll(150);
    };

    // Start background HTTP status sync so buffered reverse proxies never stall live output
    schedulePoll(2000);

    return { term, close, stopStream };
  }

  return { mount, openModal, streamModal };
})();
