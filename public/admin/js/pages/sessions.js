/**
 * ALP - Live Sessions Page Module
 * Card-based session display with real-time updates, filters, detail panel
 * Fully featured with bulk-select mode, inline DOM card updates, and redirect actions.
 */
const SessionsPage = (() => {
  let socketListeners = [];
  let refreshTimer = null;
  let telemetryTimer = null;
  let arrivalTimer = null;
  let shieldFlashTimer = null;
  let manualPingTimer = null;
  let holoCleanup = null;
  let allSessions = [];
  let isInitialLoading = true;
  let cachedWebsites = [];
  let websitesLoaded = false;
  let countryCombo = null;
  let filters = { website: '', country: '', device: '', search: '', status: 'active', hasData: false };
  let pendingHighlightIds = new Set();
  let deflectedBotCount = 0;
  let lastManualPingAt = 0;
  let sonarSoundEnabled = (typeof localStorage !== 'undefined' && localStorage.getItem('alp_sonar_sound') === '1');
  let sonarAudioCtx = null;
  let liveStatsSnap = { loaded: false, todaySessions: 0, todayPageViews: 0 };
  let trackerHealth = {
    scriptChecked: false,
    scriptOk: false,
    apiChecked: false,
    apiOk: false,
    checkedAt: null,
    probeInFlight: false,
    lastProbeAt: 0
  };
  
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

  function buildHoloParticlesHtml() {
    const specs = [
      { x: 22, y: 66, z: 10, dur: 3.8, del: -0.4, sz: 2.5 },
      { x: 76, y: 62, z: -6, dur: 4.4, del: -1.9, sz: 2.0, desktopOnly: true },
      { x: 35, y: 72, z: 22, dur: 3.5, del: -2.7, sz: 2.5 },
      { x: 64, y: 70, z: 16, dur: 4.8, del: -0.9, sz: 2.0, desktopOnly: true },
      { x: 48, y: 58, z: 30, dur: 3.3, del: -1.4, sz: 3.0 },
      { x: 28, y: 52, z: -10, dur: 4.6, del: -3.2, sz: 2.0, desktopOnly: true },
      { x: 71, y: 48, z: 14, dur: 3.9, del: -2.3, sz: 2.5 },
      { x: 54, y: 76, z: 8,  dur: 5.0, del: -4.1, sz: 2.0, desktopOnly: true },
      { x: 41, y: 63, z: 26, dur: 3.6, del: -0.7, sz: 2.5 },
      { x: 82, y: 56, z: 4,  dur: 4.3, del: -2.9, sz: 2.0, desktopOnly: true },
      { x: 18, y: 58, z: 6,  dur: 4.7, del: -1.6, sz: 2.0 },
      { x: 59, y: 54, z: 28, dur: 3.4, del: -3.6, sz: 2.5, desktopOnly: true },
      { x: 46, y: 68, z: 18, dur: 4.1, del: -2.1, sz: 2.5 },
      { x: 67, y: 64, z: -4, dur: 4.9, del: -0.2, sz: 2.0, desktopOnly: true },
      { x: 33, y: 46, z: 12, dur: 3.7, del: -3.9, sz: 2.0 },
      { x: 52, y: 44, z: 34, dur: 4.2, del: -1.1, sz: 2.5, desktopOnly: true }
    ];
    return specs.map(p => (
      `<span class="holo-particle${p.desktopOnly ? ' holo-particle--desktop' : ''}" ` +
      `style="left:${p.x}%;top:${p.y}%;width:${p.sz}px;height:${p.sz}px;--p-z:${p.z}px;animation-duration:${p.dur}s;animation-delay:${p.del}s;"></span>`
    )).join('');
  }

  function initHoloInteractions() {
    if (holoCleanup) {
      holoCleanup();
      holoCleanup = null;
    }

    const emptyEl = document.getElementById('sessions-empty');
    const radarEl = document.getElementById('sessions-empty-radar');
    const stageEl = document.getElementById('holo-stage');
    const pointerEl = document.getElementById('holo-pointer');
    if (!emptyEl) return;

    const finePointerMq = window.matchMedia
      ? window.matchMedia('(hover: hover) and (pointer: fine) and (min-width: 769px)')
      : { matches: false };
    const reducedMotionMq = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : { matches: false };

    let targetRx = 0;
    let targetRy = 0;
    let curRx = 0;
    let curRy = 0;
    let rafId = 0;

    function stopRaf() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function canTilt() {
      return Boolean(
        pointerEl &&
        stageEl &&
        radarEl &&
        finePointerMq.matches &&
        !reducedMotionMq.matches &&
        !document.hidden &&
        emptyEl.style.display !== 'none' &&
        radarEl.style.display !== 'none'
      );
    }

    function stepTilt() {
      rafId = 0;
      if (!pointerEl || document.hidden || reducedMotionMq.matches || !finePointerMq.matches) {
        curRx = 0;
        curRy = 0;
        if (pointerEl) pointerEl.style.transform = '';
        return;
      }
      curRx += (targetRx - curRx) * 0.09;
      curRy += (targetRy - curRy) * 0.09;
      if (Math.abs(targetRx - curRx) < 0.02 && Math.abs(targetRy - curRy) < 0.02) {
        curRx = targetRx;
        curRy = targetRy;
        pointerEl.style.transform = (curRx === 0 && curRy === 0)
          ? ''
          : `rotateX(${curRx.toFixed(2)}deg) rotateY(${curRy.toFixed(2)}deg)`;
        return;
      }
      pointerEl.style.transform = `rotateX(${curRx.toFixed(2)}deg) rotateY(${curRy.toFixed(2)}deg)`;
      rafId = requestAnimationFrame(stepTilt);
    }

    function resetTilt(immediate) {
      targetRx = 0;
      targetRy = 0;
      if (immediate || !finePointerMq.matches || reducedMotionMq.matches || document.hidden) {
        stopRaf();
        curRx = 0;
        curRy = 0;
        if (pointerEl) pointerEl.style.transform = '';
        return;
      }
      if (!rafId && (Math.abs(curRx) > 0.02 || Math.abs(curRy) > 0.02)) {
        rafId = requestAnimationFrame(stepTilt);
      }
    }

    function onPointerMove(e) {
      if (!canTilt()) {
        if (Math.abs(curRx) > 0.02 || Math.abs(curRy) > 0.02) resetTilt(true);
        return;
      }
      const rect = stageEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const nx = Math.max(-1, Math.min(1, (e.clientX - cx) / 260));
      const ny = Math.max(-1, Math.min(1, (e.clientY - cy) / 220));
      targetRx = -ny * 5;
      targetRy = nx * 6;
      if (!rafId) rafId = requestAnimationFrame(stepTilt);
    }

    function syncTabVisibility() {
      const hidden = Boolean(document.hidden);
      emptyEl.classList.toggle('is-tab-hidden', hidden);
      if (hidden) {
        resetTilt(true);
      } else {
        updateSonarTelemetryDOM();
        if (isRadarVisible() && Date.now() - (trackerHealth.lastProbeAt || 0) > 12000) {
          probeTrackerScript(false);
        }
      }
    }

    function onMqChange() {
      if (!finePointerMq.matches || reducedMotionMq.matches) {
        resetTilt(true);
      }
    }

    const onLeave = () => resetTilt(false);
    const onBlur = () => resetTilt(false);

    syncTabVisibility();
    document.addEventListener('visibilitychange', syncTabVisibility);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onBlur);
    if (finePointerMq.addEventListener) finePointerMq.addEventListener('change', onMqChange);
    if (reducedMotionMq.addEventListener) reducedMotionMq.addEventListener('change', onMqChange);

    holoCleanup = () => {
      stopRaf();
      if (pointerEl) pointerEl.style.transform = '';
      emptyEl.classList.remove('is-tab-hidden');
      document.removeEventListener('visibilitychange', syncTabVisibility);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onBlur);
      if (finePointerMq.removeEventListener) finePointerMq.removeEventListener('change', onMqChange);
      if (reducedMotionMq.removeEventListener) reducedMotionMq.removeEventListener('change', onMqChange);
    };
  }

  function parseSessionMs(s) {
    const raw = s && (s.last_activity || s.started_at);
    if (!raw) return NaN;
    const d = (typeof SessionTemplates !== 'undefined' && SessionTemplates.parseDate)
      ? SessionTemplates.parseDate(raw)
      : new Date(raw);
    return d ? d.getTime() : NaN;
  }

  function getLatestSessionMs() {
    let maxMs = -Infinity;
    for (let i = 0; i < allSessions.length; i++) {
      const ms = parseSessionMs(allSessions[i]);
      if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
    }
    return maxMs > 0 ? maxMs : null;
  }

  function formatCheckedAgo(ms) {
    const secs = Math.max(1, Math.floor((Date.now() - ms) / 1000));
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    return `${Math.floor(mins / 60)}h ago`;
  }

  function formatLastSessionAgo(ms) {
    const secs = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (secs < 10) return 'Last session just now';
    if (secs < 60) return `Last session ${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `Last session ${mins} min ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `Last session ${hrs} hr ago`;
    const days = Math.floor(hrs / 24);
    return `Last session ${days} day${days === 1 ? '' : 's'} ago`;
  }

  function isRadarVisible() {
    const empty = document.getElementById('sessions-empty');
    const radarView = document.getElementById('sessions-empty-radar');
    return Boolean(
      empty &&
      radarView &&
      empty.style.display !== 'none' &&
      radarView.style.display !== 'none'
    );
  }

  const REGION_BEARINGS = {
    NA: new Set(['US','CA','MX','PR','DO','JM','GT','CR','PA']),
    SA: new Set(['BR','AR','CL','CO','PE','VE','EC','UY','PY','BO']),
    WEU: new Set(['GB','UK','IE','FR','ES','PT','BE','NL','LU','DE','CH','AT','IT','DK','NO','SE','FI','IS']),
    EEU_MENA: new Set(['PL','CZ','SK','HU','RO','BG','GR','UA','TR','AE','SA','QA','KW','BH','OM','IL','JO','LB','EG','MA','DZ','TN','ZA','NG','KE']),
    APAC: new Set(['IN','PK','BD','LK','TH','VN','MY','SG','ID','PH','CN','HK','TW','KR','JP']),
    OC: new Set(['AU','NZ','FJ'])
  };

  function countryToBearingDeg(code) {
    const c = String(code || '').trim().toUpperCase();
    if (c.length !== 2) return 142;
    if (REGION_BEARINGS.NA.has(c)) return 285;
    if (REGION_BEARINGS.SA.has(c)) return 228;
    if (REGION_BEARINGS.WEU.has(c)) return 26;
    if (REGION_BEARINGS.EEU_MENA.has(c)) return 68;
    if (REGION_BEARINGS.APAC.has(c)) return 112;
    if (REGION_BEARINGS.OC.has(c)) return 152;
    return (c.charCodeAt(0) * 31 + c.charCodeAt(1) * 17) % 360;
  }

  function bearingToDishPercent(deg, radiusPct = 31) {
    const rad = (deg * Math.PI) / 180;
    return {
      left: (50 + radiusPct * Math.sin(rad)).toFixed(2),
      top: (50 - radiusPct * Math.cos(rad)).toFixed(2)
    };
  }

  function playSonarTone(kind = 'arrival') {
    if (!sonarSoundEnabled && kind !== 'toggle') return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!sonarAudioCtx) sonarAudioCtx = new Ctx();
      if (sonarAudioCtx.state === 'suspended') {
        sonarAudioCtx.resume().catch(() => {});
      }
      const now = sonarAudioCtx.currentTime;
      const makeNote = (freq, startOffset, dur, peakGain) => {
        const osc = sonarAudioCtx.createOscillator();
        const gain = sonarAudioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(gain);
        gain.connect(sonarAudioCtx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.02);
      };
      if (kind === 'toggle') {
        makeNote(660, 0, 0.09, 0.035);
      } else if (kind === 'manual') {
        makeNote(520, 0, 0.24, 0.045);
      } else {
        makeNote(880, 0, 0.34, 0.055);
        makeNote(1320, 0.085, 0.36, 0.048);
      }
    } catch {}
  }

  function getArmedWebsites() {
    const pool = filters.website
      ? cachedWebsites.filter(w => String(w.id) === String(filters.website))
      : cachedWebsites;
    return pool.filter(w => w.is_active !== 0 && w.is_active !== false);
  }

  function renderHoloSiteNodes() {
    const host = document.getElementById('holo-site-nodes');
    if (host) {
      const active = getArmedWebsites().slice(0, 12);
      host.innerHTML = active.map((w, idx) => {
        const pos = bearingToDishPercent((idx * 360) / active.length, 45);
        const col = /^#[0-9a-fA-F]{3,8}$/.test(w.color || '') ? w.color : 'var(--sonar-color)';
        return `<span class="holo-site-node" style="left:${pos.left}%;top:${pos.top}%;--site-col:${col};"></span>`;
      }).join('');
    }
    updateSonarTelemetryDOM();
  }

  function triggerShieldDeflection(payload) {
    if (!payload || payload.action === 'allowed') return;
    if (filters.website && payload.websiteId && String(payload.websiteId) !== String(filters.website)) {
      return;
    }
    deflectedBotCount += Math.max(1, Number(payload.count) || 1);
    updateSonarTelemetryDOM();

    const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (!isRadarVisible() || reducedMotion || (typeof document !== 'undefined' && document.hidden)) return;

    const orientEl = document.getElementById('holo-shield-orient');
    const arcEl = document.getElementById('holo-shield-arc');
    if (!orientEl || !arcEl) return;

    const deg = countryToBearingDeg(payload.country);
    orientEl.style.transform = `rotateZ(${deg}deg)`;
    arcEl.classList.remove('is-flashing');
    void arcEl.offsetWidth;
    arcEl.classList.add('is-flashing');
    if (shieldFlashTimer) clearTimeout(shieldFlashTimer);
    shieldFlashTimer = setTimeout(() => {
      shieldFlashTimer = null;
      arcEl.classList.remove('is-flashing');
    }, 900);
  }

  function triggerManualPing() {
    const now = Date.now();
    if (now - lastManualPingAt < 1500) return;
    lastManualPingAt = now;

    const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const waveEl = document.getElementById('holo-manual-wave');
    if (waveEl && !reducedMotion) {
      waveEl.classList.remove('is-pinging');
      void waveEl.offsetWidth;
      waveEl.classList.add('is-pinging');
      if (manualPingTimer) clearTimeout(manualPingTimer);
      manualPingTimer = setTimeout(() => {
        manualPingTimer = null;
        waveEl.classList.remove('is-pinging');
      }, 760);
    }

    if (sonarSoundEnabled) playSonarTone('manual');
    probeTrackerScript(true);
    loadSessions();
  }

  function applyArrivalLockOn(arrivedId) {
    const sess = (arrivedId && allSessions.find(s => s.id === arrivedId)) || getFilteredSessions()[0] || null;
    const targetEl = document.getElementById('holo-arrival-target');
    if (targetEl) {
      const deg = countryToBearingDeg(sess && sess.country);
      const pos = bearingToDishPercent(deg, 31);
      targetEl.style.left = `${pos.left}%`;
      targetEl.style.top = `${pos.top}%`;
    }
    const tagEl = document.getElementById('sonar-arrival-tag');
    if (tagEl && sess) {
      const cCode = String(sess.country || '').trim().toUpperCase() || 'LIVE';
      const devRaw = String(sess.device || 'Visitor');
      const dev = devRaw.charAt(0).toUpperCase() + devRaw.slice(1);
      const pg = String(sess.current_page || '/').slice(0, 26);
      tagEl.textContent = `◉ Signal locked · ${cCode} · ${dev} · ${pg}`;
      tagEl.style.display = 'inline-flex';
    }
    if (sonarSoundEnabled) playSonarTone('arrival');
  }

  function cancelArrival() {
    if (arrivalTimer) {
      clearTimeout(arrivalTimer);
      arrivalTimer = null;
    }
    const empty = document.getElementById('sessions-empty');
    if (empty) empty.classList.remove('is-arriving');
    const tagEl = document.getElementById('sonar-arrival-tag');
    if (tagEl) {
      tagEl.style.display = 'none';
      tagEl.textContent = '';
    }
  }

  function updateSonarTelemetryDOM() {
    const connRow = document.getElementById('sonar-conn-status');
    const connText = document.getElementById('sonar-conn-text');
    const lastEl = document.getElementById('sonar-last-session');
    const dailyEl = document.getElementById('sonar-daily-stats');
    const warnEl = document.getElementById('sonar-sites-warn');
    const shieldEl = document.getElementById('sonar-shield-pill');
    const audioBtn = document.getElementById('sonar-audio-btn');

    if (connRow && connText) {
      if (!trackerHealth.scriptChecked || !trackerHealth.apiChecked || !trackerHealth.checkedAt) {
        connRow.style.display = 'none';
      } else {
        const socketOk = Boolean(window.ALPSocket && window.ALPSocket.connected);
        const ago = formatCheckedAgo(trackerHealth.checkedAt);
        let stateCls = 'is-ok';
        let label = `Tracker connected · checked ${ago}`;
        if (!trackerHealth.scriptOk || !trackerHealth.apiOk) {
          stateCls = 'is-err';
          label = `Tracker unreachable · checked ${ago}`;
        } else if (!socketOk) {
          stateCls = 'is-warn';
          label = `Live stream reconnecting · checked ${ago}`;
        }
        connRow.className = `sonar-conn-status ${stateCls}`;
        connText.textContent = label;
        connRow.style.display = 'inline-flex';
      }
    }

    if (lastEl) {
      const latestMs = getLatestSessionMs();
      if (!latestMs) {
        lastEl.style.display = 'none';
        lastEl.textContent = '';
      } else {
        lastEl.textContent = formatLastSessionAgo(latestMs);
        lastEl.style.display = 'block';
      }
    }

    const armedCount = getArmedWebsites().length;

    if (dailyEl) {
      if (liveStatsSnap.loaded) {
        const sLabel = `Today: ${liveStatsSnap.todaySessions} session${liveStatsSnap.todaySessions === 1 ? '' : 's'}`;
        const vLabel = `${liveStatsSnap.todayPageViews} view${liveStatsSnap.todayPageViews === 1 ? '' : 's'}`;
        const wLabel = websitesLoaded ? ` · ${armedCount} site${armedCount === 1 ? '' : 's'} armed` : '';
        dailyEl.textContent = `${sLabel} · ${vLabel}${wLabel}`;
        dailyEl.style.display = 'block';
      } else if (websitesLoaded) {
        dailyEl.textContent = `${armedCount} active site${armedCount === 1 ? '' : 's'} armed`;
        dailyEl.style.display = 'block';
      } else {
        dailyEl.style.display = 'none';
      }
    }

    if (warnEl) {
      if (websitesLoaded && armedCount === 0) {
        warnEl.textContent = '⚠ No active websites armed';
        warnEl.style.display = 'inline-flex';
      } else {
        warnEl.style.display = 'none';
      }
    }

    if (shieldEl) {
      if (deflectedBotCount > 0) {
        shieldEl.textContent = `🛡 ${deflectedBotCount} bot${deflectedBotCount === 1 ? '' : 's'} deflected`;
        shieldEl.style.display = 'inline-flex';
      } else {
        shieldEl.style.display = 'none';
      }
    }

    if (audioBtn) {
      audioBtn.classList.toggle('is-on', sonarSoundEnabled);
      audioBtn.setAttribute('aria-pressed', sonarSoundEnabled ? 'true' : 'false');
      audioBtn.textContent = sonarSoundEnabled ? '🔊 Sound on' : '🔇 Sound off';
    }
  }

  async function probeTrackerScript(force = false) {
    if (typeof fetch !== 'function') return;
    if (!force && typeof document !== 'undefined' && document.hidden) return;
    if (trackerHealth.probeInFlight) return;
    if (!force && (Date.now() - trackerHealth.lastProbeAt) < 8000) return;

    trackerHealth.probeInFlight = true;
    try {
      const res = await fetch('/tracker.js', { method: 'HEAD', cache: 'no-store' });
      trackerHealth.scriptChecked = true;
      trackerHealth.scriptOk = Boolean(res && res.ok);
    } catch {
      trackerHealth.scriptChecked = true;
      trackerHealth.scriptOk = false;
    } finally {
      trackerHealth.lastProbeAt = Date.now();
      trackerHealth.probeInFlight = false;
      if (trackerHealth.apiChecked) {
        trackerHealth.checkedAt = Date.now();
      }
      updateSonarTelemetryDOM();
    }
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

        <!-- Filters (minimized by default on phones <= 768px) -->
        <button type="button" class="sessions-filter-toggle" id="sessions-filter-toggle" aria-expanded="false" aria-controls="filter-bar">
          <span class="sft-left">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
            <span>Filters</span>
            <span class="sft-badge" id="sessions-filter-badge" style="display:none;"></span>
          </span>
          <svg class="sft-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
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
            <div class="holo-stage-wrap">
              <div class="holo-stage" id="holo-stage" aria-hidden="true">
                <div class="holo-float">
                  <div class="holo-pointer" id="holo-pointer">
                    <div class="holo-table">

                    <!-- Contact shadow underneath (z = -32px) -->
                    <div class="holo-z" style="transform:translateZ(-32px);">
                      <div class="holo-enter holo-contact-shadow" style="--enter-delay:60ms;"></div>
                    </div>

                    <!-- Under-bezel soft glow & reflection (z = -28px) -->
                    <div class="holo-z" style="transform:translateZ(-28px);">
                      <div class="holo-enter holo-reflection" style="--enter-delay:200ms;">
                        <svg class="sonar-svg" viewBox="0 0 240 240" focusable="false" aria-hidden="true">
                          <circle class="holo-reflect-outer" cx="120" cy="120" r="112" />
                          <circle class="holo-reflect-inner" cx="120" cy="120" r="88" />
                        </svg>
                      </div>
                    </div>

                    <!-- Stacked bezel depth rings (-20px .. 0px) for visible 3D rim with side wall -->
                    <div class="holo-bezel-stack">
                      <div class="holo-z" style="transform:translateZ(-20px);"><div class="holo-enter holo-bezel-ring holo-bezel-d5" style="--enter-delay:240ms;"></div></div>
                      <div class="holo-z" style="transform:translateZ(-16px);"><div class="holo-enter holo-bezel-ring holo-bezel-d4" style="--enter-delay:220ms;"></div></div>
                      <div class="holo-z" style="transform:translateZ(-12px);"><div class="holo-enter holo-bezel-ring holo-bezel-d3" style="--enter-delay:200ms;"></div></div>
                      <div class="holo-z" style="transform:translateZ(-8px);"><div class="holo-enter holo-bezel-ring holo-bezel-d2" style="--enter-delay:180ms;"></div></div>
                      <div class="holo-z" style="transform:translateZ(-4px);"><div class="holo-enter holo-bezel-ring holo-bezel-d1" style="--enter-delay:160ms;"></div></div>
                      <div class="holo-z" style="transform:translateZ(0px);"><div class="holo-enter holo-bezel-ring holo-bezel-top" style="--enter-delay:140ms;"></div></div>
                    </div>

                    <!-- Recessed dish surface (z = +2px) -->
                    <div class="holo-z" style="transform:translateZ(2px);">
                      <div class="holo-enter holo-dish-recess" style="--enter-delay:130ms;"></div>
                    </div>

                    <!-- Floating range grid & crosshairs (z = +6px) -->
                    <div class="holo-z" style="transform:translateZ(6px);">
                      <div class="holo-enter holo-layer-fill" style="--enter-delay:80ms;">
                        <svg class="sonar-svg" viewBox="0 0 240 240" focusable="false" aria-hidden="true">
                          <circle class="sonar-outer-ring" cx="120" cy="120" r="108" />
                          <circle class="sonar-range-ring" cx="120" cy="120" r="81" />
                          <circle class="sonar-range-ring" cx="120" cy="120" r="54" />
                          <circle class="sonar-range-ring" cx="120" cy="120" r="27" />
                          <line class="sonar-crosshair" x1="12" y1="120" x2="228" y2="120" />
                          <line class="sonar-crosshair" x1="120" y1="12" x2="120" y2="228" />
                        </svg>
                      </div>
                    </div>

                    <!-- Expanding center ripple rings (z = +10px) -->
                    <div class="holo-z" style="transform:translateZ(10px);">
                      <div class="holo-enter holo-layer-fill" style="--enter-delay:40ms;">
                        <span class="holo-ripple"></span>
                        <span class="holo-ripple holo-ripple-2"></span>
                      </div>
                    </div>

                    <!-- Blip reflections below dish (z = +4px) -->
                    <div class="holo-z" style="transform:translateZ(4px);">
                      <div class="holo-blip-anchor" style="left:67.80%;top:37.07%;">
                        <span class="holo-blip-reflect" style="animation-delay:-4.250s;"></span>
                      </div>
                      <div class="holo-blip-anchor" style="left:59.06%;top:83.81%;">
                        <span class="holo-blip-reflect" style="animation-delay:-2.708s;"></span>
                      </div>
                      <div class="holo-blip-anchor" style="left:23.69%;top:40.42%;">
                        <span class="holo-blip-reflect" style="animation-delay:-0.972s;"></span>
                      </div>
                    </div>

                    <!-- Floating sweep cone + glowing leading edge + 3D blip stems (z = +14px) -->
                    <div class="holo-z" style="transform:translateZ(14px);">
                      <div class="holo-dish-inner">
                        <div class="holo-enter holo-layer-fill" style="--enter-delay:150ms;">
                          <div class="sonar-rotor">
                            <div class="sonar-cone"></div>
                            <div class="sonar-beam"></div>
                          </div>
                        </div>
                        <div class="holo-blip-anchor" style="left:67.80%;top:37.07%;">
                          <span class="sonar-blip" style="animation-delay:-4.250s;"></span>
                          <span class="holo-blip-spike" style="animation-delay:-4.250s;"></span>
                          <span class="holo-blip-spike holo-blip-spike-cross" style="animation-delay:-4.250s;"></span>
                        </div>
                        <div class="holo-blip-anchor" style="left:59.06%;top:83.81%;">
                          <span class="sonar-blip" style="animation-delay:-2.708s;"></span>
                          <span class="holo-blip-spike" style="animation-delay:-2.708s;"></span>
                          <span class="holo-blip-spike holo-blip-spike-cross" style="animation-delay:-2.708s;"></span>
                        </div>
                        <div class="holo-blip-anchor" style="left:23.69%;top:40.42%;">
                          <span class="sonar-blip" style="animation-delay:-0.972s;"></span>
                          <span class="holo-blip-spike" style="animation-delay:-0.972s;"></span>
                          <span class="holo-blip-spike holo-blip-spike-cross" style="animation-delay:-0.972s;"></span>
                        </div>
                        <!-- Real incoming session arrival pulse, manual ping wave & bright target blip -->
                        <span class="holo-arrival-pulse"></span>
                        <span class="holo-manual-wave" id="holo-manual-wave"></span>
                        <div class="holo-arrival-target" id="holo-arrival-target" style="left:66%;top:60%;">
                          <span class="holo-arrival-ring"></span>
                          <span class="holo-arrival-dot"></span>
                          <span class="holo-arrival-spike"></span>
                          <span class="holo-arrival-spike holo-arrival-spike-cross"></span>
                        </div>
                      </div>
                    </div>

                    <!-- Glass dome cover with fresnel edge (z = +16px) -->
                    <div class="holo-z" style="transform:translateZ(16px);">
                      <div class="holo-enter holo-glass-dome" style="--enter-delay:260ms;"></div>
                    </div>

                    <!-- Floating counter-rotating outer compass tick ring (z = +18px) -->
                    <div class="holo-z" style="transform:translateZ(18px);">
                      <div class="holo-enter holo-layer-fill" style="--enter-delay:250ms;">
                        <div class="holo-ticks-rotor">
                          <svg class="sonar-svg" viewBox="0 0 240 240" focusable="false" aria-hidden="true">
                            <circle class="holo-ticks-ring" cx="120" cy="120" r="108" />
                            ${buildSonarTicksSvg()}
                          </svg>
                        </div>
                      </div>
                    </div>

                    <!-- Active armed website perimeter nodes (z = +20px) -->
                    <div class="holo-z" style="transform:translateZ(20px);">
                      <div class="holo-enter holo-layer-fill" id="holo-site-nodes" style="--enter-delay:260ms;"></div>
                    </div>

                    <!-- Perimeter anti-bot shield deflection arc (z = +22px) -->
                    <div class="holo-z" style="transform:translateZ(22px);">
                      <div class="holo-shield-orient" id="holo-shield-orient">
                        <div class="holo-shield-arc" id="holo-shield-arc">
                          <svg class="sonar-svg" viewBox="0 0 240 240" focusable="false" aria-hidden="true">
                            <circle class="holo-shield-stroke" cx="120" cy="120" r="111" transform="rotate(-122 120 120)" />
                          </svg>
                        </div>
                      </div>
                    </div>

                    <!-- Rim light accent (z = +1px) -->
                    <div class="holo-z" style="transform:translateZ(1px);">
                      <div class="holo-enter holo-rim-light" style="--enter-delay:120ms;"></div>
                    </div>

                    <!-- Two thin 3D orbit rings at contrasting angles with orbiting light beads -->
                    <div class="holo-orbit-plane holo-orbit-plane-1">
                      <div class="holo-enter holo-orbit-track" style="--enter-delay:280ms;">
                        <div class="holo-orbit-spinner holo-orbit-spinner-1">
                          <span class="holo-orbit-light"></span>
                        </div>
                      </div>
                    </div>
                    <div class="holo-orbit-plane holo-orbit-plane-2">
                      <div class="holo-enter holo-orbit-track" style="--enter-delay:310ms;">
                        <div class="holo-orbit-spinner holo-orbit-spinner-2">
                          <span class="holo-orbit-light"></span>
                        </div>
                      </div>
                    </div>

                    <!-- Center pulsing core & perpendicular (+Z) vertical light beam -->
                    <div class="holo-z holo-core-wrap" style="transform:translateZ(15px);">
                      <span class="holo-core-halo"></span>
                      <span class="holo-core-dot"></span>
                      <span class="holo-vbeam"></span>
                      <span class="holo-vbeam holo-vbeam-cross"></span>
                    </div>
                  </div>

                  <!-- Upward-drifting holographic particles (16 desktop / 8 mobile) -->
                  <div class="holo-particles">
                    ${buildHoloParticlesHtml()}
                  </div>
                </div>
              </div>
              </div>
              <button type="button" class="holo-ping-hit" id="holo-ping-btn" aria-label="Ping tracker now" title="Tap core to ping tracker now"></button>
            </div>
            <p class="sonar-status-label">Listening for visitors…</p>
            <div class="sonar-telemetry" aria-live="off">
              <p class="sonar-arrival-tag" id="sonar-arrival-tag" style="display:none;"></p>
              <p class="sonar-conn-status is-ok" id="sonar-conn-status" style="display:none;">
                <span class="sonar-conn-dot" aria-hidden="true"></span>
                <span id="sonar-conn-text"></span>
              </p>
              <p class="sonar-last-session" id="sonar-last-session" style="display:none;"></p>
              <p class="sonar-daily-stats" id="sonar-daily-stats" style="display:none;"></p>
              <div class="sonar-hud-pills">
                <span class="sonar-sites-warn" id="sonar-sites-warn" style="display:none;"></span>
                <span class="sonar-shield-pill" id="sonar-shield-pill" style="display:none;"></span>
                <button type="button" class="sonar-audio-btn${sonarSoundEnabled ? ' is-on' : ''}" id="sonar-audio-btn" aria-pressed="${sonarSoundEnabled ? 'true' : 'false'}">${sonarSoundEnabled ? '🔊 Sound on' : '🔇 Sound off'}</button>
              </div>
            </div>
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
  function updateMobileFilterBadge() {
    const badge = document.getElementById('sessions-filter-badge');
    const toggleBtn = document.getElementById('sessions-filter-toggle');
    if (!badge) return;
    let count = 0;
    if (filters.search && filters.search.trim()) count++;
    if (filters.status !== 'active') count++;
    if (filters.website) count++;
    if (filters.country) count++;
    if (filters.device) count++;
    if (filters.hasData) count++;
    badge.textContent = count > 0 ? `${count} active` : '';
    badge.style.display = count > 0 ? 'inline-flex' : 'none';
    if (toggleBtn) toggleBtn.classList.toggle('has-active-filters', count > 0);
  }

  function flushPendingHighlights() {
    if (pendingHighlightIds.size === 0) return;
    const ids = Array.from(pendingHighlightIds);
    pendingHighlightIds.clear();
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      ids.forEach(sid => {
        const el = document.querySelector(`.session-card[data-session-id="${sid}"], .sess-row[data-sess-id="${sid}"]`);
        if (el) {
          el.classList.add('alp-new-row', 'is-new');
          setTimeout(() => el.classList.remove('alp-new-row', 'is-new'), 2000);
        }
      });
    });
  }

  function renderSessionsGrid(opts = {}) {
    const grid = document.getElementById('sessions-grid');
    const empty = document.getElementById('sessions-empty');
    const radarView = document.getElementById('sessions-empty-radar');
    const filteredView = document.getElementById('sessions-empty-filtered');
    if (!grid) return;

    updateMobileFilterBadge();

    if (!opts.allowArrival && !opts.fromArrivalDone && arrivalTimer) {
      cancelArrival();
    }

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
      cancelArrival();
      pendingHighlightIds.clear();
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
        if (!isFilteredEmpty) renderHoloSiteNodes();
      }
      return;
    }

    if (opts.arrivedId) pendingHighlightIds.add(opts.arrivedId);

    if (opts.allowArrival) {
      if (arrivalTimer) return;
      const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (empty && isRadarVisible() && !reducedMotion && !document.hidden) {
        applyArrivalLockOn(opts.arrivedId);
        empty.classList.add('is-arriving');
        arrivalTimer = setTimeout(() => {
          arrivalTimer = null;
          if (empty) empty.classList.remove('is-arriving');
          const tagEl = document.getElementById('sonar-arrival-tag');
          if (tagEl) { tagEl.style.display = 'none'; tagEl.textContent = ''; }
          renderSessionsGrid({ fromArrivalDone: true });
        }, 680);
        return;
      } else if (sonarSoundEnabled && isRadarVisible()) {
        playSonarTone('arrival');
      }
    }

    cancelArrival();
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
      flushPendingHighlights();
      return;
    }

    grid.className = 'sessions-grid';
    grid.style.display = '';
    grid.innerHTML = filtered.map(s => SessionTemplates.renderSessionCard(s, selectedSessionIds, isSelectMode)).join('');
    flushPendingHighlights();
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
    const wasInitial = isInitialLoading;
    probeTrackerScript(wasInitial);
    try {
      const data = await window.ALPApi.getSessions();
      allSessions = data.sessions || data || [];
      trackerHealth.apiChecked = true;
      trackerHealth.apiOk = true;
      if (trackerHealth.scriptChecked) trackerHealth.checkedAt = Date.now();
      isInitialLoading = false;
      renderSessionsGrid({ allowArrival: !wasInitial });
      updateSonarTelemetryDOM();
      populateFilters();
    } catch (err) {
      console.error('Failed to load sessions:', err);
      trackerHealth.apiChecked = true;
      trackerHealth.apiOk = false;
      if (trackerHealth.scriptChecked) trackerHealth.checkedAt = Date.now();
      isInitialLoading = false;
      renderSessionsGrid();
      updateSonarTelemetryDOM();
    }
  }

  async function loadWebsites() {
    try {
      const data = await window.ALPApi.getWebsites();
      const websites = data.websites || data || [];
      cachedWebsites = websites;
      websitesLoaded = true;
      renderHoloSiteNodes();
      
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

    // Mobile filter collapse toggle
    const filterToggleBtn = document.getElementById('sessions-filter-toggle');
    const filterBarEl = document.getElementById('filter-bar');
    if (filterToggleBtn && filterBarEl) {
      filterToggleBtn.addEventListener('click', () => {
        const isOpen = filterBarEl.classList.toggle('is-mobile-open');
        filterToggleBtn.classList.toggle('is-open', isOpen);
        filterToggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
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

    initHoloInteractions();

    const pingHitBtn = document.getElementById('holo-ping-btn');
    if (pingHitBtn) {
      pingHitBtn.addEventListener('click', triggerManualPing);
    }

    const sonarAudioBtn = document.getElementById('sonar-audio-btn');
    if (sonarAudioBtn) {
      sonarAudioBtn.addEventListener('click', () => {
        sonarSoundEnabled = !sonarSoundEnabled;
        try { localStorage.setItem('alp_sonar_sound', sonarSoundEnabled ? '1' : '0'); } catch {}
        updateSonarTelemetryDOM();
        if (sonarSoundEnabled) playSonarTone('toggle');
      });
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
        if (trackerHealth.scriptChecked && trackerHealth.apiChecked) {
          trackerHealth.checkedAt = Date.now();
        }
        const exists = allSessions.find(s => s.id === session.id);
        if (!exists) {
          if (liveStatsSnap.loaded) liveStatsSnap.todaySessions++;
          allSessions.unshift(session);
          renderSessionsGrid({ allowArrival: true, arrivedId: session.id });
        }
      };
      window.ALPSocket.on('admin:session:new', onNewSession);
      socketListeners.push(['admin:session:new', onNewSession]);

      const onSessionUpdate = (payload) => {
        isInitialLoading = false;
        if (trackerHealth.scriptChecked && trackerHealth.apiChecked) {
          trackerHealth.checkedAt = Date.now();
        }
        // Polling sends the full sessions array; WebSocket sends a single object.
        if (Array.isArray(payload)) {
          let addedId = null;
          payload.forEach(s => {
            const idx = allSessions.findIndex(x => x.id === s.id);
            if (idx >= 0) allSessions[idx] = { ...allSessions[idx], ...s };
            else {
              allSessions.unshift(s);
              if (!addedId) addedId = s.id;
            }
          });
          renderSessionsGrid({ allowArrival: true, arrivedId: addedId || undefined });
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
            const arrived = (!wasActive && nowActive) || (filters.hasData && !hadData && nowHasData);
            renderSessionsGrid({ allowArrival: arrived, arrivedId: arrived ? session.id : undefined });
          } else {
            updateSessionCardDOM(allSessions[idx]);
          }
        } else {
          allSessions.unshift(session);
          renderSessionsGrid({ allowArrival: true, arrivedId: session.id });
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
            allSessions[idx] = { ...allSessions[idx], is_active: 0, last_activity: new Date().toISOString() };
          }
          renderSessionsGrid();
        }, 500);
      };
      window.ALPSocket.on('admin:session:end', onSessionEnd);
      socketListeners.push(['admin:session:end', onSessionEnd]);

      const onSessionsCleared = () => {
        allSessions = [];
        renderSessionsGrid();
        updateSonarTelemetryDOM();
        window.showToast('All sessions have been cleared', 'info');
      };
      window.ALPSocket.on('admin:sessions:cleared', onSessionsCleared);
      socketListeners.push(['admin:sessions:cleared', onSessionsCleared]);

      const onStatsTick = (stats) => {
        if (stats && typeof stats === 'object') {
          liveStatsSnap = {
            loaded: true,
            todaySessions: Number(stats.todaySessions) || 0,
            todayPageViews: Number(stats.todayPageViews) || 0
          };
        }
        if (trackerHealth.scriptChecked && trackerHealth.apiChecked) {
          trackerHealth.checkedAt = Date.now();
        }
        if (isRadarVisible()) updateSonarTelemetryDOM();
      };
      window.ALPSocket.on('admin:stats', onStatsTick);
      socketListeners.push(['admin:stats', onStatsTick]);

      const onAntibotPulse = (payload) => {
        triggerShieldDeflection(payload);
      };
      window.ALPSocket.on('admin:antibot:pulse', onAntibotPulse);
      socketListeners.push(['admin:antibot:pulse', onAntibotPulse]);

      const onDisconnect = () => {
        if (isRadarVisible()) updateSonarTelemetryDOM();
      };
      window.ALPSocket.on('disconnect', onDisconnect);
      socketListeners.push(['disconnect', onDisconnect]);

      const onConnect = () => {
        console.log('[SessionsPage] Socket connected/reconnected. Reloading sessions to sync.');
        if (isRadarVisible()) updateSonarTelemetryDOM();
        loadSessions();
      };
      window.ALPSocket.on('connect', onConnect);
      socketListeners.push(['connect', onConnect]);

      try { window.ALPSocket.getLiveStats?.(); } catch {}
    }

    // Live 1s elapsed-time ticker while radar is visible & tab active
    telemetryTimer = setInterval(() => {
      if (typeof document !== 'undefined' && !document.hidden && isRadarVisible()) {
        updateSonarTelemetryDOM();
      }
    }, 1000);

    // Auto-refresh fallback (safeguard)
    refreshTimer = setInterval(loadSessions, 12000);
  }

  function destroy() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (telemetryTimer) { clearInterval(telemetryTimer); telemetryTimer = null; }
    if (shieldFlashTimer) { clearTimeout(shieldFlashTimer); shieldFlashTimer = null; }
    if (manualPingTimer) { clearTimeout(manualPingTimer); manualPingTimer = null; }
    cancelArrival();
    pendingHighlightIds.clear();
    if (holoCleanup) { holoCleanup(); holoCleanup = null; }
    if (sonarAudioCtx) {
      try { sonarAudioCtx.close(); } catch {}
      sonarAudioCtx = null;
    }
    if (window.ALPSocket) {
      socketListeners.forEach(([ev, fn]) => window.ALPSocket.off(ev, fn));
    }
    socketListeners = [];
    allSessions = [];
    isInitialLoading = true;
    cachedWebsites = [];
    websitesLoaded = false;
    deflectedBotCount = 0;
    lastManualPingAt = 0;
    liveStatsSnap = { loaded: false, todaySessions: 0, todayPageViews: 0 };
    countryCombo = null;
    selectedSessionIds.clear();
    isSelectMode = false;
    filters = { website: '', country: '', device: '', search: '', status: 'active', hasData: false };
    trackerHealth = {
      scriptChecked: false,
      scriptOk: false,
      apiChecked: false,
      apiOk: false,
      checkedAt: null,
      probeInFlight: false,
      lastProbeAt: 0
    };
  }

  return { render, init, destroy, loadSessions, showRedirectModal };
})();

if (typeof window !== 'undefined') {
  window.SessionsPage = SessionsPage;
}
