/**
 * VPS Dashboard — live metrics + control actions.
 *
 *   GET  /api/vps-dashboard/metrics
 *          → parallel SSH probe of every configured VPS. Returns uptime,
 *            load, cpu/mem/disk, nginx status, and per-site antibot info.
 *            Cached briefly to keep polling cheap.
 *
 *   POST /api/vps-dashboard/action
 *          body: { target: 'site'|'vps'|'panel', slug?, host?, website_id?, action, params? }
 *          → dispatches a control action. Small text results (log tails,
 *            command output, ok/fail) return JSON here.
 *          → long-running actions (deploy, content sync) create an SSE
 *            session and return { session_id } to stream via
 *            /api/deploy/stream.
 *
 * super_admin / god only. Read cred material never sent to client.
 */
'use strict';

const path            = require('path');
const fs              = require('fs');
const dns             = require('dns').promises;
const { EventEmitter } = require('events');
const router          = require('express').Router();
const { getAdapter }  = require('../database/adapter');
const { authenticateToken, requireRole, requirePage, requireAction } = require('../middleware/auth');
const { execSync }      = require('child_process');
const { sshConnect, sshExec, sshExecStream } = require('../services/deploy/ssh');
const { sftpUploadDir }       = require('../services/deploy/sftp');
const { writeAudit }          = require('../services/audit');
const CF                      = require('../services/providers/cloudflare');
const { attachDomainToVps, purgeWebsiteFromVps, sidecarPortFor } = require('../services/vpsDomain');
const { deployAntibot, buildProxyLocations } = require('../services/antibot-vps/deploy');
const { createNotification, notifyOwnerAndGods, notifyGods, actorLabel } = require('../services/notification');

// Share the SSE session map with routes/deploy.js so long-running actions
// (sync / deploy) can stream through the existing /api/deploy/stream endpoint.
const deployRoute = require('./deploy');
const sessions    = deployRoute._sessions || (deployRoute._sessions = new Map());

router.use(authenticateToken);
router.use(requireRole('super_admin', 'god'));
// God's Pages toggle for "vps" now actually gates the API — unticking it in
// User Management blocks every /api/vps-dashboard/* call immediately.
router.use(requirePage('vps'));

const XPAGES_DIR = path.join(__dirname, '..', 'xPages');

// ─── Shared helpers ─────────────────────────────────────────────────────────

function createSession(type, ownerId = null) {
  const id      = `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const emitter = new EventEmitter();
  const session = {
    id,
    type,
    ownerId: ownerId != null ? Number(ownerId) : null,
    status: 'running',
    startedAt: Date.now(),
    emitter,
    logs: [],
  };
  sessions.set(id, session);
  setTimeout(() => sessions.delete(id), 10 * 60 * 1000);
  return session;
}
function sessionEmit(s, evt) { s.logs.push(evt); s.emitter.emit('e', evt); }

// Load hosts scoped to the effective caller. Reads from the `vpses` registry
// so VPSes persist across website transfers — unlike the old vps_host-on-
// websites aggregation, which lost the VPS the moment the last website using
// it was reassigned. Panel VPS still comes from settings (infra, not user
// asset). Non-god sees only their own registered VPSes; unrestricted god sees
// every registered VPS + the panel VPS.
async function loadHostsMap(effectiveUserId = null) {
  const db = getAdapter();
  const scoped = effectiveUserId != null;

  const vpsRows = scoped
    ? await db.all(
        `SELECT id, owner_id, host, ssh_port, ssh_user, ssh_pass, ssh_key, label
         FROM vpses WHERE owner_id = ?`,
        [effectiveUserId]
      )
    : await db.all(
        `SELECT id, owner_id, host, ssh_port, ssh_user, ssh_pass, ssh_key, label
         FROM vpses`
      );

  // Gather sites in a single query (avoids N+1) — keyed by vps_id.
  // Also fetch vps_ssh_pass/key so we can backfill a vpses row that's missing auth.
  const vpsIds = vpsRows.map(r => r.id);
  let siteRows = [];
  if (vpsIds.length) {
    const placeholders = vpsIds.map(() => '?').join(',');
    siteRows = await db.all(
      `SELECT id, name, demo_slug, owner_id, vps_id, vps_ssh_pass, vps_ssh_key
       FROM websites
       WHERE vps_id IN (${placeholders})`,
      vpsIds
    );
  }
  const sitesByVpsId = new Map();
  const authByVpsId = new Map();
  for (const s of siteRows) {
    if (!sitesByVpsId.has(s.vps_id)) sitesByVpsId.set(s.vps_id, []);
    sitesByVpsId.get(s.vps_id).push({ id: s.id, name: s.name, slug: s.demo_slug });
    if (!authByVpsId.has(s.vps_id) && (s.vps_ssh_pass || s.vps_ssh_key)) {
      authByVpsId.set(s.vps_id, { pass: s.vps_ssh_pass, key: s.vps_ssh_key });
    }
  }

  const panelRows = await db.all(
    `SELECT key, value FROM settings
     WHERE key IN ('panel_vps_host','panel_vps_ssh_port','panel_vps_ssh_user','deploy_ssh_pass','deploy_ssh_key','panel_domain','deploy_app_dir','deploy_pm2_name','deploy_git_branch')`
  );
  const pc = Object.fromEntries(panelRows.map(r => [r.key, r.value]));

  const hosts = new Map();
  for (const v of vpsRows) {
    let pass = v.ssh_pass, key = v.ssh_key;
    if (!pass && !key) {
      const wb = authByVpsId.get(v.id);
      if (wb) { pass = wb.pass; key = wb.key; }
    }
    hosts.set(v.host, {
      host: v.host, isPanel: false,
      vpsId: v.id, ownerId: v.owner_id,
      port: v.ssh_port || 22,
      user: v.ssh_user || 'root',
      pass, key,
      label: v.label || null,
      sites: sitesByVpsId.get(v.id) || [],
    });
  }

  // Panel VPS — unrestricted-god only. It's infrastructure config, not a
  // client asset, and lives in settings rather than the vpses registry.
  if (!scoped && pc.panel_vps_host) {
    const host = pc.panel_vps_host;
    if (!hosts.has(host)) {
      hosts.set(host, {
        host, isPanel: true, vpsId: null, ownerId: null,
        port: pc.panel_vps_ssh_port || 22,
        user: pc.panel_vps_ssh_user || 'root',
        pass: pc.deploy_ssh_pass, key: pc.deploy_ssh_key,
        sites: [],
      });
    } else {
      const existingHost = hosts.get(host);
      existingHost.isPanel = true;
      if (!existingHost.pass && !existingHost.key) {
        existingHost.pass = pc.deploy_ssh_pass || null;
        existingHost.key  = pc.deploy_ssh_key  || null;
      }
    }
    hosts.get(host).panel = {
      domain:    pc.panel_domain || '',
      appDir:    pc.deploy_app_dir || '/var/www/alp',
      pm2Name:   pc.deploy_pm2_name || 'alp',
      gitBranch: pc.deploy_git_branch || 'main',
    };
  }
  return { hosts, pc };
}

async function connectHost(host) {
  return sshConnect({
    host: host.host, port: host.port, username: host.user,
    password: host.pass || undefined,
    privateKey: host.key || undefined,
  });
}

async function loadWebsite(id) {
  const db = getAdapter();
  return db.get(`SELECT * FROM websites WHERE id = ?`, [id]);
}

// ─── Metrics probe ──────────────────────────────────────────────────────────
// Runs on every host in parallel. Each host probe is bounded so one dead
// server doesn't stall the whole dashboard.

const PROBE_TIMEOUT_MS = 12000;   // generous — SSH handshake can take 3-6s under load
const METRICS_TTL_MS   = 15_000;
const DOWN_STREAK_TO_TRUST = 2;   // require N consecutive failures before flagging as down
// Per-effective-user cache. Key is the effective user id (or the string
// '__all__' when god is unrestricted). Prevents one user's cached results from
// being served to another.
const metricsCache = new Map(); // uidKey → { data, at }

// Per-host state carried across polls: last successful probe + streak of failures.
// Prevents one flaky SSH handshake from flipping the card to red for 30s.
const _hostState = new Map(); // host → { lastGood: probeResult|null, failStreak: 0, lastError: string|null }

async function probeHost(host) {
  const label = host.host;
  const started = Date.now();
  const result = {
    host: host.host,
    is_panel: !!host.isPanel,
    reachable: false, ssh_ok: false,
    uptime: null, load: null,
    cpu_percent: null, mem_percent: null,
    disk_percent: null, disk_available: null,
    nginx_active: null, nginx_conn: null,
    provider: null,
    sites: [],
    error: null,
    probed_ms: 0,
  };

  let conn = null;
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('probe timeout')), PROBE_TIMEOUT_MS));

  try {
    conn = await Promise.race([connectHost(host), timeout]);
    result.reachable = true;
    result.ssh_ok = true;

    // Single shell round-trip: run all metric commands separated by markers.
    const script = [
      'echo "@@UPTIME"; uptime',
      'echo "@@LOAD";   cat /proc/loadavg 2>/dev/null | awk \'{print $1" "$2" "$3}\'',
      'echo "@@CPU";    top -bn1 -n 1 2>/dev/null | grep -E "^%?Cpu" | head -1',
      'echo "@@MEM";    free -m | grep -E "^Mem:" | awk \'{print $2" "$3}\'',
      'echo "@@DISK";   df -h / | tail -1 | awk \'{print $5" "$4}\'',
      'echo "@@NGINX";  systemctl is-active nginx 2>/dev/null || echo unknown',
      'echo "@@NGXCON"; ss -tn state established 2>/dev/null | wc -l',
      'echo "@@ANTIBOT"; systemctl list-units --type=service --state=running 2>/dev/null | grep alp-antibot- | awk \'{print $1}\' || true',
      // Provider fingerprint from DMI. sys_vendor is what most cloud hosts
      // write ("DigitalOcean", "Vultr", "Amazon EC2", etc). Fall back to
      // bios_vendor and product_name if sys_vendor is generic ("QEMU", "KVM").
      'echo "@@VENDOR";  cat /sys/class/dmi/id/sys_vendor 2>/dev/null | tr -d "\\n"; echo; cat /sys/class/dmi/id/bios_vendor 2>/dev/null | tr -d "\\n"; echo; cat /sys/class/dmi/id/product_name 2>/dev/null | tr -d "\\n"; echo',
      'echo "@@END"',
    ].join('; ');

    const out = await Promise.race([sshExec(conn, script), timeout]);
    const stdout = String(out.stdout || out);
    const sections = parseMarkers(stdout);

    // Uptime
    if (sections.UPTIME) {
      const m = sections.UPTIME.match(/up\s+(.+?),\s+\d+ user/);
      if (m) result.uptime = m[1].trim();
    }
    // Load
    if (sections.LOAD) {
      const parts = sections.LOAD.trim().split(/\s+/).slice(0, 3).map(Number);
      if (parts.length === 3) result.load = parts;
    }
    // CPU — parse "%Cpu(s):  4.7 us,  2.1 sy, ... 92.5 id,..."
    if (sections.CPU) {
      const idleM = sections.CPU.match(/([\d.]+)\s*id/);
      if (idleM) result.cpu_percent = Math.max(0, Math.min(100, +(100 - parseFloat(idleM[1])).toFixed(1)));
    }
    // Mem
    if (sections.MEM) {
      const [total, used] = sections.MEM.trim().split(/\s+/).map(Number);
      if (total && used != null) result.mem_percent = +(used * 100 / total).toFixed(1);
    }
    // Disk
    if (sections.DISK) {
      const [pct, avail] = sections.DISK.trim().split(/\s+/);
      const n = parseInt((pct || '').replace('%', ''), 10);
      if (!isNaN(n)) result.disk_percent = n;
      if (avail) result.disk_available = avail;
    }
    // Nginx
    if (sections.NGINX) {
      const s = sections.NGINX.trim();
      result.nginx_active = s === 'active';
    }
    if (sections.NGXCON) {
      const n = parseInt(sections.NGXCON.trim(), 10);
      if (!isNaN(n)) result.nginx_conn = n;
    }
    // Antibot sidecars — list of active service names
    const activeSidecars = new Set();
    if (sections.ANTIBOT) {
      for (const line of sections.ANTIBOT.split(/\r?\n/)) {
        const m = line.match(/^alp-antibot-([\w-]+)\.service/);
        if (m) activeSidecars.add(m[1]);
      }
    }
    // Provider fingerprint from DMI. Three lines: sys_vendor, bios_vendor,
    // product_name. sys_vendor is usually authoritative for known clouds;
    // fall through to the others when it's a generic hypervisor tag.
    if (sections.VENDOR) {
      const [sysVendor = '', biosVendor = '', productName = ''] = sections.VENDOR.split(/\r?\n/).map(s => s.trim());
      const provider = detectProvider(sysVendor, biosVendor, productName);
      if (provider) {
        result.provider = provider;
        result.provider_raw = { sys_vendor: sysVendor, bios_vendor: biosVendor, product_name: productName };
      }
    }
    // PTR fallback — when DMI is missing or a generic hypervisor tag,
    // reverse-DNS the host and try to pull a provider out of the PTR. Runs
    // from the panel, not via SSH — cached per host for 6h.
    if (isGenericProvider(result.provider)) {
      try {
        const ptr = await inferProviderFromPtr(host.host);
        if (ptr && ptr.provider) {
          const raw = result.provider_raw || {};
          result.provider = ptr.provider;
          result.provider_raw = { ...raw, ptr: ptr.ptr, ptr_note: `resolved via PTR (DMI was ${raw.sys_vendor || 'empty'})` };
        } else if (ptr && ptr.ptr) {
          // No rule matched but we have a PTR — attach it for the tooltip.
          result.provider_raw = { ...(result.provider_raw || {}), ptr: ptr.ptr };
        }
      } catch { /* PTR errors are non-fatal — keep the DMI answer */ }
    }
    if (host.label) result.label = host.label;
    if (host.vpsId) result.vps_id = host.vpsId;
    if (host.ownerId) result.owner_id = host.ownerId;
    result.sites = host.sites.map(s => ({
      id: s.id, name: s.name, slug: s.slug,
      antibot_active: activeSidecars.has(s.slug),
    }));

    // Panel-specific: pm2 status
    if (host.isPanel && host.panel) {
      try {
        const pm = await Promise.race([sshExec(conn, `pm2 jlist 2>/dev/null | head -c 20000`), timeout]);
        const arr = JSON.parse(String(pm.stdout || pm).trim() || '[]');
        const proc = arr.find(p => p.name === host.panel.pm2Name);
        if (proc) {
          result.panel = {
            pm2_name: proc.name,
            pm2_status: proc.pm2_env?.status,
            pm2_uptime_ms: proc.pm2_env?.pm_uptime ? (Date.now() - proc.pm2_env.pm_uptime) : null,
            pm2_restarts: proc.pm2_env?.restart_time,
            pm2_mem_mb: proc.monit?.memory ? Math.round(proc.monit.memory / 1024 / 1024) : null,
            pm2_cpu: proc.monit?.cpu,
          };
        }
      } catch (_) { /* pm2 not installed or timed out */ }
    }
  } catch (e) {
    result.error = e.message;
  } finally {
    if (conn) { try { conn.end(); } catch (_) {} }
    result.probed_ms = Date.now() - started;
  }
  return result;
}

// Is this label a generic hypervisor tag (unhelpful — we should try harder
// with a PTR lookup if we can)?
const _GENERIC_PROVIDER_RE = /^(QEMU|KVM|Xen|Bochs|Hyper-V|VMware|VirtualBox|Parallels)$/i;
function isGenericProvider(label) {
  return !label || _GENERIC_PROVIDER_RE.test(String(label));
}

// PTR-based provider inference. Matches the resolved reverse-DNS hostname
// against known cloud PTR patterns. Runs from the panel (not via SSH), so
// zero remote round-trip cost — but still needs the panel itself to have
// working DNS.
const _PTR_RULES = [
  { re: /\.contaboserver\.net$|\.contabo\.host$|\.contabo\.net$/i,   label: 'Contabo' },
  { re: /\.hetzner\.(?:com|de|cloud)$|\.your-server\.de$/i,           label: 'Hetzner' },
  { re: /\.digitalocean\.com$/i,                                      label: 'DigitalOcean' },
  { re: /\.linodeusercontent\.com$|\.linode\.com$/i,                  label: 'Linode' },
  { re: /\.googleusercontent\.com$|\.googleapis\.com$|\.1e100\.net$/i,label: 'GCP' },
  { re: /\.compute(?:-\d+)?\.amazonaws\.com$|\.ec2\.internal$/i,      label: 'AWS' },
  { re: /\.cloudapp\.(?:net|azure\.com)$|\.azurewebsites\.net$/i,     label: 'Azure' },
  { re: /\.ovh\.(?:net|ca|com)$|\.kimsufi\.com$|\.soyoustart\.com$/i, label: 'OVH' },
  { re: /\.vultr\.com$|\.vultrusercontent\.com$/i,                    label: 'Vultr' },
  { re: /\.oraclecloud\.com$|\.oracle-cloud\.com$/i,                  label: 'Oracle Cloud' },
  { re: /\.aliyuncs\.com$|\.alibaba(?:cloud)?\.com$/i,                label: 'Alibaba Cloud' },
  { re: /\.scaleway\.com$|\.online\.net$|\.dedibox\.fr$/i,            label: 'Scaleway' },
  { re: /\.upcloud\.(?:com|host)$/i,                                  label: 'UpCloud' },
  { re: /\.leaseweb\.(?:com|net)$/i,                                  label: 'Leaseweb' },
  { re: /\.hostwinds\.com$/i,                                         label: 'Hostwinds' },
  { re: /\.namecheap(?:hosting)?\.com$/i,                             label: 'Namecheap' },
  { re: /\.ionos\.(?:com|net)$/i,                                     label: 'IONOS' },
  { re: /\.timeweb\.(?:cloud|ru)$/i,                                  label: 'Timeweb' },
  { re: /\.serverion\.com$/i,                                         label: 'Serverion' },
  { re: /\.rackspace\.com$|\.rackspacecloud\.com$/i,                  label: 'Rackspace' },
];

// Cache PTR results per host — reverse-DNS answers rarely change and we're
// polling every 30s. Small in-memory LRU-ish shape (bounded by usage; VPS
// counts are tiny). Entry shape: { ptr, provider, at }.
const _ptrCache = new Map();
const _PTR_TTL_MS = 6 * 60 * 60 * 1000;   // 6h — providers effectively never change
const _PTR_LOOKUP_TIMEOUT_MS = 2500;

async function inferProviderFromPtr(host) {
  if (!host || typeof host !== 'string') return null;
  // Skip anything that isn't an IP. Hostnames are already their own PTR.
  const isIp = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':');
  if (!isIp) return null;

  const now = Date.now();
  const hit = _ptrCache.get(host);
  if (hit && (now - hit.at) < _PTR_TTL_MS) return hit;

  let names = [];
  try {
    const p = dns.reverse(host);
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('ptr timeout')), _PTR_LOOKUP_TIMEOUT_MS));
    names = await Promise.race([p, timeout]);
  } catch {
    _ptrCache.set(host, { ptr: null, provider: null, at: now });
    return null;
  }

  const ptr = (names && names[0]) ? String(names[0]).toLowerCase() : null;
  let provider = null;
  if (ptr) {
    for (const r of _PTR_RULES) if (r.re.test(ptr)) { provider = r.label; break; }
  }
  const entry = { ptr, provider, at: now };
  _ptrCache.set(host, entry);
  return entry;
}

// Map a raw DMI vendor string to a friendly provider label. Falls back to a
// short lower-cased tag when the raw string is a generic hypervisor
// ("QEMU"/"KVM"/"Bochs") — the operator can still see something rather than
// "Unknown" and dig deeper if they care. Returns null when we have nothing.
function detectProvider(sysVendor, biosVendor, productName) {
  const hay = [sysVendor, biosVendor, productName].filter(Boolean).join(' | ');
  if (!hay) return null;

  const rules = [
    { re: /digitalocean/i,                     label: 'DigitalOcean' },
    { re: /amazon|amzn|xen.*aws/i,             label: 'AWS' },
    { re: /google(?:\s+compute)?|gce/i,        label: 'GCP' },
    { re: /microsoft\s+corp|azure/i,           label: 'Azure' },
    { re: /vultr/i,                            label: 'Vultr' },
    { re: /linode|akamai/i,                    label: 'Linode' },
    { re: /hetzner/i,                          label: 'Hetzner' },
    { re: /ovh/i,                              label: 'OVH' },
    { re: /contabo/i,                          label: 'Contabo' },
    { re: /oracle/i,                           label: 'Oracle Cloud' },
    { re: /alibaba|aliyun/i,                   label: 'Alibaba Cloud' },
    { re: /scaleway/i,                         label: 'Scaleway' },
    { re: /upcloud/i,                          label: 'UpCloud' },
    { re: /leaseweb/i,                         label: 'Leaseweb' },
    { re: /vmware/i,                           label: 'VMware' },
    { re: /innotek|virtualbox/i,               label: 'VirtualBox' },
    { re: /parallels/i,                        label: 'Parallels' },
  ];
  for (const r of rules) if (r.re.test(hay)) return r.label;

  // Generic hypervisor tags — surface them but flag as generic so the UI can
  // render a muted badge.
  if (/qemu/i.test(hay))   return 'QEMU';
  if (/kvm/i.test(hay))    return 'KVM';
  if (/xen/i.test(hay))    return 'Xen';
  if (/bochs/i.test(hay))  return 'Bochs';
  if (/hyper-?v/i.test(hay)) return 'Hyper-V';

  // Last resort — first non-empty raw value, trimmed to something displayable.
  const raw = (sysVendor || biosVendor || productName || '').trim();
  if (!raw) return null;
  return raw.length > 24 ? raw.slice(0, 24) + '…' : raw;
}

function parseMarkers(stdout) {
  const out = {};
  const re = /@@(\w+)\r?\n([\s\S]*?)(?=@@\w+|$)/g;
  let m;
  while ((m = re.exec(stdout)) !== null) {
    out[m[1]] = m[2];
  }
  return out;
}

/**
 * Reconcile a raw probe result with per-host state.
 * If this probe failed but we have a recent good one, keep showing the last
 * good metrics with a `stale: true` flag so the UI doesn't flip red for a
 * single-poll blip. Only after DOWN_STREAK_TO_TRUST consecutive failures do
 * we actually surface reachable=false.
 */
function reconcileProbe(host, raw) {
  const state = _hostState.get(host) || { lastGood: null, failStreak: 0, lastError: null };
  if (raw.reachable && raw.ssh_ok) {
    state.lastGood   = raw;
    state.failStreak = 0;
    state.lastError  = null;
    _hostState.set(host, state);
    return { ...raw, stale: false, fail_streak: 0 };
  }
  // This probe failed
  state.failStreak = (state.failStreak || 0) + 1;
  state.lastError  = raw.error || 'probe failed';
  _hostState.set(host, state);

  if (state.lastGood && state.failStreak < DOWN_STREAK_TO_TRUST) {
    // Serve last-good with a stale marker so UI doesn't flip red on one blip
    return { ...state.lastGood, stale: true, fail_streak: state.failStreak, last_error: state.lastError };
  }
  // Trust the failure — either no prior good state or we've failed enough times
  return { ...raw, stale: false, fail_streak: state.failStreak, last_error: state.lastError };
}

router.get('/metrics', async (req, res) => {
  const now = Date.now();
  const uid = req.effectiveUserId;
  const cacheKey = uid == null ? '__all__' : String(uid);
  const hit = metricsCache.get(cacheKey);
  if (hit && now - hit.at < METRICS_TTL_MS && !req.query.fresh) {
    return res.json({ ...hit.data, cached: true, age_ms: now - hit.at });
  }
  try {
    const { hosts } = await loadHostsMap(uid);
    const list = Array.from(hosts.values());
    const raws = await Promise.all(list.map(h => probeHost(h).catch(e => ({ host: h.host, error: e.message, reachable: false }))));
    const results = raws.map(r => reconcileProbe(r.host, r));
    const data = { vps: results };
    metricsCache.set(cacheKey, { data, at: now });
    res.json({ ...data, cached: false, age_ms: 0 });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Actions ────────────────────────────────────────────────────────────────

async function withHostConn(host, fn) {
  const conn = await connectHost(host);
  try { return await fn(conn); }
  finally { try { conn.end(); } catch (_) {} }
}

/**
 * Run an SSH command and return { code, stdout, stderr, truncated }.
 * Caps output at 32 KB so a runaway log doesn't pin the panel.
 */
async function runCmd(host, cmd) {
  return withHostConn(host, async (conn) => {
    const r = await sshExec(conn, cmd);
    let stdout = String(r.stdout || '');
    let stderr = String(r.stderr || '');
    const CAP = 32 * 1024;
    let truncated = false;
    if (stdout.length > CAP) { stdout = stdout.slice(-CAP); truncated = true; }
    if (stderr.length > CAP) { stderr = stderr.slice(-CAP); truncated = true; }
    return { code: r.code, stdout, stderr, truncated };
  });
}

async function resolveVpsAuthFallback(db, { vpsId = null, host = null, port = 22, user = 'root', pass = null, key = null }) {
  const res = { vpsId: vpsId || null, host, port: Number(port) || 22, user: user || 'root', pass: pass || null, key: key || null };
  if (!host || res.pass || res.key) return res;

  let fb = null;
  if (vpsId) {
    fb = await db.get(
      `SELECT vps_ssh_pass AS pass, vps_ssh_key AS key, vps_ssh_port AS port, vps_ssh_user AS usr
         FROM websites
        WHERE vps_id = ?
          AND ((vps_ssh_pass IS NOT NULL AND vps_ssh_pass <> '') OR (vps_ssh_key IS NOT NULL AND vps_ssh_key <> ''))
        LIMIT 1`,
      [vpsId]
    );
  }
  if (!fb) {
    fb = await db.get(
      `SELECT ssh_pass AS pass, ssh_key AS key, ssh_port AS port, ssh_user AS usr
         FROM vpses
        WHERE host = ?
          AND ((ssh_pass IS NOT NULL AND ssh_pass <> '') OR (ssh_key IS NOT NULL AND ssh_key <> ''))
        LIMIT 1`,
      [host]
    );
  }
  if (!fb) {
    fb = await db.get(
      `SELECT vps_ssh_pass AS pass, vps_ssh_key AS key, vps_ssh_port AS port, vps_ssh_user AS usr
         FROM websites
        WHERE vps_host = ?
          AND ((vps_ssh_pass IS NOT NULL AND vps_ssh_pass <> '') OR (vps_ssh_key IS NOT NULL AND vps_ssh_key <> ''))
        LIMIT 1`,
      [host]
    );
  }

  if (fb && (fb.pass || fb.key)) {
    res.pass = fb.pass || null;
    res.key  = fb.key  || null;
    if (!user && fb.usr) res.user = fb.usr;
    if (!port && fb.port) res.port = Number(fb.port);
    if (vpsId) {
      await db.run(
        `UPDATE vpses SET ssh_pass = ?, ssh_key = ? WHERE id = ? AND (ssh_pass IS NULL OR ssh_pass = '') AND (ssh_key IS NULL OR ssh_key = '')`,
        [res.pass, res.key, vpsId]
      ).catch(() => {});
    }
  }
  return res;
}

async function hostForWebsite(websiteId, effectiveUserId = null) {
  const w = await loadWebsite(websiteId);
  if (!w) throw new Error('website not found');
  // Refuse to expose a host the caller does not own.
  if (effectiveUserId != null && Number(w.owner_id) !== Number(effectiveUserId)) {
    throw new Error('website not found');
  }
  // Prefer the vps_id → vpses join. Fall back to the legacy embedded creds
  // on the website row and sibling rows with valid auth.
  const db = getAdapter();
  let host, port, user, pass, key;
  if (w.vps_id) {
    const v = await db.get(
      `SELECT host, ssh_port, ssh_user, ssh_pass, ssh_key
       FROM vpses WHERE id = ?`,
      [w.vps_id]
    );
    if (v) {
      host = v.host;
      port = v.ssh_port || w.vps_ssh_port || 22;
      user = v.ssh_user || w.vps_ssh_user || 'root';
      pass = v.ssh_pass || w.vps_ssh_pass || null;
      key  = v.ssh_key  || w.vps_ssh_key  || null;
    }
  }
  if (!host) {
    host = w.vps_host;
    port = w.vps_ssh_port || 22;
    user = w.vps_ssh_user || 'root';
    pass = w.vps_ssh_pass;
    key  = w.vps_ssh_key;
  }
  if (!host) throw new Error('website has no VPS configured');
  const resolved = await resolveVpsAuthFallback(db, { vpsId: w.vps_id, host, port, user, pass, key });
  return { host: resolved.host, port: resolved.port, user: resolved.user, pass: resolved.pass, key: resolved.key, website: w };
}

async function hostByIp(host, effectiveUserId = null) {
  const { hosts } = await loadHostsMap(effectiveUserId);
  const h = hosts.get(host);
  if (!h) throw new Error('unknown host: ' + host);
  return h;
}

// ─── Site actions ─────────────────────────────────────────────────────
async function actionSyncContent(host, session) {
  const slug = host.website.demo_slug;
  const localDir = path.join(XPAGES_DIR, slug);
  if (!fs.existsSync(localDir)) throw new Error(`xPages/${slug}/ not found locally`);
  const remote = `/var/www/${slug}`;
  sessionEmit(session, { type: 'log', message: `Syncing xPages/${slug}/ → ${host.host}:${remote}` });

  const db = getAdapter();
  await withHostConn(host, async (conn) => {
    await sshExec(conn, `mkdir -p ${remote}`);
    await sftpUploadDir(conn, localDir, remote, (n, total, name) => {
      if (n % 5 === 0 || n === total) sessionEmit(session, { type: 'log', message: `  ${n}/${total}  ${name}` });
    });
    await sshExec(conn, `chown -R www-data:www-data ${remote} 2>/dev/null || true`);

    // Rewrite tracker script tags so sessions report to this panel
    try {
      const panelDomainRow = await db.get(`SELECT value FROM settings WHERE key = 'panel_domain'`);
      const panelDomain = (panelDomainRow && panelDomainRow.value) || process.env.PANEL_DOMAIN || '';
      const apiKey = host.website.api_key;
      if (panelDomain && apiKey) {
        const trackerUrl = `https://${panelDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}/tracker.js`;
        const escSrc = trackerUrl.replace(/[&|]/g, '\\$&');
        const escKey = String(apiKey).replace(/[&|]/g, '\\$&');
        const listed = await sshExec(conn, `find ${remote} -type f -name "*.html" 2>/dev/null`);
        const htmlFiles = String(listed.stdout || '').trim().split('\n').filter(Boolean);
        for (const f of htmlFiles) {
          await sshExec(conn, `sed -i 's|src="[^"]*tracker\\.js"|src="${escSrc}"|g' "${f}"`);
          await sshExec(conn, `sed -i 's|data-api-key="[^"]*"|data-api-key="${escKey}"|g' "${f}"`);
          await sshExec(conn, `sed -i 's|%%API_KEY%%|${escKey}|g' "${f}"`);
        }
        sessionEmit(session, { type: 'log', message: `✓ Rewrote tracker in ${htmlFiles.length} html file(s)` });
      }
    } catch (e) {
      sessionEmit(session, { type: 'log', message: `⚠ Tracker rewrite failed (non-fatal): ${e.message}`, level: 'warn' });
    }

    // Restart antibot if installed, otherwise install & start it cleanly
    const svcCheck = await sshExec(conn, `test -f /etc/systemd/system/alp-antibot-${slug}.service && echo YES || echo NO`);
    if (String(svcCheck.stdout || '').includes('YES')) {
      await sshExec(conn, `systemctl restart alp-antibot-${slug} 2>/dev/null || true`);
      sessionEmit(session, { type: 'log', message: `✓ Restarted alp-antibot-${slug}` });
    } else {
      sessionEmit(session, { type: 'log', message: `Installing missing antibot sidecar alp-antibot-${slug}…` });
      const panelDomRow = await db.get(`SELECT value FROM settings WHERE key = 'panel_domain'`);
      const pd = (panelDomRow && panelDomRow.value) || '';
      const panelUrl = pd ? `https://${pd.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim()}` : '';
      const info = await deployAntibot({
        ssh: conn,
        slug,
        docroot: remote,
        port: sidecarPortFor(slug),
        panelUrl,
        onLog: (line) => sessionEmit(session, { type: 'log', message: line }),
      });
      sessionEmit(session, { type: 'log', message: `✓ Antibot sidecar healthy on :${info.port}` });
    }
  });
  sessionEmit(session, { type: 'log', message: `✓ sync complete` });
}

// ─── VPS action dispatcher ─────────────────────────────────────────────────

router.post('/action', requireAction('vps', 'control'), async (req, res) => {
  const { target, action, website_id, host: hostIp, params = {} } = req.body || {};
  if (!target || !action) return res.status(400).json({ error: 'target and action required' });

  try {
    // ── Long-running actions → SSE session ────────────────────────────────
    if (
      (target === 'site' && action === 'sync-content') ||
      (target === 'panel' && action === 'deploy')
    ) {
      const session = createSession(`${target}_${action}`, req.user?.id);
      writeAudit(req, `VPS action: ${target}/${action}`, 'vps', { target, action, website_id, host: hostIp });
      res.json({ session_id: session.id });

      (async () => {
        try {
          if (target === 'site' && action === 'sync-content') {
            const h = await hostForWebsite(website_id, req.effectiveUserId);
            await actionSyncContent(h, session);
          } else if (target === 'panel' && action === 'deploy') {
            if (req.effectiveUserId != null) throw new Error('panel deploy is god-only');
            const { hosts, pc } = await loadHostsMap();
            const h = Array.from(hosts.values()).find(x => x.isPanel);
            if (!h) throw new Error('panel VPS not configured');
            const appDir  = pc.deploy_app_dir  || '/var/www/alp';
            const branch  = pc.deploy_git_branch || 'main';
            const pm2Name = pc.deploy_pm2_name || 'alp';
            sessionEmit(session, { type: 'log', message: `Deploying to ${h.host}:${appDir}` });
            await withHostConn(h, async (conn) => {
              const steps = [
                { cmd: `cd ${appDir} && git fetch origin ${branch}`,  label: 'git fetch' },
                { cmd: `cd ${appDir} && git reset --hard origin/${branch}`, label: 'git reset' },
                { cmd: `cd ${appDir} && npm ci --omit=dev 2>&1 | tail -20 || npm install --omit=dev 2>&1 | tail -20`, label: 'npm install' },
                { cmd: `pm2 restart ${pm2Name}`, label: 'pm2 restart' },
                { cmd: `pm2 list | head -5`,     label: 'pm2 list' },
              ];
              for (const step of steps) {
                if (step.label === 'pm2 restart') {
                  sessionEmit(session, { type: 'restarting', message: `↻ Restarting PM2 "${pm2Name}" — reconnecting once panel is back online…` });
                }
                sessionEmit(session, { type: 'log', message: `\n$ ${step.label}` });
                const r = await sshExec(conn, step.cmd);
                if (r.stdout) sessionEmit(session, { type: 'log', message: String(r.stdout).trim() });
                if (r.stderr) sessionEmit(session, { type: 'log', message: '! ' + String(r.stderr).trim() });
                if (r.code !== 0) throw new Error(`${step.label} exited ${r.code}`);
              }
            });
          }
          session.status = 'done';
          sessionEmit(session, { type: 'done', message: 'Action complete.' });
        } catch (e) {
          session.status = 'error';
          sessionEmit(session, { type: 'error', message: e.message });
        }
      })();
      return;
    }

    // ── Synchronous actions → JSON response ────────────────────────────────
    let result;

    if (target === 'site') {
      const h = await hostForWebsite(website_id, req.effectiveUserId);
      const slug = h.website.demo_slug;
      switch (action) {
        case 'restart-antibot':
          result = await runCmd(h, `systemctl restart alp-antibot-${slug} && systemctl is-active alp-antibot-${slug}`);
          break;
        case 'tail-antibot':
          result = await runCmd(h, `tail -n ${Math.max(10, Math.min(500, Number(params.lines) || 100))} /var/log/alp-antibot-${slug}.log 2>&1 || journalctl -u alp-antibot-${slug} --no-pager -n 100 2>&1`);
          break;
        case 'tail-access':
          result = await runCmd(h, `tail -n ${Math.max(10, Math.min(500, Number(params.lines) || 100))} /var/log/nginx/access.log 2>&1`);
          break;
        case 'antibot-status':
          result = await runCmd(h, `systemctl status alp-antibot-${slug} --no-pager 2>&1 | head -20`);
          break;
        default:
          return res.status(400).json({ error: `unknown site action: ${action}` });
      }
    } else if (target === 'vps') {
      const h = await hostByIp(hostIp, req.effectiveUserId);
      switch (action) {
        case 'test-ssh':
          try {
            const r = await runCmd(h, 'echo ok && uname -srm');
            result = { ok: r.code === 0, output: r.stdout.trim(), stderr: r.stderr };
          } catch (e) { result = { ok: false, error: e.message }; }
          break;
        case 'restart-nginx':
          result = await runCmd(h, 'systemctl restart nginx && systemctl is-active nginx');
          break;
        case 'nginx-status':
          result = await runCmd(h, 'systemctl status nginx --no-pager | head -15');
          break;
        case 'nginx-reload':
          result = await runCmd(h, 'nginx -t 2>&1 && systemctl reload nginx && echo reloaded');
          break;
        case 'disk-usage':
          result = await runCmd(h, 'df -h && echo --- && du -sh /var/www/* 2>/dev/null | sort -rh | head -20');
          break;
        case 'firewall':
          result = await runCmd(h, '(ufw status 2>/dev/null || iptables -L INPUT -n | head -30) 2>&1');
          break;
        default:
          return res.status(400).json({ error: `unknown vps action: ${action}` });
      }
    } else if (target === 'panel') {
      if (req.effectiveUserId != null) return res.status(403).json({ error: 'panel actions are god-only' });
      const { hosts, pc } = await loadHostsMap();
      const h = Array.from(hosts.values()).find(x => x.isPanel);
      if (!h) return res.status(400).json({ error: 'panel VPS not configured' });
      const pm2Name = pc.deploy_pm2_name || 'alp';
      switch (action) {
        case 'restart-panel':
          result = await runCmd(h, `pm2 restart ${pm2Name} && pm2 list | head -5`);
          break;
        case 'tail-pm2':
          result = await runCmd(h, `pm2 logs ${pm2Name} --nostream --lines ${Math.max(10, Math.min(500, Number(params.lines) || 100))} 2>&1 | tail -200`);
          break;
        case 'pm2-status':
          result = await runCmd(h, `pm2 list && echo --- && pm2 show ${pm2Name} 2>&1 | head -30`);
          break;
        default:
          return res.status(400).json({ error: `unknown panel action: ${action}` });
      }
    } else {
      return res.status(400).json({ error: `unknown target: ${target}` });
    }

    writeAudit(req, `VPS action: ${target}/${action}`, 'vps', { target, action, website_id, host: hostIp });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── POST /add ─────────────────────────────────────────────────────────────
// Creates a standalone VPS in the vpses registry and provisions it
// (nginx, certbot, firewall, /var/www). Streams setup progress via SSE.
router.post('/add', requireAction('vps', 'control'), async (req, res) => {
  const { host, ssh_port, ssh_user, ssh_pass, ssh_key, auth_mode, label } = req.body || {};
  if (!host || typeof host !== 'string') return res.status(400).json({ error: 'host is required' });
  if (auth_mode === 'key' && !ssh_key)   return res.status(400).json({ error: 'SSH key is required' });
  if (auth_mode !== 'key' && !ssh_pass)  return res.status(400).json({ error: 'SSH password is required' });

  let session, emit;
  try {
    const db = getAdapter();
    const ownerId = req.effectiveUserId != null ? req.effectiveUserId : req.user.id;

    const existing = await db.get(`SELECT id, owner_id FROM vpses WHERE host = ?`, [host]);
    if (existing) {
      if (existing.owner_id === ownerId) return res.status(409).json({ error: 'You already have a VPS registered with this host' });
      return res.status(409).json({ error: 'This host is already registered by another user' });
    }

    await db.run(
      `INSERT INTO vpses (owner_id, host, ssh_port, ssh_user, ssh_pass, ssh_key, label)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [ownerId, host, ssh_port || 22, ssh_user || 'root', auth_mode === 'key' ? null : ssh_pass, auth_mode === 'key' ? ssh_key : null, label || null]
    );
    await writeAudit(req, `Added standalone VPS ${host}`, 'vps', { host, label });
    metricsCache.clear();

    {
      const actor = await actorLabel(req.user.id);
      notifyOwnerAndGods(null, ownerId, {
        type: 'info', event: 'vps_added',
        title: 'VPS Added',
        message: `${actor} added VPS ${label ? `"${label}" (${host})` : host}.`,
        link: '/vps',
      }, { actorId: req.user.id });
    }

    session = createSession('vps-provision', req.user?.id);
    emit = (msg) => sessionEmit(session, { type: 'log', message: msg });

    res.json({ ok: true, host, session_id: session.id });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }

  // Provision in background
  (async () => {
    let client;
    try {
      emit(`Connecting to ${host}:${ssh_port || 22}…`);
      client = await sshConnect({
        host,
        port: Number(ssh_port) || 22,
        username: ssh_user || 'root',
        password: auth_mode === 'key' ? undefined : ssh_pass,
        privateKey: auth_mode === 'key' ? ssh_key : undefined,
      });
      emit('Connected');

      const run = async (label, cmd) => {
        emit(`\n── ${label}`);
        const r = await sshExec(client, cmd);
        if (r.stdout && r.stdout.trim()) emit(r.stdout.trim());
        if (r.stderr && r.stderr.trim()) emit('! ' + r.stderr.trim());
      };

      await run('Updating package lists', 'apt-get update -qq');
      await run('Installing nginx', 'DEBIAN_FRONTEND=noninteractive apt-get install -yqq nginx');
      await run('Installing certbot', 'DEBIAN_FRONTEND=noninteractive apt-get install -yqq certbot python3-certbot-nginx');
      await run('Installing ufw firewall', 'DEBIAN_FRONTEND=noninteractive apt-get install -yqq ufw');
      await run('Configuring firewall', [
        'ufw default deny incoming',
        'ufw default allow outgoing',
        'ufw allow ssh',
        'ufw allow 80/tcp',
        'ufw allow 443/tcp',
        'echo y | ufw enable',
      ].join(' && '));
      await run('Creating web root', 'mkdir -p /var/www && chown www-data:www-data /var/www');
      await run('Enabling & starting nginx', 'systemctl enable nginx && systemctl start nginx');
      await run('Verifying nginx', 'nginx -t && systemctl status nginx --no-pager -l | head -5');

      sessionEmit(session, { type: 'done', message: `VPS ${host} provisioned and ready` });
    } catch (err) {
      emit(`\nProvisioning failed: ${err.message}`);
      sessionEmit(session, { type: 'error', message: err.message });
    } finally {
      if (client) try { client.end(); } catch (_) {}
    }
  })();
});

// ─── Cleanup helpers ────────────────────────────────────────────────────────
async function resolveWebsiteVpsCreds(db, w) {
  if (!w) return null;
  let host = null, port = 22, user = 'root', pass = null, key = null;
  if (w.vps_id) {
    const v = await db.get(
      `SELECT id, host, ssh_port, ssh_user, ssh_pass, ssh_key FROM vpses WHERE id = ?`,
      [w.vps_id]
    );
    if (v) {
      host = v.host;
      port = v.ssh_port || w.vps_ssh_port || 22;
      user = v.ssh_user || w.vps_ssh_user || 'root';
      pass = v.ssh_pass || w.vps_ssh_pass || null;
      key  = v.ssh_key  || w.vps_ssh_key  || null;
    }
  }
  if (!host && w.vps_host) {
    host = w.vps_host;
    port = w.vps_ssh_port || 22;
    user = w.vps_ssh_user || 'root';
    pass = w.vps_ssh_pass || null;
    key  = w.vps_ssh_key  || null;
  }
  if (!host) return null;
  return resolveVpsAuthFallback(db, { vpsId: w.vps_id || null, host, port, user, pass, key });
}

async function collectWebsiteDomains(db, websiteId, w) {
  const domainRows = await db.all(
    `SELECT id, domain, cf_zone_id, status FROM domains WHERE website_id = ? AND hosting_provider = 'vps'`,
    [websiteId]
  );
  const names = new Set();
  for (const r of domainRows) if (r.domain) names.add(String(r.domain).toLowerCase().trim());
  if (w && w.deploy_domain) names.add(String(w.deploy_domain).toLowerCase().trim());
  if (w && w.domain)        names.add(String(w.domain).toLowerCase().trim());
  if (w && w.domain_alt) {
    try {
      const alts = typeof w.domain_alt === 'string' ? JSON.parse(w.domain_alt) : w.domain_alt;
      if (Array.isArray(alts)) {
        for (const a of alts) if (a && a.domain) names.add(String(a.domain).toLowerCase().trim());
      }
    } catch {}
  }
  return { domainRows, domainNames: Array.from(names).filter(Boolean) };
}

async function hasSiblingWithSameSlug(db, websiteId, slug, vpsId, hostIp) {
  if (!slug) return false;
  if (vpsId && hostIp) {
    const r = await db.get(
      `SELECT COUNT(*) as count FROM websites WHERE id <> ? AND demo_slug = ? AND (vps_id = ? OR vps_host = ?)`,
      [websiteId, slug, vpsId, hostIp]
    );
    return Number(r?.count || 0) > 0;
  }
  if (vpsId) {
    const r = await db.get(
      `SELECT COUNT(*) as count FROM websites WHERE id <> ? AND demo_slug = ? AND vps_id = ?`,
      [websiteId, slug, vpsId]
    );
    return Number(r?.count || 0) > 0;
  }
  if (hostIp) {
    const r = await db.get(
      `SELECT COUNT(*) as count FROM websites WHERE id <> ? AND demo_slug = ? AND vps_host = ?`,
      [websiteId, slug, hostIp]
    );
    return Number(r?.count || 0) > 0;
  }
  return false;
}

// ─── POST /move-site ───────────────────────────────────────────────────────
// Moves a website from its current VPS to a different one. Updates the
// website's vps_id FK. The target VPS must exist in the vpses registry.
router.post('/move-site', requireAction('vps', 'control'), async (req, res) => {
  const { website_id, target_vps_id } = req.body || {};
  if (!website_id || !target_vps_id) return res.status(400).json({ error: 'website_id and target_vps_id required' });

  const db = getAdapter();
  let website, targetVps, targetCreds, slug, session, emit, prevCreds = null, prevDomains = [];
  try {
    website = await db.get(`SELECT * FROM websites WHERE id = ?`, [website_id]);
    if (!website) return res.status(404).json({ error: 'website not found' });
    if (req.effectiveUserId != null && Number(website.owner_id) !== Number(req.effectiveUserId)) {
      return res.status(403).json({ error: 'not your website' });
    }

    targetVps = await db.get(`SELECT id, host, ssh_port, ssh_user, ssh_pass, ssh_key FROM vpses WHERE id = ?`, [target_vps_id]);
    if (!targetVps) return res.status(404).json({ error: 'target VPS not found' });

    if (Number(website.vps_id) === Number(target_vps_id)) {
      return res.json({ ok: true, message: 'already on that VPS', host: targetVps.host });
    }

    targetCreds = await resolveVpsAuthFallback(db, {
      vpsId: targetVps.id,
      host: targetVps.host,
      port: targetVps.ssh_port || 22,
      user: targetVps.ssh_user || 'root',
      pass: targetVps.ssh_pass,
      key: targetVps.ssh_key,
    });

    prevCreds = await resolveWebsiteVpsCreds(db, website);
    const collected = await collectWebsiteDomains(db, website_id, website);
    prevDomains = collected.domainNames;

    slug = website.demo_slug || (website.name || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
    session = createSession('move-site', req.user?.id);
    emit = (msg) => sessionEmit(session, { type: 'log', message: msg });

    res.json({ ok: true, session_id: session.id, host: targetVps.host });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }

  // Run full deployment in background
  (async () => {
    let client = null;
    try {
      // 1. Connect to target VPS FIRST before mutating database state
      emit(`Connecting to target VPS ${targetCreds.host}…`);
      client = await sshConnect({
        host: targetCreds.host,
        port: targetCreds.port || 22,
        username: targetCreds.user || 'root',
        password: targetCreds.pass || undefined,
        privateKey: targetCreds.key || undefined,
      });
      emit(`✓ Connected to ${targetCreds.host}`);

      // 2. Now safe to point website to new VPS in DB (carrying resolved SSH creds)
      emit(`Updating database — ${website.name || slug} → ${targetCreds.host}`);
      await db.run(
        `UPDATE websites SET vps_id = ?, vps_host = ?, vps_ssh_port = ?, vps_ssh_user = ?, vps_ssh_pass = ?, vps_ssh_key = ? WHERE id = ?`,
        [target_vps_id, targetCreds.host, targetCreds.port, targetCreds.user, targetCreds.pass, targetCreds.key, website_id]
      );
      emit('✓ Database updated');

      // 3. Sync website files
      emit(`Syncing site files (xPages/${slug}) to /var/www/${slug}`);
      const localDir  = path.join(XPAGES_DIR, slug);
      const remoteDir = `/var/www/${slug}`;
      if (fs.existsSync(localDir)) {
        await sshExec(client, `mkdir -p ${remoteDir}`);
        const uploaded = await sftpUploadDir(client, localDir, remoteDir);
        await sshExec(client, `chown -R www-data:www-data ${remoteDir} 2>/dev/null || true`);
        emit(`✓ Synced ${uploaded.files} file(s) to ${remoteDir}`);

        // Rewrite tracker script tags
        try {
          const panelDomainRow = await db.get(`SELECT value FROM settings WHERE key = 'panel_domain'`);
          const panelDomain = (panelDomainRow && panelDomainRow.value) || process.env.PANEL_DOMAIN || '';
          const wsRow = await db.get(`SELECT api_key FROM websites WHERE id = ?`, [website_id]);
          const apiKey = wsRow && wsRow.api_key;
          if (panelDomain && apiKey) {
            const trackerUrl = `https://${panelDomain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}/tracker.js`;
            const escSrc = trackerUrl.replace(/[&|]/g, '\\$&');
            const escKey = String(apiKey).replace(/[&|]/g, '\\$&');
            const listed = await sshExec(client, `find ${remoteDir} -type f -name "*.html" 2>/dev/null`);
            const htmlFiles = listed.stdout.trim().split('\n').filter(Boolean);
            for (const f of htmlFiles) {
              await sshExec(client, `sed -i 's|src="[^"]*tracker\\.js"|src="${escSrc}"|g' "${f}"`);
              await sshExec(client, `sed -i 's|data-api-key="[^"]*"|data-api-key="${escKey}"|g' "${f}"`);
              await sshExec(client, `sed -i 's|%%API_KEY%%|${escKey}|g' "${f}"`);
            }
            emit(`✓ Rewrote tracker in ${htmlFiles.length} html file(s)`);
          }
        } catch (e) {
          emit(`⚠ Tracker rewrite failed (non-fatal): ${e.message}`);
        }
      } else {
        emit(`⚠ Local xPages/${slug} not found — skipping file sync`);
      }

      // 4. Deploy antibot sidecar
      emit('Deploying antibot cloaking sidecar');
      const sidecarPort = sidecarPortFor(slug);
      try {
        const panelDomRow = await db.get(`SELECT value FROM settings WHERE key = 'panel_domain'`);
        const pd = (panelDomRow && panelDomRow.value) || '';
        const panelUrl = pd ? `https://${pd.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim()}` : '';
        const info = await deployAntibot({
          ssh: client, slug, docroot: remoteDir,
          port: sidecarPort, panelUrl, onLog: (line) => emit(line),
        });
        emit(`✓ Antibot sidecar healthy on :${info.port}`);
      } catch (e) {
        emit(`⚠ Antibot deploy failed (non-fatal): ${e.message}`);
      }

      // 5. Deploy domains — nginx + SSL + DNS for each domain on this website
      const domains = await db.all(
        `SELECT id, domain, cf_zone_id FROM domains WHERE website_id = ? AND hosting_provider = 'vps'`,
        [website_id]
      );
      const dnsResults = [];
      for (const d of domains) {
        if (!d.cf_zone_id) {
          emit(`⚠ ${d.domain} has no CF zone — skipping`);
          dnsResults.push({ domain: d.domain, ok: false, error: 'no cf_zone_id' });
          continue;
        }
        try {
          emit(`Deploying domain ${d.domain} on new VPS`);
          await attachDomainToVps({
            websiteId: website_id,
            domain: d.domain,
            cfZoneId: d.cf_zone_id,
            onStep: (label) => emit(`[${d.domain}] ${label}`),
            onLog: (line) => emit(`[${d.domain}] ${line}`),
          });
          dnsResults.push({ domain: d.domain, ok: true });
          emit(`✓ ${d.domain} fully deployed on ${targetVps.host}`);
        } catch (e) {
          dnsResults.push({ domain: d.domain, ok: false, error: e.message });
          emit(`✗ ${d.domain} deploy failed: ${e.message}`);
        }
      }

      try { client.end(); } catch {}

      // 6. Clean up previous VPS if we moved off a different host
      if (prevCreds && prevCreds.host && prevCreds.host !== targetVps.host) {
        emit(`Cleaning up previous VPS ${prevCreds.host}…`);
        try {
          const skipOldSlug = await hasSiblingWithSameSlug(db, website_id, slug, website.vps_id, prevCreds.host);
          const cleanRes = await purgeWebsiteFromVps({
            ...prevCreds,
            slug,
            domains: prevDomains,
            skipSlugFiles: skipOldSlug,
            onLog: (line) => emit(`[old-vps] ${line}`),
          });
          if (cleanRes.cleaned) {
            emit(`✓ Removed old files, antibot & nginx configs from ${prevCreds.host}`);
          } else {
            emit(`⚠ Previous VPS cleanup skipped: ${cleanRes.reason || 'unknown'}`);
          }
        } catch (cleanErr) {
          emit(`⚠ Previous VPS ${prevCreds.host} cleanup skipped (unreachable): ${cleanErr.message}`);
        }
      }

      const ok = dnsResults.filter(r => r.ok).length;
      const fail = dnsResults.filter(r => !r.ok).length;
      await writeAudit(req, `Moved website "${website.name || slug}" to VPS ${targetVps.host}`, 'vps', {
        website_id, from_vps_id: website.vps_id, to_vps_id: target_vps_id, to_host: targetVps.host, dns: dnsResults,
      });
      if (website.owner_id && website.owner_id !== req.user.id) {
        createNotification(null, website.owner_id, {
          type: 'info', title: 'Website Moved',
          message: `"${website.name || slug}" moved to VPS ${targetVps.host} by Outlaws Team`,
        }).catch(() => {});
      }
      metricsCache.clear();
      session.status = 'done';
      sessionEmit(session, { type: 'done', message: `Move complete — ${ok} domain(s) deployed, ${fail} failed` });
    } catch (err) {
      if (client) try { client.end(); } catch {}
      session.status = 'error';
      sessionEmit(session, { type: 'error', message: `Move failed: ${err.message}` });
    }
  })();
});

// ─── POST /assign ──────────────────────────────────────────────────────────
// God-only: assign a registered VPS to a different user.
router.post('/assign', async (req, res) => {
  if (req.effectiveUserId != null) return res.status(403).json({ error: 'god-only' });
  const { vps_id, owner_id } = req.body || {};
  if (!vps_id) return res.status(400).json({ error: 'vps_id required' });

  try {
    const db = getAdapter();
    const vps = await db.get(`SELECT id, host, owner_id FROM vpses WHERE id = ?`, [vps_id]);
    if (!vps) return res.status(404).json({ error: 'VPS not found' });

    if (owner_id != null) {
      const user = await db.get(`SELECT id, username FROM users WHERE id = ?`, [owner_id]);
      if (!user) return res.status(404).json({ error: 'user not found' });
      await db.run(`UPDATE vpses SET owner_id = ? WHERE id = ?`, [owner_id, vps_id]);
      await writeAudit(req, `Assigned VPS ${vps.host} to user ${user.username}`, 'vps', { vps_id, host: vps.host, owner_id, username: user.username });
      createNotification(null, owner_id, {
        type: 'info', title: 'VPS Assigned',
        message: `VPS ${vps.host} was assigned to you by Outlaws Team`,
      }).catch(() => {});
    } else {
      const prevOwner = vps.owner_id;
      await db.run(`UPDATE vpses SET owner_id = NULL WHERE id = ?`, [vps_id]);
      await writeAudit(req, `Unassigned VPS ${vps.host} (owner cleared)`, 'vps', { vps_id, host: vps.host });
      if (prevOwner && prevOwner !== req.user.id) {
        createNotification(null, prevOwner, {
          type: 'warning', title: 'VPS Unassigned',
          message: `VPS ${vps.host} was unassigned from you by Outlaws Team`,
        }).catch(() => {});
      }
    }
    metricsCache.clear();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── POST /remove ──────────────────────────────────────────────────────────
// Removes a VPS from the panel.
// - Panel VPS: DB-only (deletes panel_vps_* setting rows so we never self-destruct).
// - Non-panel VPS: returns an SSE `session_id` immediately, purges every attached
//   website's deployed files, antibot sidecar, and nginx/SSL configs on the remote
//   box (falling back cleanly to DB removal if unreachable), steps back linked domain
//   statuses, and removes the vpses row + clears website VPS columns.
router.post('/remove', requireAction('vps', 'control'), async (req, res) => {
  const { host, is_panel } = req.body || {};
  if (!host || typeof host !== 'string') return res.status(400).json({ error: 'host required' });

  const db = getAdapter();
  try {
    if (is_panel) {
      if (req.effectiveUserId != null) return res.status(403).json({ error: 'panel VPS is god-only' });
      const keys = ['panel_vps_host', 'panel_vps_ssh_port', 'panel_vps_ssh_user'];
      for (const k of keys) {
        await db.run(`DELETE FROM settings WHERE key = ?`, [k]);
      }
      await writeAudit(req, `Removed panel VPS ${host}`, 'vps', { host });
      metricsCache.clear();
      _hostState.delete(host);
      return res.json({ ok: true, target: 'panel', host });
    }

    const vpsRow = req.effectiveUserId != null
      ? await db.get(`SELECT * FROM vpses WHERE host = ? AND owner_id = ?`, [host, req.effectiveUserId])
      : await db.get(`SELECT * FROM vpses WHERE host = ?`, [host]);

    const attachedSites = vpsRow
      ? await db.all(`SELECT * FROM websites WHERE vps_id = ?`, [vpsRow.id])
      : (req.effectiveUserId != null
          ? await db.all(`SELECT * FROM websites WHERE vps_host = ? AND owner_id = ?`, [host, req.effectiveUserId])
          : await db.all(`SELECT * FROM websites WHERE vps_host = ?`, [host]));

    if (!vpsRow && !attachedSites.length) {
      return res.status(404).json({ error: 'no VPS with that host' });
    }

    const session = createSession('remove-vps', req.user?.id);
    const emit = (msg, level = 'info') => sessionEmit(session, { type: 'log', message: msg, level: level === 'success' ? 'ok' : level });

    res.json({
      ok: true,
      target: 'vps',
      host,
      session_id: session.id,
      sites_count: attachedSites.length,
    });

    (async () => {
      try {
        emit(`Removing VPS ${host} (${attachedSites.length} attached website${attachedSites.length !== 1 ? 's' : ''})…`);

        // Resolve SSH creds from registry row first, falling back to attached sites or host siblings.
        const credSite = attachedSites.find(s => s.vps_ssh_pass || s.vps_ssh_key);
        const creds = await resolveVpsAuthFallback(db, {
          vpsId: vpsRow?.id || null,
          host,
          port: (vpsRow && vpsRow.ssh_port) || (credSite && credSite.vps_ssh_port) || 22,
          user: (vpsRow && vpsRow.ssh_user) || (credSite && credSite.vps_ssh_user) || 'root',
          pass: (vpsRow && vpsRow.ssh_pass) || (credSite && credSite.vps_ssh_pass) || null,
          key:  (vpsRow && vpsRow.ssh_key)  || (credSite && credSite.vps_ssh_key)  || null,
        });

        let vpsUnreachable = false;
        let remoteWarning = null;
        let purgedCount = 0;

        if (attachedSites.length) {
          if (!creds.pass && !creds.key) {
            vpsUnreachable = true;
            remoteWarning = 'missing SSH credentials';
            emit('⚠ Missing SSH credentials for VPS — skipping remote purge, unlinking panel DB only', 'warn');
          } else {
            emit(`$ ssh ${creds.user}@${creds.host}:${creds.port}`, 'cmd');
          }

          for (let i = 0; i < attachedSites.length; i++) {
            const w = attachedSites[i];
            const siteSlug = w.demo_slug || (w.name || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
            const { domainRows, domainNames } = await collectWebsiteDomains(db, w.id, w);
            emit(`── [${i + 1}/${attachedSites.length}] Purging ${w.name || siteSlug} ──`, 'cmd');

            if (!vpsUnreachable && creds.pass || (!vpsUnreachable && creds.key)) {
              try {
                const purgeRes = await purgeWebsiteFromVps({
                  ...creds,
                  slug: siteSlug,
                  domains: domainNames,
                  skipSlugFiles: false,
                  onLog: (line, lvl) => emit(line, lvl),
                });
                if (purgeRes.cleaned) {
                  purgedCount++;
                } else if (purgeRes.reason) {
                  remoteWarning = purgeRes.reason;
                  emit(`⚠ ${purgeRes.reason}`, 'warn');
                }
              } catch (sshErr) {
                vpsUnreachable = true;
                remoteWarning = sshErr.message || 'VPS unreachable';
                emit(`⚠ VPS ${host} unreachable (${remoteWarning}) — falling back to panel DB cleanup`, 'warn');
              }
            }

            // Step back attached VPS domain rows so DomainMonitor stops probing a removed site
            for (const d of domainRows) {
              if (['live', 'vps_configured', 'ssl_issued'].includes(d.status)) {
                const nextStatus = d.cf_zone_id ? 'nameservers_active' : 'pending_nameservers';
                await db.run(
                  `UPDATE domains SET status = ?, uptime_ok = NULL, ssl_status = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
                  [nextStatus, d.id]
                );
              }
            }
          }

          const ids = attachedSites.map(s => s.id);
          const placeholders = ids.map(() => '?').join(',');
          await db.run(
            `UPDATE websites
                SET vps_host = NULL, vps_ssh_pass = NULL, vps_ssh_key = NULL, vps_id = NULL,
                    deploy_status = 'not_deployed'
              WHERE id IN (${placeholders})`,
            ids
          );
          emit(`✓ Unlinked ${attachedSites.length} website(s) in panel database`, 'ok');
        }

        if (vpsRow) {
          await db.run(`DELETE FROM vpses WHERE id = ?`, [vpsRow.id]);
          emit(`✓ Deleted VPS ${host} from server registry`, 'ok');
        }

        await writeAudit(req, `Removed VPS ${host}${attachedSites.length ? ` (detached ${attachedSites.length} website${attachedSites.length !== 1 ? 's' : ''}, purged ${purgedCount})` : ''}`, 'vps', {
          vps_id: vpsRow?.id || null,
          host,
          sites: attachedSites.map(s => ({ id: s.id, name: s.name })),
          purged_count: purgedCount,
          warning: remoteWarning,
        });

        metricsCache.clear();
        _hostState.delete(host);

        {
          const actor = await actorLabel(req.user.id);
          const targetOwner = vpsRow?.owner_id || req.user.id;
          notifyOwnerAndGods(null, targetOwner, {
            type: 'warning', event: 'vps_removed',
            title: 'VPS Removed',
            message: `${actor} removed VPS ${host}${attachedSites.length ? ` (${attachedSites.length} site${attachedSites.length !== 1 ? 's' : ''} detached)` : ''}.`,
            link: '/vps',
          }, { actorId: req.user.id });
        }

        session.status = 'done';
        sessionEmit(session, {
          type: 'done',
          ok: true,
          warning: remoteWarning || null,
          message: remoteWarning
            ? `✓ VPS ${host} removed from panel (remote skipped: ${remoteWarning})`
            : `✓ VPS ${host} purged and removed from panel`,
        });
      } catch (err) {
        session.status = 'error';
        sessionEmit(session, { type: 'error', message: err.message || 'Remove failed' });
      }
    })();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// ─── POST /detach-site ─────────────────────────────────────────────────────
// Streams remote SSH cleanup (files, antibot service, nginx/SSL configs) via SSE
// with graceful fallback if the VPS is offline, then unassigns the website in DB.
router.post('/detach-site', requireAction('vps', 'control'), async (req, res) => {
  const { website_id } = req.body || {};
  if (!website_id) return res.status(400).json({ error: 'website_id required' });

  try {
    const db = getAdapter();
    const w = await db.get(`SELECT * FROM websites WHERE id = ?`, [website_id]);
    if (!w) return res.status(404).json({ error: 'Website not found' });
    if (req.effectiveUserId != null && Number(w.owner_id) !== Number(req.effectiveUserId)) {
      return res.status(403).json({ error: 'not your website' });
    }
    if (!w.vps_id && !w.vps_host) return res.status(400).json({ error: 'Website is not assigned to any VPS' });

    const siteSlug = w.demo_slug || (w.name || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
    const creds = await resolveWebsiteVpsCreds(db, w);
    const { domainRows, domainNames } = await collectWebsiteDomains(db, website_id, w);
    const skipSlugFiles = creds ? await hasSiblingWithSameSlug(db, website_id, siteSlug, w.vps_id, creds.host) : false;
    const targetHost = (creds && creds.host) || w.vps_host || '';

    const session = createSession('detach-site', req.user?.id);
    const emit = (msg, level = 'info') => sessionEmit(session, { type: 'log', message: msg, level: level === 'success' ? 'ok' : level });

    res.json({ ok: true, session_id: session.id, host: targetHost });

    (async () => {
      try {
        emit(`Removing "${w.name || siteSlug}" from VPS ${targetHost || '(unknown)'}…`);
        let remoteCleaned = false;
        let remoteWarning = null;

        if (creds && creds.host) {
          if (!creds.pass && !creds.key) {
            remoteWarning = 'missing SSH credentials';
            emit('⚠ Missing SSH credentials — skipping remote purge, will unlink in panel DB', 'warn');
          } else {
            emit(`$ ssh ${creds.user || 'root'}@${creds.host}:${creds.port || 22}`, 'cmd');
            try {
              const purgeRes = await purgeWebsiteFromVps({
                ...creds,
                slug: siteSlug,
                domains: domainNames,
                skipSlugFiles,
                onLog: (line, lvl) => emit(line, lvl),
              });
              remoteCleaned = !!purgeRes.cleaned;
              if (!remoteCleaned && purgeRes.reason) {
                remoteWarning = purgeRes.reason;
                emit(`⚠ ${purgeRes.reason}`, 'warn');
              }
            } catch (sshErr) {
              remoteWarning = sshErr.message || 'VPS unreachable';
              emit(`⚠ Remote cleanup skipped (${remoteWarning}) — falling back to panel DB unlink`, 'warn');
            }
          }
        }

        await db.run(
          `UPDATE websites
              SET vps_id = NULL, vps_host = NULL, vps_ssh_pass = NULL, vps_ssh_key = NULL,
                  deploy_status = 'not_deployed'
            WHERE id = ?`,
          [website_id]
        );
        emit(`✓ Unlinked "${w.name || siteSlug}" from VPS in panel database`, 'ok');

        let steppedBack = 0;
        for (const d of domainRows) {
          if (['live', 'vps_configured', 'ssl_issued'].includes(d.status)) {
            const nextStatus = d.cf_zone_id ? 'nameservers_active' : 'pending_nameservers';
            await db.run(
              `UPDATE domains SET status = ?, uptime_ok = NULL, ssl_status = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
              [nextStatus, d.id]
            );
            steppedBack++;
          }
        }
        if (steppedBack) {
          emit(`✓ Reset ${steppedBack} linked domain(s) to pending status`, 'ok');
        }

        await writeAudit(req, `Detached website ${w.name || siteSlug} from VPS ${targetHost}${remoteCleaned ? ' (purged remote files)' : ' (DB unlink only)'}`, 'vps', {
          website_id,
          name: w.name,
          slug: siteSlug,
          vps_id: w.vps_id,
          vps_host: targetHost,
          remote_cleaned: remoteCleaned,
          warning: remoteWarning,
          domains_cleaned: domainNames,
        });

        if (w.owner_id && w.owner_id !== req.user.id) {
          createNotification(null, w.owner_id, {
            type: 'warning', title: 'Website Detached',
            message: `"${w.name || siteSlug}" was removed from VPS ${targetHost} by Outlaws Team`,
          }).catch(() => {});
        }

        metricsCache.clear();
        session.status = 'done';
        sessionEmit(session, {
          type: 'done',
          ok: true,
          remote_cleaned: remoteCleaned,
          warning: remoteWarning,
          message: remoteWarning
            ? `✓ Unlinked "${w.name || siteSlug}" in panel (remote skipped: ${remoteWarning})`
            : `✓ Purged and removed "${w.name || siteSlug}" from ${targetHost}`,
        });
      } catch (err) {
        session.status = 'error';
        sessionEmit(session, { type: 'error', message: err.message || 'Detach failed' });
      }
    })();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// ─── God-Only: Promote Existing VPS to Panel VPS ───────────────────────────

async function upsertSetting(db, key, value) {
  const row = await db.get('SELECT key FROM settings WHERE key = ?', [key]);
  if (row) {
    await db.run('UPDATE settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?', [String(value ?? ''), key]);
  } else {
    await db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)', [key, String(value ?? '')]);
  }
}

function getLocalGitRepoDefault() {
  try {
    const raw = execSync('git remote get-url origin', { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
    if (raw) return raw.replace(/\/\/[^@/]+@/, '//');
  } catch {}
  return '';
}

async function loadCloudflareAuth(db) {
  const rows = await db.all(
    `SELECT key, value FROM settings WHERE key IN ('deploy_env_CLOUDFLARE_API_EMAIL','deploy_env_CLOUDFLARE_API_TOKEN','deploy_env_CLOUDFLARE_API_KEY')`
  );
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  const email = (map.deploy_env_CLOUDFLARE_API_EMAIL || process.env.CLOUDFLARE_API_EMAIL || '').trim();
  const token = (map.deploy_env_CLOUDFLARE_API_TOKEN || map.deploy_env_CLOUDFLARE_API_KEY || process.env.CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_KEY || '').trim();
  if (!token) return null;
  const headers = email
    ? { 'X-Auth-Email': email, 'X-Auth-Key': token, 'Content-Type': 'application/json' }
    : { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  return { email, token, headers };
}

async function configurePanelCloudflareAndSsl({ db, client, domain, hostIp, emit }) {
  const cleanDom = String(domain || '').toLowerCase().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
  if (!cleanDom) return { hasSsl: false };

  let hasSsl = false;
  let certPath = '/etc/ssl/alp-panel/origin.crt';
  let keyPath  = '/etc/ssl/alp-panel/origin.key';

  try {
    const cfAuth = await loadCloudflareAuth(db);
    if (!cfAuth) {
      emit('⚠ No Cloudflare credentials configured — skipping automatic DNS & Origin SSL (make sure DNS A record points to this IP)', 'warn');
    } else {
      // Find matching CF zone for cleanDom or its root domain
      const labels = cleanDom.split('.');
      const candidates = [cleanDom];
      if (labels.length > 2) candidates.push(labels.slice(-2).join('.'));
      if (labels.length > 3) candidates.push(labels.slice(-3).join('.'));

      let zone = null;
      for (const zName of candidates) {
        const zr = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(zName)}`, { headers: cfAuth.headers });
        const zj = await zr.json();
        if (zj.success && Array.isArray(zj.result) && zj.result.length) {
          zone = zj.result[0];
          break;
        }
      }

      if (!zone) {
        emit(`⚠ No Cloudflare zone found for ${cleanDom} — skipping automatic DNS/SSL update`, 'warn');
      } else {
        // Point A record for cleanDom to hostIp (update existing if present, else create)
        const existingRecsRes = await fetch(
          `https://api.cloudflare.com/client/v4/zones/${zone.id}/dns_records?type=A&name=${encodeURIComponent(cleanDom)}`,
          { headers: cfAuth.headers }
        );
        const existingRecsJson = await existingRecsRes.json();
        const existingA = existingRecsJson.success && existingRecsJson.result?.[0];
        if (existingA) {
          await fetch(`https://api.cloudflare.com/client/v4/zones/${zone.id}/dns_records/${existingA.id}`, {
            method: 'PUT',
            headers: cfAuth.headers,
            body: JSON.stringify({ type: 'A', name: cleanDom, content: hostIp, proxied: true, ttl: 1 }),
          });
          emit(`✓ Updated Cloudflare DNS A ${cleanDom} → ${hostIp} (proxied)`, 'ok');
        } else {
          await fetch(`https://api.cloudflare.com/client/v4/zones/${zone.id}/dns_records`, {
            method: 'POST',
            headers: cfAuth.headers,
            body: JSON.stringify({ type: 'A', name: cleanDom, content: hostIp, proxied: true, ttl: 1 }),
          });
          emit(`✓ Created Cloudflare DNS A ${cleanDom} → ${hostIp} (proxied)`, 'ok');
        }

        // Issue Cloudflare 15-yr Origin CA cert if zone is active & X-Auth-Key or Origin CA access works
        if (zone.status === 'active') {
          await sshExec(client, `mkdir -p /etc/ssl/alp-panel && openssl req -new -newkey rsa:2048 -nodes -keyout ${keyPath} -out /etc/ssl/alp-panel/origin.csr -subj "/CN=${cleanDom}" -addext "subjectAltName=DNS:${cleanDom}" 2>&1`);
          const csr = (await sshExec(client, 'cat /etc/ssl/alp-panel/origin.csr')).stdout.trim();
          const certRes = await fetch('https://api.cloudflare.com/client/v4/certificates', {
            method: 'POST',
            headers: cfAuth.headers,
            body: JSON.stringify({
              hostnames: [cleanDom],
              requested_validity: 5475,
              request_type: 'origin-rsa',
              csr,
            }),
          });
          const certJson = await certRes.json();
          if (certJson.success && certJson.result?.certificate) {
            const b64 = Buffer.from(certJson.result.certificate).toString('base64');
            await sshExec(client, `echo '${b64}' | base64 -d > ${certPath} && chmod 600 ${keyPath}`);
            emit(`✓ Installed Cloudflare Origin SSL cert for ${cleanDom}`, 'ok');
            hasSsl = true;
          } else {
            emit(`⚠ Could not issue Origin CA cert (${certJson.errors?.[0]?.message || 'check CF key'}) — will serve HTTP + self-signed fallback`, 'warn');
          }
        }
      }
    }
  } catch (e) {
    emit(`⚠ Cloudflare/SSL setup warning: ${e.message}`, 'warn');
  }

  return { hasSsl, certPath, keyPath, cleanDom };
}

router.get('/panel-defaults', async (req, res) => {
  if (req.user?.role !== 'god' || req.effectiveUserId != null) {
    return res.status(403).json({ error: 'god-only' });
  }
  try {
    const db = getAdapter();
    const rows = await db.all(
      `SELECT key, value FROM settings
        WHERE key IN ('panel_vps_host','panel_domain','deploy_git_repo','deploy_git_branch','deploy_app_dir','deploy_pm2_name','panel_port')`
    );
    const cfg = Object.fromEntries(rows.map(r => [r.key, r.value]));
    res.json({
      current_panel_host: cfg.panel_vps_host || '',
      panel_domain:       cfg.panel_domain || process.env.PANEL_DOMAIN || '',
      git_repo:           cfg.deploy_git_repo || getLocalGitRepoDefault(),
      git_branch:         cfg.deploy_git_branch || 'main',
      app_dir:            cfg.deploy_app_dir || '/var/www/alp',
      pm2_name:           cfg.deploy_pm2_name || 'alp',
      node_port:          cfg.panel_port || '3000',
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/set-panel-vps', async (req, res) => {
  if (req.user?.role !== 'god' || req.effectiveUserId != null) {
    return res.status(403).json({ error: 'Panel VPS configuration is god-only' });
  }
  const {
    host,
    install_now = true,
    panel_domain = '',
    git_repo = '',
    git_branch = 'main',
    app_dir = '/var/www/alp',
    pm2_name = 'alp',
  } = req.body || {};

  const cleanHost = String(host || '').trim();
  if (!cleanHost) return res.status(400).json({ error: 'host is required' });

  const db = getAdapter();
  try {
    const vpsRow = await db.get('SELECT * FROM vpses WHERE host = ? LIMIT 1', [cleanHost]);
    const creds = await resolveVpsAuthFallback(db, {
      vpsId: vpsRow?.id || null,
      host: cleanHost,
      port: vpsRow?.ssh_port || 22,
      user: vpsRow?.ssh_user || 'root',
      pass: vpsRow?.ssh_pass || null,
      key:  vpsRow?.ssh_key  || null,
    });
    if (!creds.pass && !creds.key) {
      return res.status(400).json({ error: `No stored SSH credentials found for ${cleanHost}` });
    }

    const existingSettingsRows = await db.all(
      `SELECT key, value FROM settings WHERE key IN ('deploy_git_repo','deploy_git_branch','deploy_app_dir','deploy_pm2_name','panel_port','panel_domain')`
    );
    const existingCfg = Object.fromEntries(existingSettingsRows.map(r => [r.key, r.value]));

    const resolvedRepo   = String(git_repo || existingCfg.deploy_git_repo || getLocalGitRepoDefault() || '').trim();
    const resolvedBranch = String(git_branch || existingCfg.deploy_git_branch || 'main').trim() || 'main';
    const resolvedDir    = String(app_dir || existingCfg.deploy_app_dir || '/var/www/alp').trim() || '/var/www/alp';
    const resolvedPm2    = String(pm2_name || existingCfg.deploy_pm2_name || 'alp').trim() || 'alp';
    const resolvedPort   = String(existingCfg.panel_port || '3000').trim() || '3000';
    const cleanDomain    = String(panel_domain || '').toLowerCase().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();

    if (install_now && !resolvedRepo) {
      return res.status(400).json({ error: 'Git repository URL is required to install the panel' });
    }

    await upsertSetting(db, 'panel_vps_host', cleanHost);
    await upsertSetting(db, 'panel_vps_ssh_port', String(creds.port || 22));
    await upsertSetting(db, 'panel_vps_ssh_user', String(creds.user || 'root'));
    await upsertSetting(db, 'deploy_ssh_auth', creds.key ? 'key' : 'password');
    if (creds.key)  await upsertSetting(db, 'deploy_ssh_key', creds.key);
    if (creds.pass) await upsertSetting(db, 'deploy_ssh_pass', creds.pass);
    if (panel_domain !== undefined && cleanDomain) {
      await upsertSetting(db, 'panel_domain', cleanDomain);
      process.env.PANEL_DOMAIN = cleanDomain;
    }
    if (resolvedRepo) await upsertSetting(db, 'deploy_git_repo', resolvedRepo);
    await upsertSetting(db, 'deploy_git_branch', resolvedBranch);
    await upsertSetting(db, 'deploy_app_dir', resolvedDir);
    await upsertSetting(db, 'deploy_pm2_name', resolvedPm2);

    metricsCache.clear();
    await writeAudit(req, `Set Panel VPS to ${cleanHost}${install_now ? ' (installing panel)' : ' (linked settings only)'}`, 'deploy', {
      host: cleanHost, install_now: !!install_now, panel_domain: cleanDomain || null, app_dir: resolvedDir,
    });

    if (!install_now) {
      return res.json({ ok: true, host: cleanHost, installed: false, message: `${cleanHost} is now set as the Panel VPS` });
    }

    const session = createSession('set-panel-vps', req.user?.id);
    const emit = (msg, level = 'info') => sessionEmit(session, { type: 'log', message: msg, level: level === 'success' ? 'ok' : level });
    res.json({ ok: true, host: cleanHost, session_id: session.id });

    (async () => {
      let client = null;
      try {
        emit(`Hosting Admin Panel on ${cleanHost}…`);
        emit(`$ ssh ${creds.user}@${cleanHost}:${creds.port}`, 'cmd');
        client = await sshConnect({
          host: cleanHost,
          port: Number(creds.port) || 22,
          username: creds.user || 'root',
          password: creds.pass || undefined,
          privateKey: creds.key || undefined,
        });
        emit(`✓ Connected to ${cleanHost}`, 'ok');

        // 1. Check / install prerequisites + Node.js 22 + PM2 + nginx
        emit('── [1/6] Checking Node.js 22, PM2, git & nginx ──', 'cmd');
        await sshExec(client, 'command -v git >/dev/null && command -v curl >/dev/null || (export DEBIAN_FRONTEND=noninteractive && apt-get update -qq && apt-get install -y -qq git curl build-essential >/dev/null 2>&1)');

        const nodeChk = await sshExec(client, 'node -v 2>/dev/null || echo MISSING');
        const nodeVer = String(nodeChk.stdout || '').trim();
        const nodeMajor = parseInt((nodeVer.match(/v(\d+)/) || [])[1] || '0', 10);
        if (nodeMajor >= 22) {
          emit(`✓ Node.js ${nodeVer} already installed`, 'ok');
        } else {
          emit('Installing Node.js 22 LTS…');
          const nCode = await sshExecStream(client, 'curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs 2>&1', (line) => { if (line.trim()) emit(line); });
          if (nCode !== 0) throw new Error('Failed to install Node.js 22');
          emit('✓ Node.js 22 installed', 'ok');
        }

        const pm2Chk = await sshExec(client, 'command -v pm2 >/dev/null && echo OK || echo MISSING');
        if (String(pm2Chk.stdout || '').includes('MISSING')) {
          emit('Installing PM2 globally…');
          const pCode = await sshExecStream(client, 'npm install -g pm2 2>&1', (line) => { if (line.trim()) emit(line); });
          if (pCode !== 0) throw new Error('Failed to install PM2');
        }
        emit('✓ PM2 ready', 'ok');

        const ngChk = await sshExec(client, 'command -v nginx >/dev/null && echo OK || echo MISSING');
        if (String(ngChk.stdout || '').includes('MISSING')) {
          emit('Installing nginx…');
          await sshExec(client, 'export DEBIAN_FRONTEND=noninteractive && apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq nginx >/dev/null 2>&1 && systemctl enable --now nginx >/dev/null 2>&1');
        }
        emit('✓ nginx ready', 'ok');

        // 2. Clone or update repository
        emit(`── [2/6] Syncing repository to ${resolvedDir} ──`, 'cmd');
        const dirChk = await sshExec(client, `test -d "${resolvedDir}/.git" && echo YES || echo NO`);
        if (String(dirChk.stdout || '').includes('YES')) {
          const gCode = await sshExecStream(client, `cd "${resolvedDir}" && git fetch origin "${resolvedBranch}" 2>&1 && git reset --hard "origin/${resolvedBranch}" 2>&1`, (line) => { if (line.trim()) emit(line); });
          if (gCode !== 0) throw new Error('git fetch/reset failed');
        } else {
          await sshExec(client, `mkdir -p "$(dirname "${resolvedDir}")"`);
          const cCode = await sshExecStream(client, `git clone --branch "${resolvedBranch}" "${resolvedRepo}" "${resolvedDir}" 2>&1`, (line) => { if (line.trim()) emit(line); });
          if (cCode !== 0) throw new Error('git clone failed');
        }
        emit(`✓ Repository synced (${resolvedBranch})`, 'ok');

        // 3. Install dependencies
        emit('── [3/6] Installing Node dependencies ──', 'cmd');
        const npmCode = await sshExecStream(client, `cd "${resolvedDir}" && (npm ci --omit=dev --no-audit 2>&1 || npm install --omit=dev --no-audit 2>&1) | tail -25`, (line) => { if (line.trim()) emit(line); });
        if (npmCode !== 0) throw new Error('npm install failed');
        emit('✓ Dependencies installed', 'ok');

        // 4. Write .env (from deploy_env_* settings + fallback runtime env keys so DB/CF connect cleanly)
        emit('── [4/6] Writing panel .env configuration ──', 'cmd');
        const envRows = await db.all(`SELECT key, value FROM settings WHERE key LIKE 'deploy_env_%' ORDER BY key`);
        const envMap = {};
        for (const r of envRows) {
          const k = r.key.replace(/^deploy_env_/, '');
          if (r.value != null && String(r.value) !== '') envMap[k] = String(r.value);
        }
        const carryKeys = [
          'PORT', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY', 'SUPABASE_ANON_KEY',
          'JWT_SECRET', 'ANTIBOT_SECRET', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_API_EMAIL',
          'CLOUDFLARE_ACCOUNT_ID', 'PANEL_DOMAIN',
        ];
        for (const k of carryKeys) {
          if (!envMap[k] && process.env[k]) envMap[k] = String(process.env[k]);
        }
        if (cleanDomain) {
          envMap.PANEL_DOMAIN = cleanDomain;
          envMap.ADMIN_HOST = cleanDomain;
        }
        envMap.PORT = envMap.PORT || resolvedPort;
        envMap.NODE_ENV = envMap.NODE_ENV || 'production';

        const envLines = Object.entries(envMap).map(([k, v]) => `${k}="${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
        const b64Env = Buffer.from(envLines.join('\n') + '\n').toString('base64');
        await sshExec(client, `echo '${b64Env}' | base64 -d > "${resolvedDir}/.env" && chmod 600 "${resolvedDir}/.env"`);
        emit(`✓ Wrote ${resolvedDir}/.env (${envLines.length} variables)`, 'ok');

        // 5. Start or restart PM2
        emit(`── [5/6] Starting PM2 process "${resolvedPm2}" ──`, 'cmd');
        const pmDesc = await sshExec(client, `pm2 describe "${resolvedPm2}" 2>&1`);
        if (String(pmDesc.stdout || '').includes('status') && !String(pmDesc.stdout || '').includes('errored')) {
          await sshExecStream(client, `cd "${resolvedDir}" && pm2 restart "${resolvedPm2}" --update-env 2>&1`, (line) => { if (line.trim()) emit(line); });
        } else {
          await sshExecStream(client, `cd "${resolvedDir}" && PORT=${resolvedPort} pm2 start server.js --name "${resolvedPm2}" --env production 2>&1`, (line) => { if (line.trim()) emit(line); });
        }
        await sshExec(client, 'pm2 save 2>&1 || true');
        emit(`✓ PM2 "${resolvedPm2}" online`, 'ok');

        // 6. Configure nginx + Cloudflare DNS / Origin SSL
        emit('── [6/6] Configuring nginx & DNS ──', 'cmd');
        const effectiveDomain = cleanDomain || String(existingCfg.panel_domain || '').trim();
        if (effectiveDomain) {
          const sslInfo = await configurePanelCloudflareAndSsl({
            db, client, domain: effectiveDomain, hostIp: cleanHost, emit,
          });
          let ngConf;
          if (sslInfo.hasSsl) {
            ngConf = [
              `# ALP Admin Panel — ${effectiveDomain}`,
              'server {',
              '    listen 80; listen [::]:80;',
              `    server_name ${effectiveDomain};`,
              '    return 301 https://$host$request_uri;',
              '}',
              'server {',
              '    listen 443 ssl http2; listen [::]:443 ssl http2;',
              `    server_name ${effectiveDomain};`,
              `    ssl_certificate     ${sslInfo.certPath};`,
              `    ssl_certificate_key ${sslInfo.keyPath};`,
              '    ssl_protocols       TLSv1.2 TLSv1.3;',
              '    client_max_body_size 50M;',
              '    location / {',
              `        proxy_pass http://127.0.0.1:${resolvedPort};`,
              '        proxy_http_version 1.1;',
              '        proxy_set_header Upgrade $http_upgrade;',
              '        proxy_set_header Connection "upgrade";',
              '        proxy_set_header Host $host;',
              '        proxy_set_header X-Real-IP $remote_addr;',
              '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
              '        proxy_set_header X-Forwarded-Proto $scheme;',
              '        proxy_cache_bypass $http_upgrade;',
              '        proxy_buffering off;',
              '        proxy_read_timeout 3600s;',
              '    }',
              '}',
            ].join('\n');
          } else {
            ngConf = [
              `# ALP Admin Panel — ${effectiveDomain}`,
              'server {',
              '    listen 80; listen [::]:80;',
              `    server_name ${effectiveDomain};`,
              '    client_max_body_size 50M;',
              '    location / {',
              `        proxy_pass http://127.0.0.1:${resolvedPort};`,
              '        proxy_http_version 1.1;',
              '        proxy_set_header Upgrade $http_upgrade;',
              '        proxy_set_header Connection "upgrade";',
              '        proxy_set_header Host $host;',
              '        proxy_set_header X-Real-IP $remote_addr;',
              '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
              '        proxy_set_header X-Forwarded-Proto $scheme;',
              '        proxy_cache_bypass $http_upgrade;',
              '        proxy_buffering off;',
              '        proxy_read_timeout 3600s;',
              '    }',
              '}',
            ].join('\n');
          }
          const b64Ng = Buffer.from(ngConf + '\n').toString('base64');
          await sshExec(client, `echo '${b64Ng}' | base64 -d > /etc/nginx/sites-available/alp && ln -sf /etc/nginx/sites-available/alp /etc/nginx/sites-enabled/alp`);
          const ngTest = await sshExec(client, 'nginx -t 2>&1');
          if ((ngTest.stdout + ngTest.stderr).includes('successful')) {
            await sshExec(client, 'systemctl reload nginx 2>&1');
            emit(`✓ nginx serving panel for ${effectiveDomain}`, 'ok');
          } else {
            emit(`⚠ nginx test warning: ${(ngTest.stdout + ngTest.stderr).trim()}`, 'warn');
          }
        } else {
          const catchallChk = await sshExec(client, 'test -f /etc/nginx/sites-enabled/_default-catchall && echo YES || echo NO');
          if (String(catchallChk.stdout || '').includes('YES')) {
            emit(`⚠ Websites catch-all nginx rule active on ${cleanHost} — set a Panel Domain so nginx routes cleanly without touching hosted sites`, 'warn');
          } else {
            const ngConf = [
              '# ALP Admin Panel (default port 80)',
              'server {',
              '    listen 80 default_server;',
              '    server_name _;',
              '    client_max_body_size 50M;',
              '    location / {',
              `        proxy_pass http://127.0.0.1:${resolvedPort};`,
              '        proxy_http_version 1.1;',
              '        proxy_set_header Upgrade $http_upgrade;',
              '        proxy_set_header Connection "upgrade";',
              '        proxy_set_header Host $host;',
              '        proxy_set_header X-Real-IP $remote_addr;',
              '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
              '        proxy_cache_bypass $http_upgrade;',
              '        proxy_buffering off;',
              '        proxy_read_timeout 3600s;',
              '    }',
              '}',
            ].join('\n');
            const b64Ng = Buffer.from(ngConf + '\n').toString('base64');
            await sshExec(client, `echo '${b64Ng}' | base64 -d > /etc/nginx/sites-available/alp && ln -sf /etc/nginx/sites-available/alp /etc/nginx/sites-enabled/alp && rm -f /etc/nginx/sites-enabled/default`);
            const ngTest = await sshExec(client, 'nginx -t 2>&1');
            if ((ngTest.stdout + ngTest.stderr).includes('successful')) {
              await sshExec(client, 'systemctl reload nginx 2>&1');
              emit(`✓ nginx configured on http://${cleanHost}/`, 'ok');
            }
          }
        }

        client.end();
        client = null;
        metricsCache.clear();
        session.status = 'done';
        sessionEmit(session, {
          type: 'done',
          ok: true,
          message: `✓ Panel is now hosted and running on ${cleanHost}${effectiveDomain ? ` (${effectiveDomain})` : ''}`,
        });
      } catch (err) {
        if (client) try { client.end(); } catch {}
        session.status = 'error';
        sessionEmit(session, { type: 'error', message: err.message || 'Panel setup failed' });
      }
    })();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

module.exports = router;
