import { useEffect, useMemo, useState } from 'react';
import './DisclosureMonitor.css';

function splitRemaining(ms) {
  const clamped = Math.max(0, ms || 0);
  const totalSeconds = Math.floor(clamped / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { days, hours, minutes, seconds };
}

function pad2(n) {
  return String(Math.max(0, n | 0)).padStart(2, '0');
}

function formatDisplayDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export default function DisclosureMonitor({
  apiBaseUrl = import.meta.env.VITE_ALP_PUBLIC_API || '',
  apiKey = import.meta.env.VITE_ALP_FEED_KEY || '',
  brandName = 'SSUN',
  brandSubtitle = 'DISCLOSURE MONITOR'
}) {
  const [feed, setFeed] = useState({
    stats: { trackedCompanies: 0, activeCountdowns: 0, publishedArchives: 0, totalSizeFormatted: '0 B', totalViews: 0 },
    counts: { all: 0, countdown: 0, published: 0 },
    items: []
  });
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeDossier, setActiveDossier] = useState(null);
  const [dossierLoading, setDossierLoading] = useState(false);

  const cleanBase = String(apiBaseUrl || '').replace(/\/+$/, '');

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const headers = {};
        if (apiKey) headers['X-API-Key'] = apiKey;
        const res = await fetch(`${cleanBase}/api/public/companies`, { headers });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load disclosures');
        if (cancelled) return;
        if (data.serverTime) {
          setClockOffsetMs(new Date(data.serverTime).getTime() - Date.now());
        }
        setFeed({
          stats: data.stats || {},
          counts: data.counts || {},
          items: data.items || []
        });
      } catch (err) {
        if (!cancelled) setError(err.message || 'Network error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [cleanBase, apiKey]);

  const syncedNow = nowMs + clockOffsetMs;

  const normalizedItems = useMemo(() => {
    return (feed.items || []).map(item => {
      const releaseMs = item.release_at ? new Date(item.release_at).getTime() : null;
      let effectiveStatus = item.status;
      if (effectiveStatus === 'countdown' && item.auto_publish && releaseMs != null && releaseMs <= syncedNow) {
        effectiveStatus = 'published';
      }
      const remainingMs = effectiveStatus === 'countdown' && releaseMs != null
        ? Math.max(0, releaseMs - syncedNow)
        : 0;
      return { ...item, effectiveStatus, remainingMs };
    });
  }, [feed.items, syncedNow]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = normalizedItems.filter(item => {
      if (statusFilter !== 'all' && item.effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sector.toLowerCase().includes(q) ||
        item.reference_id.toLowerCase().includes(q) ||
        item.location.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'oldest') return new Date(a.disclosed_at) - new Date(b.disclosed_at);
      if (sortBy === 'views') return b.views_count - a.views_count;
      if (sortBy === 'size') return b.size_bytes - a.size_bytes;
      if (sortBy === 'ending_soon') {
        if (a.effectiveStatus !== b.effectiveStatus) return a.effectiveStatus === 'countdown' ? -1 : 1;
        return (a.remainingMs || Number.MAX_SAFE_INTEGER) - (b.remainingMs || Number.MAX_SAFE_INTEGER);
      }
      return new Date(b.disclosed_at) - new Date(a.disclosed_at);
    });
  }, [normalizedItems, statusFilter, search, sortBy]);

  async function handleInspectDossier(item) {
    setDossierLoading(true);
    setActiveDossier(item);
    try {
      const headers = {};
      if (apiKey) headers['X-API-Key'] = apiKey;
      const res = await fetch(`${cleanBase}/api/public/companies/${encodeURIComponent(item.reference_id)}`, { headers });
      const data = await res.json();
      if (res.ok && data.item) {
        setActiveDossier(data.item);
        setFeed(prev => ({
          ...prev,
          items: prev.items.map(x => x.id === data.item.id ? { ...x, views_count: data.item.views_count } : x)
        }));
      }
    } catch {
      // Keep preview data open if detail request fails silently
    } finally {
      setDossierLoading(false);
    }
  }

  return (
    <div className="dm-root">
      <header className="dm-header">
        <div className="dm-brand">
          <span className="dm-brand-dot" aria-hidden="true" />
          <div>
            <div className="dm-brand-title">{brandName}</div>
            <div className="dm-brand-sub">{brandSubtitle}</div>
          </div>
        </div>
      </header>

      <main className="dm-container">
        <section className="dm-kpis">
          <div className="dm-kpi-card">
            <div className="dm-kpi-num">{feed.stats.trackedCompanies ?? normalizedItems.length}</div>
            <div className="dm-kpi-lbl">TRACKED COMPANIES</div>
          </div>
          <div className="dm-kpi-card">
            <div className="dm-kpi-num dm-num-red">{normalizedItems.filter(i => i.effectiveStatus === 'countdown').length}</div>
            <div className="dm-kpi-lbl">ACTIVE COUNTDOWN</div>
          </div>
          <div className="dm-kpi-card">
            <div className="dm-kpi-num dm-num-green">{normalizedItems.filter(i => i.effectiveStatus === 'published').length}</div>
            <div className="dm-kpi-lbl">PUBLISHED ARCHIVE</div>
          </div>
          <div className="dm-kpi-card">
            <div className="dm-kpi-num">{feed.stats.totalSizeFormatted || '0 B'}</div>
            <div className="dm-kpi-lbl">{Number(feed.stats.totalViews || 0).toLocaleString()} VIEWS</div>
          </div>
        </section>

        <section className="dm-toolbar">
          <div className="dm-tabs">
            {[
              ['all', 'All', normalizedItems.length],
              ['countdown', 'Countdown', normalizedItems.filter(i => i.effectiveStatus === 'countdown').length],
              ['published', 'Published', normalizedItems.filter(i => i.effectiveStatus === 'published').length]
            ].map(([key, label, cnt]) => (
              <button
                key={key}
                type="button"
                className={`dm-tab ${statusFilter === key ? 'active' : ''}`}
                onClick={() => setStatusFilter(key)}
              >
                <span>{label}</span>
                <span className="dm-tab-count">{cnt}</span>
              </button>
            ))}
          </div>

          <div className="dm-controls">
            <input
              type="search"
              className="dm-search"
              placeholder="Filter by company, sector, or ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select className="dm-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="newest">Sort: Newest First</option>
              <option value="oldest">Sort: Oldest First</option>
              <option value="ending_soon">Sort: Countdown Ending</option>
              <option value="views">Sort: Most Viewed</option>
              <option value="size">Sort: Largest Archive</option>
            </select>
          </div>
        </section>

        {error && <div className="dm-state dm-error">{error}</div>}
        {loading && !error && <div className="dm-state">Loading disclosure records...</div>}

        {!loading && !error && (
          <section className="dm-grid">
            {visibleItems.map(item => {
              const isPublished = item.effectiveStatus === 'published';
              const { days, hours, minutes, seconds } = splitRemaining(item.remainingMs);

              return (
                <article key={item.id} className={`dm-card ${isPublished ? 'is-published' : 'is-countdown'}`}>
                  <div className="dm-card-head">
                    <span className="dm-sector-pill">{item.sector || 'General'}</span>
                    <span className="dm-ref">{item.reference_id}</span>
                  </div>

                  <h2 className="dm-company">{item.name}</h2>
                  {item.location && <div className="dm-location">{item.location}</div>}

                  {isPublished ? (
                    <div className="dm-banner dm-banner-green">
                      <div className="dm-banner-row">
                        <span>ARCHIVE RELEASE STATUS</span>
                        {item.is_verified && <span className="dm-banner-pill">VERIFIED</span>}
                      </div>
                      <div className="dm-pub-row">
                        <strong>PUBLISHED</strong>
                        <span>{item.checksum_label || 'SHA-256 Pinned'}</span>
                      </div>
                      <div className="dm-pub-foot">
                        <span>{item.archive_subtitle || 'Public archive verified'}</span>
                        <span>{item.format_label || ''}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="dm-banner dm-banner-red">
                      <div className="dm-banner-row">
                        <span>● PENDING DISCLOSURE TIMER</span>
                        <span className="dm-banner-pill">ACTIVE</span>
                      </div>
                      <div className="dm-timer-grid">
                        <div className="dm-timer-box"><strong>{pad2(days)}</strong><span>DAYS</span></div>
                        <div className="dm-timer-box"><strong>{pad2(hours)}</strong><span>HOURS</span></div>
                        <div className="dm-timer-box"><strong>{pad2(minutes)}</strong><span>MIN</span></div>
                        <div className="dm-timer-box"><strong>{pad2(seconds)}</strong><span>SEC</span></div>
                      </div>
                    </div>
                  )}

                  {item.summary && <p className="dm-summary">{item.summary}</p>}

                  <div className="dm-chips">
                    {item.dataset_label && <span className="dm-chip">Dataset: <strong>{item.dataset_label}</strong></span>}
                    {item.format_label && <span className="dm-chip">Format: <strong>{item.format_label}</strong></span>}
                  </div>

                  <div className="dm-meta-grid">
                    <span>{formatDisplayDate(item.disclosed_at)}</span>
                    <span>{item.sector || ''}</span>
                    <span>{item.size_formatted}</span>
                    <span>👁 {Number(item.views_count || 0).toLocaleString()}</span>
                  </div>

                  <button type="button" className="dm-dossier-btn" onClick={() => handleInspectDossier(item)}>
                    Inspect Full Dossier →
                  </button>
                </article>
              );
            })}

            {!visibleItems.length && (
              <div className="dm-state" style={{ gridColumn: '1 / -1' }}>
                No matching company records found.
              </div>
            )}
          </section>
        )}
      </main>

      {activeDossier && (
        <div className="dm-modal-backdrop" onClick={() => setActiveDossier(null)}>
          <div className="dm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dm-modal-hdr">
              <div>
                <div className="dm-ref">{activeDossier.reference_id}</div>
                <h3>{activeDossier.name}</h3>
              </div>
              <button type="button" className="dm-close-btn" onClick={() => setActiveDossier(null)}>✕</button>
            </div>
            <p className="dm-summary">{activeDossier.summary}</p>
            {dossierLoading ? (
              <div className="dm-state">Loading dossier details...</div>
            ) : (
              <pre className="dm-dossier-body">
                {activeDossier.dossier_content || 'No additional dossier notes provided.'}
              </pre>
            )}
            {activeDossier.dossier_url && (
              <a className="dm-dossier-link" href={activeDossier.dossier_url} target="_blank" rel="noopener noreferrer">
                Open External Archive Link →
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
