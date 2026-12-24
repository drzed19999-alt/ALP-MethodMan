/**
 * Scrapers Hub Routes (`/api/scrapers`)
 *
 * Bridges the ALP VPS Admin Panel with the Windows RDP Scraper Worker:
 *  - Remote RDP credentials & 1-click SSH/SFTP provisioning
 *  - One-time Windows OpenSSH activator script for fresh RDPs
 *  - Self-contained fallback PowerShell Worker Installer download
 *  - Live RocketReach operations (Sign-In Browser, Proxy Manager, 2-Step Company Picker, Scrape & Stop)
 *  - Cloud Leads Vault (incremental sync from RDP, search/view runs, export CSV / Company CSV / JSON / OutLaws HTML)
 */
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const router = express.Router();

const config = require('../config/default');
const { authenticateToken, requirePage, requireAction } = require('../middleware/auth');
const { writeAudit } = require('../services/audit');
const { createSession, sessionEmit } = require('../services/deploySession');
const scraperManager = require('../services/scraperManager');
const rdpProvisioner = require('../services/rdpProvisioner');
const scraperReport = require('../services/scraperReport');

function inferPanelOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function runInScope(req, run) {
  if (!req || !req.user || !run) return false;
  if (req.user.role === 'god' && req.effectiveUserId == null) return true;
  const targetUid = req.effectiveUserId != null ? Number(req.effectiveUserId) : Number(req.user.id);
  if (run.owner_id == null) return req.user.role === 'god' || req.user.role === 'super_admin';
  return Number(run.owner_id) === targetUid;
}

function safeFilenameSlug(text) {
  return String(text || 'rocketreach')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'rocketreach';
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. PUBLIC / WORKER-AUTHENTICATED ENDPOINTS (No Admin JWT Required)
// ═════════════════════════════════════════════════════════════════════════════

// ─── GET /api/scrapers/rdp-ssh-init/:token ──────────────────────────────────
// Served to `irm https://<panel>/api/scrapers/rdp-ssh-init/<token> | iex` on fresh Windows RDPs
router.get('/rdp-ssh-init/:token', (req, res) => {
  const meta = scraperManager.getSshBootstrapMeta(req.params.token);
  if (!meta) {
    return res.status(404).type('text/plain').send('Write-Host "Bootstrap token expired or invalid. Generate a new command from the ALP Panel." -ForegroundColor Red');
  }
  const origin = inferPanelOrigin(req).replace(/\/+$/, '');
  const script = rdpProvisioner.buildOpenSshInitScript({
    sshPort: meta.sshPort,
    panelOrigin: origin,
    pingUrl: origin ? `${origin}/api/scrapers/rdp-ssh-init/${req.params.token}/ping` : '',
  });
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/plain; charset=utf-8').send(script);
});

// ─── GET /api/scrapers/rdp-ssh-init/:token/ping ─────────────────────────────
// Live progress callback sent by Windows RDP during Port 3389 OpenSSH bootstrap
router.get('/rdp-ssh-init/:token/ping', (req, res) => {
  scraperManager.recordSshBootstrapPing(req.params.token, String(req.query.m || 'running'));
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/plain').send('ok');
});

// ─── POST /api/scrapers/worker/sync-run ─────────────────────────────────────
// Called incrementally (after each scraped page) and on completion by the RDP Python worker
router.post('/worker/sync-run', express.json({ limit: '25mb' }), async (req, res) => {
  try {
    const token = String(req.headers['x-worker-token'] || '');
    const valid = await scraperManager.verifyWorkerToken(token);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid worker token' });
    }

    const { runId, company, contacts, stats = {}, status, errorMessage } = req.body || {};
    if (!runId) {
      return res.status(400).json({ error: 'runId is required' });
    }

    const existing = await scraperManager.getRunById(runId, false);
    if (!existing) {
      return res.status(404).json({ error: 'Run record not found' });
    }

    const computedStats = Array.isArray(contacts)
      ? scraperManager.computeStats(contacts, { ...existing.stats, ...stats })
      : { ...existing.stats, ...stats };

    const patch = { stats: computedStats };
    if (company !== undefined) patch.company = company;
    if (Array.isArray(contacts)) patch.contacts = contacts;
    if (status) {
      patch.status = status;
      if (status === 'completed' || status === 'failed') {
        patch.finishedAt = new Date().toISOString();
      }
    }
    if (errorMessage !== undefined) patch.errorMessage = errorMessage;

    await scraperManager.updateRunRecord(runId, patch);
    const updated = await scraperManager.getRunById(runId, false);
    scraperManager.broadcastToAdmins('scraper:run-updated', { run: updated });

    res.json({ ok: true, stats: computedStats });
  } catch (err) {
    console.error('[scrapers/worker/sync-run] error:', err.message);
    res.status(500).json({ error: err.message || 'Sync failed' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. EXPORT ENDPOINT (Supports Header JWT OR ?token= Query Param for Downloads)
// ═════════════════════════════════════════════════════════════════════════════

router.use('/runs/:id/export', (req, res, next) => {
  if (!req.headers.authorization && req.query && req.query.token) {
    req.headers.authorization = `Bearer ${String(req.query.token)}`;
  }
  next();
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. ADMIN AUTHENTICATED ROUTES
// ═════════════════════════════════════════════════════════════════════════════

router.use(authenticateToken);
router.use(requirePage('scrapers'));

// ─── GET /api/scrapers/overview ─────────────────────────────────────────────
router.get('/overview', async (req, res) => {
  try {
    const cfg = await scraperManager.loadRdpSettings();
    const ownerScope = (req.user.role === 'god' && req.effectiveUserId == null)
      ? null
      : (req.effectiveUserId != null ? req.effectiveUserId : req.user.id);

    const runs = await scraperManager.listRuns({
      scraperId: String(req.query.scraper || 'rocketreach'),
      ownerId: ownerScope,
      limit: 60,
    });

    res.json({
      scrapers: [
        {
          id: 'rocketreach',
          name: 'RocketReach',
          domain: 'rocketreach.co',
          description: 'Company dossier + employee contact discovery & credit-controlled unlocking',
          defaultDir: `${cfg.baseDir.replace(/[\\/]+$/, '')}\\rocketreach.co`,
        },
      ],
      worker: scraperManager.getWorkerState(),
      rdp: {
        configured: Boolean(cfg.host),
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        hasPassword: Boolean(cfg.password),
        passwordHint: cfg.password ? scraperManager.maskSecret(cfg.password) : '',
        baseDir: cfg.baseDir,
        repoUrl: cfg.repoUrl,
        panelUrl: cfg.panelUrl || inferPanelOrigin(req),
        workerTokenHint: scraperManager.maskSecret(cfg.workerToken),
      },
      runs,
    });
  } catch (err) {
    console.error('[scrapers/overview] error:', err.message);
    res.status(500).json({ error: 'Failed to load scrapers overview' });
  }
});

// ─── GET /api/scrapers/rdp-config ───────────────────────────────────────────
router.get('/rdp-config', async (req, res) => {
  try {
    const cfg = await scraperManager.loadRdpSettings();
    res.json({
      host: cfg.host,
      port: cfg.port,
      username: cfg.username,
      hasPassword: Boolean(cfg.password),
      passwordHint: cfg.password ? scraperManager.maskSecret(cfg.password) : '',
      baseDir: cfg.baseDir,
      repoUrl: cfg.repoUrl,
      panelUrl: cfg.panelUrl || inferPanelOrigin(req),
      workerTokenHint: scraperManager.maskSecret(cfg.workerToken),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT /api/scrapers/rdp-config ───────────────────────────────────────────
router.put('/rdp-config', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.panelUrl) {
      const current = await scraperManager.loadRdpSettings();
      if (!current.panelUrl) body.panelUrl = inferPanelOrigin(req);
    }
    const updated = await scraperManager.saveRdpSettings(body);

    await writeAudit(req, 'Updated Scrapers Windows RDP configuration', 'settings', {
      host: body.host,
      port: body.port,
      username: body.username,
      updatedFields: updated.filter(f => f !== 'password' && f !== 'sshKey'),
      passwordChanged: updated.includes('password'),
    });

    const cfg = await scraperManager.loadRdpSettings();
    res.json({
      ok: true,
      updated,
      rdp: {
        configured: Boolean(cfg.host),
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        hasPassword: Boolean(cfg.password),
        passwordHint: cfg.password ? scraperManager.maskSecret(cfg.password) : '',
        baseDir: cfg.baseDir,
        repoUrl: cfg.repoUrl,
        panelUrl: cfg.panelUrl || inferPanelOrigin(req),
        workerTokenHint: scraperManager.maskSecret(cfg.workerToken),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to save RDP settings' });
  }
});

// ─── POST /api/scrapers/worker-token/regenerate ─────────────────────────────
router.post('/worker-token/regenerate', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const token = await scraperManager.regenerateWorkerToken();
    await writeAudit(req, 'Regenerated RDP Scraper Worker token', 'security', {});
    res.json({
      ok: true,
      workerTokenHint: scraperManager.maskSecret(token),
      message: 'Worker token rotated. Run "Restart / Deploy Worker" to push the new token to your RDP.',
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/scrapers/rdp/ssh-bootstrap ───────────────────────────────────
// Generates a fresh 30-min PowerShell one-liner to enable OpenSSH on a stock Windows RDP
router.post('/rdp/ssh-bootstrap', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const cfg = await scraperManager.loadRdpSettings();
    const origin = (cfg.panelUrl || inferPanelOrigin(req)).replace(/\/+$/, '');
    const token = scraperManager.issueSshBootstrapToken(cfg.port || 22);
    const bootstrapUrl = `${origin}/api/scrapers/rdp-ssh-init/${token}`;
    const bootstrapCommand = `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm '${bootstrapUrl}' | iex"`;
    res.json({
      ok: true,
      port: cfg.port || 22,
      bootstrapUrl,
      bootstrapCommand,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/scrapers/rdp/provision ───────────────────────────────────────
// Modes: 'full' | 'requirements' | 'update-scraper' | 'restart-worker' | 'test-ssh'
router.post('/rdp/provision', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const mode = String((req.body && req.body.mode) || 'full');
    const validModes = new Set(['full', 'requirements', 'update-scraper', 'restart-worker', 'test-ssh']);
    if (!validModes.has(mode)) {
      return res.status(400).json({ error: `Invalid provisioning mode: ${mode}` });
    }

    const cfg = await scraperManager.loadRdpSettings();
    if (!cfg.host) {
      return res.status(400).json({ error: 'Configure your Windows RDP Host/IP and Password first.' });
    }
    if (!cfg.password && !cfg.sshKey) {
      return res.status(400).json({ error: 'RDP Password (or SSH Key) is required for remote setup.' });
    }

    const origin = (cfg.panelUrl || inferPanelOrigin(req)).replace(/\/+$/, '');

    // Fast TCP pre-check on RDP SSH port; if closed on Linux VPS, check Port 3389 for zero-touch FreeRDP bootstrap
    const probe = await rdpProvisioner.probeTcpPort(cfg.host, cfg.port, 4500);
    let needsRdp3389Bootstrap = false;
    if (!probe.reachable) {
      if (process.platform === 'linux') {
        const probe3389 = await rdpProvisioner.probeTcpPort(cfg.host, 3389, 4500);
        if (probe3389.reachable) {
          needsRdp3389Bootstrap = true;
        }
      }

      if (!needsRdp3389Bootstrap) {
        const token = scraperManager.issueSshBootstrapToken(cfg.port || 22);
        const bootstrapUrl = `${origin}/api/scrapers/rdp-ssh-init/${token}`;
        const bootstrapCommand = `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm '${bootstrapUrl}' | iex"`;

        return res.status(200).json({
          ok: false,
          code: 'SSH_UNREACHABLE',
          host: cfg.host,
          port: cfg.port,
          reason: probe.reason,
          bootstrapUrl,
          bootstrapCommand,
          message: `TCP port ${cfg.port} (OpenSSH) and automated Port 3389 bootstrap are not reachable on ${cfg.host} (${probe.reason}). Run the 1-line PowerShell activator once on your RDP to enable OpenSSH.`,
        });
      }
    }

    const session = createSession('scraper_rdp', req.user.id);
    await writeAudit(req, `Started RDP remote provisioning (${mode}${needsRdp3389Bootstrap ? ' + auto-3389' : ''})`, 'deploy', {
      host: cfg.host,
      port: cfg.port,
      mode,
      needsRdp3389Bootstrap,
      sessionId: session.id,
    });

    // Run asynchronously; client watches via AlpTerminal.streamModal({ sessionId })
    setImmediate(() => {
      rdpProvisioner.runProvisioningSession({
        mode,
        session,
        panelOrigin: origin,
        needsRdp3389Bootstrap,
      }).catch((err) => {
        sessionEmit(session, { type: 'error', message: err.message || 'Provisioning crashed' });
      });
    });

    res.json({ ok: true, sessionId: session.id, mode, autoBootstrap3389: needsRdp3389Bootstrap });
  } catch (err) {
    console.error('[scrapers/rdp/provision] error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to start RDP provisioning' });
  }
});

// ─── GET /api/scrapers/worker-bundle ────────────────────────────────────────
// Self-contained PowerShell installer with pre-configured credentials for manual 1-click setup if desired
router.get('/worker-bundle', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const cfg = await scraperManager.loadRdpSettings();
    const origin = (cfg.panelUrl || inferPanelOrigin(req)).replace(/\/+$/, '');
    const scraperDir = `${cfg.baseDir.replace(/[\\/]+$/, '')}\\rocketreach.co`;
    const workerDir = rdpProvisioner.WORKER_REMOTE_DIR;

    const readB64 = (name) => fs.readFileSync(path.join(rdpProvisioner.WORKER_LOCAL_DIR, name)).toString('base64');
    const configB64 = Buffer.from(JSON.stringify({
      panel_url: origin,
      worker_token: cfg.workerToken,
      scraper_dir: scraperDir,
      worker_dir: workerDir,
    }, null, 2), 'utf8').toString('base64');

    const psInstaller = `# ============================================================================
# ALP OutLaws — All-in-One Windows RDP Scraper & Worker Installer
# Pre-configured for Panel: ${origin}
# ============================================================================
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host ""
Write-Host "  [$] OUTLAWS ALP — Setting up RocketReach Scraper & Live Worker..." -ForegroundColor Yellow

$BaseDir    = "${cfg.baseDir.replace(/"/g, '')}"
$ScraperDir = "${scraperDir.replace(/"/g, '')}"
$WorkerDir  = "${workerDir.replace(/"/g, '')}"
$RepoUrl    = "${cfg.repoUrl.replace(/"/g, '')}"

New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null
New-Item -ItemType Directory -Force -Path $WorkerDir | Out-Null

# Ensure Git
$env:Path = "C:\\Program Files\\Git\\cmd;C:\\Program Files\\Python312;C:\\Program Files\\Python312\\Scripts;" + [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "  -> Installing Git for Windows..." -ForegroundColor Cyan
  $gitExe = "$env:TEMP\\git-installer.exe"
  Invoke-WebRequest -Uri "https://github.com/git-for-windows/git/releases/download/v2.47.1.windows.1/Git-2.47.1-64-bit.exe" -OutFile $gitExe -UseBasicParsing
  Start-Process $gitExe -ArgumentList "/VERYSILENT /NORESTART /NOCANCEL /SP-" -Wait
  $env:Path = "C:\\Program Files\\Git\\cmd;" + $env:Path
}

# Ensure Python 3.12
$pyBin = $null
foreach ($c in @("C:\\Program Files\\Python312\\python.exe", "C:\\Program Files\\Python311\\python.exe", "python")) {
  try {
    $v = & $c -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
    if ($v -and ([version]$v -ge [version]"3.9")) { $pyBin = $c; break }
  } catch {}
}
if (-not $pyBin) {
  Write-Host "  -> Installing Python 3.12..." -ForegroundColor Cyan
  $pyExe = "$env:TEMP\\python-3.12.8-amd64.exe"
  Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe" -OutFile $pyExe -UseBasicParsing
  Start-Process $pyExe -ArgumentList "/quiet InstallAllUsers=1 PrependPath=1 Include_test=0 Include_pip=1" -Wait
  $pyBin = "C:\\Program Files\\Python312\\python.exe"
}

if (-not (Test-Path "$ScraperDir\\rocketreach_scraper.py")) {
  Write-Host "  -> Cloning RocketReach scraper into $ScraperDir..." -ForegroundColor Cyan
  & git clone $RepoUrl $ScraperDir
}

$venvPy = "$ScraperDir\\.venv\\Scripts\\python.exe"
if (-not (Test-Path $venvPy)) {
  Write-Host "  -> Creating Python .venv..." -ForegroundColor Cyan
  & $pyBin -m venv "$ScraperDir\\.venv"
}

Write-Host "  -> Installing Playwright & Worker dependencies..." -ForegroundColor Cyan
& $venvPy -m pip install --upgrade pip --quiet
& $venvPy -m pip install "playwright>=1.49" "python-socketio[client]>=5.11" "websocket-client>=1.7" "requests>=2.31" --quiet
& $venvPy -m playwright install chromium

# Write worker bundle files
[IO.File]::WriteAllBytes("$WorkerDir\\worker.py", [Convert]::FromBase64String("${readB64('worker.py')}"))
[IO.File]::WriteAllBytes("$WorkerDir\\rocketreach_bridge.py", [Convert]::FromBase64String("${readB64('rocketreach_bridge.py')}"))
[IO.File]::WriteAllBytes("$WorkerDir\\start-worker.bat", [Convert]::FromBase64String("${readB64('start-worker.bat')}"))
[IO.File]::WriteAllBytes("$WorkerDir\\Disconnect-Keep-GUI.bat", [Convert]::FromBase64String("${readB64('Disconnect-Keep-GUI.bat')}"))
[IO.File]::WriteAllBytes("$WorkerDir\\config.json", [Convert]::FromBase64String("${configB64}"))

$desk = [Environment]::GetFolderPath('Desktop')
if ($desk -and (Test-Path $desk)) {
  Copy-Item "$WorkerDir\\Disconnect-Keep-GUI.bat" "$desk\\Disconnect-Keep-GUI.bat" -Force -ErrorAction SilentlyContinue
  Copy-Item "$WorkerDir\\start-worker.bat" "$desk\\ALP-Scraper-Worker.bat" -Force -ErrorAction SilentlyContinue
}

Write-Host "  [OK] Setup complete! Launching ALP Scraper Worker..." -ForegroundColor Green
Start-Process -FilePath "$WorkerDir\\start-worker.bat" -WorkingDirectory $WorkerDir
`;

    res.setHeader('Content-Disposition', 'attachment; filename="Install-ALP-RDP-Worker.ps1"');
    res.type('text/plain; charset=utf-8').send(psInstaller);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. ROCKETREACH LIVE OPERATIONS (Dispatched to RDP Worker)
// ═════════════════════════════════════════════════════════════════════════════

// ─── POST /api/scrapers/rocketreach/login ───────────────────────────────────
router.post('/rocketreach/login', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const w = scraperManager.getWorkerState();
    if (!w.online) {
      return res.status(400).json({ error: 'Windows RDP Worker is offline. Start or provision the RDP worker first.' });
    }
    if (w.busy) {
      return res.status(409).json({ error: `RDP Worker is currently busy (${w.busyAction || 'running job'}).` });
    }

    const session = createSession('scraper_login', req.user.id);
    await scraperManager.sendWorkerCommand('worker:login', { sessionId: session.id }, 15000);
    await writeAudit(req, 'Launched RocketReach sign-in browser on RDP', 'settings', {});

    res.json({
      ok: true,
      sessionId: session.id,
      message: 'Chromium sign-in window opened and streaming into ALP Panel.',
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── POST /api/scrapers/rocketreach/browser-input ───────────────────────────
// Relays mouse click, scroll, keyboard key, or pasted text from ALP Panel to RDP Playwright
router.post('/rocketreach/browser-input', (req, res) => {
  if (req.user && req.user.role !== 'god') {
    let perms = {};
    try {
      perms = typeof req.user.permissions === 'object'
        ? (req.user.permissions || {})
        : JSON.parse(req.user.permissions || '{}');
    } catch {}
    const actions = (perms.actions && perms.actions.scrapers) || {};
    if (actions['manage-worker'] === false && actions['run'] === false) {
      return res.status(403).json({
        error: 'You do not have permission to interact with the scraper browser.',
        code: 'ACTION_PERMISSION_REVOKED',
      });
    }
  }

  const body = req.body || {};
  const validTypes = new Set(['click', 'insert_text', 'key', 'wheel', 'reload']);
  if (!validTypes.has(body.type)) {
    return res.status(400).json({ error: 'Invalid browser input type' });
  }

  const ok = scraperManager.sendBrowserInput({
    type: body.type,
    x: body.x != null ? Number(body.x) : undefined,
    y: body.y != null ? Number(body.y) : undefined,
    text: body.text != null ? String(body.text).slice(0, 2000) : undefined,
    key: body.key != null ? String(body.key).slice(0, 40) : undefined,
    deltaY: body.deltaY != null ? Number(body.deltaY) : undefined,
  });

  if (!ok) {
    return res.status(400).json({ error: 'Windows RDP Worker is offline.' });
  }
  res.json({ ok: true });
});

// ─── POST /api/scrapers/rocketreach/proxy ───────────────────────────────────
// body: { action: 'set' | 'direct' | 'clear' | 'check', proxy?: 'USER:PASS:HOST:PORT' }
router.post('/rocketreach/proxy', requireAction('scrapers', 'manage-worker'), async (req, res) => {
  try {
    const w = scraperManager.getWorkerState();
    if (!w.online) {
      return res.status(400).json({ error: 'Windows RDP Worker is offline.' });
    }

    const { action = 'check', proxy = '' } = req.body || {};
    const validActions = new Set(['set', 'direct', 'clear', 'check']);
    if (!validActions.has(action)) {
      return res.status(400).json({ error: 'Invalid proxy action' });
    }

    const session = createSession('scraper_proxy', req.user.id);
    await scraperManager.sendWorkerCommand('worker:proxy', {
      action,
      proxy: String(proxy || '').trim(),
      sessionId: session.id,
    }, 15000);

    await writeAudit(req, `Updated/checked RocketReach proxy on RDP (${action})`, 'settings', { action });
    res.json({ ok: true, sessionId: session.id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── POST /api/scrapers/rocketreach/companies-search ────────────────────────
// Step 1 of 2-step Company Search: returns matching company cards for UI selection
router.post('/rocketreach/companies-search', requireAction('scrapers', 'run'), async (req, res) => {
  try {
    const w = scraperManager.getWorkerState();
    if (!w.online) {
      return res.status(400).json({ error: 'Windows RDP Worker is offline.' });
    }
    if (w.busy) {
      return res.status(409).json({ error: `RDP Worker is currently busy (${w.busyAction || 'running job'}).` });
    }

    const query = String((req.body && req.body.query) || '').trim();
    if (!query) {
      return res.status(400).json({ error: 'Company name is required.' });
    }

    const resp = await scraperManager.sendWorkerCommand('worker:company-preview', { query }, 90000);
    res.json({
      ok: true,
      companies: Array.isArray(resp.companies) ? resp.companies : [],
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Company lookup failed' });
  }
});

// ─── POST /api/scrapers/rocketreach/run ─────────────────────────────────────
router.post('/rocketreach/run', requireAction('scrapers', 'run'), async (req, res, next) => {
  // Enforce separate `unlock` permission whenever unlock > 0 or 'all'
  const rawUnlock = String((req.body && req.body.unlock) ?? '0').trim().toLowerCase();
  const usesUnlockCredits = rawUnlock === 'all' || (parseInt(rawUnlock, 10) > 0);
  if (usesUnlockCredits) {
    return requireAction('scrapers', 'unlock')(req, res, () => _handleStartRun(req, res).catch(next));
  }
  return _handleStartRun(req, res).catch(next);
});

async function _handleStartRun(req, res) {
  const w = scraperManager.getWorkerState();
  if (!w.online) {
    return res.status(400).json({ error: 'Windows RDP Worker is offline. Ensure the RDP worker is connected first.' });
  }
  if (w.busy) {
    return res.status(409).json({ error: `RDP Worker is already running a task (${w.busyAction || w.activeRunId || 'busy'}).` });
  }

  const body = req.body || {};
  const mode = body.mode === 'company' ? 'company' : 'people';
  const query = String(body.query || '').trim();
  if (!query) {
    return res.status(400).json({ error: mode === 'company' ? 'Company name is required.' : 'Search keyword is required.' });
  }

  const rawPages = String(body.pages ?? (mode === 'company' ? '5' : '3')).trim().toLowerCase();
  const pages = rawPages === 'all' ? 'all' : Math.max(1, parseInt(rawPages, 10) || 3);

  const pageSize = [10, 25, 50].includes(Number(body.pageSize)) ? Number(body.pageSize) : 50;
  const delay = Math.max(3, Math.min(60, Number(body.delay) || 3));

  const rawUnlock = String(body.unlock ?? '0').trim().toLowerCase();
  const unlock = rawUnlock === 'all' ? 'all' : Math.max(0, parseInt(rawUnlock, 10) || 0);

  const pick = mode === 'company' ? Math.max(1, parseInt(body.pick, 10) || 1) : null;

  const ownerId = req.effectiveUserId != null ? req.effectiveUserId : req.user.id;
  const runId = `rr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const session = createSession('scraper_run', req.user.id, 60 * 60 * 1000);

  const params = { pages, pageSize, delay, unlock, pick };
  const run = await scraperManager.createRunRecord({
    id: runId,
    scraperId: 'rocketreach',
    ownerId,
    mode,
    query,
    params,
    sessionId: session.id,
  });

  try {
    await scraperManager.sendWorkerCommand('worker:job-start', {
      runId,
      sessionId: session.id,
      mode,
      query,
      params,
    }, 20000);
  } catch (err) {
    await scraperManager.updateRunRecord(runId, {
      status: 'failed',
      errorMessage: err.message,
      finishedAt: new Date().toISOString(),
    });
    return res.status(500).json({ error: err.message });
  }

  await writeAudit(req, `Started RocketReach ${mode} scrape: "${query}"`, 'general', {
    runId,
    mode,
    query,
    params,
  });

  scraperManager.broadcastToAdmins('scraper:run-updated', { run });
  res.status(201).json({ ok: true, run, sessionId: session.id });
}

// ─── POST /api/scrapers/runs/:id/stop ───────────────────────────────────────
router.post('/runs/:id/stop', requireAction('scrapers', 'run'), async (req, res) => {
  try {
    const run = await scraperManager.getRunById(req.params.id, false);
    if (!run || !runInScope(req, run)) {
      return res.status(404).json({ error: 'Scrape run not found' });
    }

    await scraperManager.updateRunRecord(run.id, { status: 'stopping' });
    await scraperManager.sendWorkerCommand('worker:job-stop', { runId: run.id }, 12000);

    const updated = await scraperManager.getRunById(run.id, false);
    scraperManager.broadcastToAdmins('scraper:run-updated', { run: updated });

    res.json({ ok: true, message: 'Stop signal sent — saving finished pages & contacts…' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. CLOUD LEADS VAULT (Read, Export & Delete Runs 24/7)
// ═════════════════════════════════════════════════════════════════════════════

// ─── GET /api/scrapers/runs/:id ─────────────────────────────────────────────
router.get('/runs/:id', async (req, res) => {
  try {
    const run = await scraperManager.getRunById(req.params.id, true);
    if (!run || !runInScope(req, run)) {
      return res.status(404).json({ error: 'Scrape run not found' });
    }
    res.json({ ok: true, run });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load scrape run details' });
  }
});

// ─── GET /api/scrapers/runs/:id/export?format=csv|company_csv|json|html ─────
router.get('/runs/:id/export', async (req, res) => {
  try {
    const run = await scraperManager.getRunById(req.params.id, true);
    if (!run || !runInScope(req, run)) {
      return res.status(404).json({ error: 'Scrape run not found' });
    }

    const format = String(req.query.format || 'csv').toLowerCase();
    const slug = safeFilenameSlug(run.company_name || run.query || run.id);
    const stamp = String(run.created_at || '').slice(0, 10).replace(/-/g, '') || 'export';

    if (format === 'json') {
      const payload = run.company
        ? { company: run.company, employees: run.contacts || [] }
        : (run.contacts || []);
      res.setHeader('Content-Disposition', `attachment; filename="${slug}_${stamp}.json"`);
      return res.type('application/json; charset=utf-8').send(JSON.stringify(payload, null, 2));
    }

    if (format === 'company_csv') {
      const csv = scraperReport.buildCompanyCsv(run.company);
      res.setHeader('Content-Disposition', `attachment; filename="${slug}_${stamp}_company.csv"`);
      return res.type('text/csv; charset=utf-8').send(csv);
    }

    if (format === 'html') {
      const html = scraperReport.buildHtmlReport({
        query: run.query,
        contacts: run.contacts || [],
        company: run.company,
        createdAt: run.created_at,
      });
      if (req.query.inline === '1') {
        return res.type('text/html; charset=utf-8').send(html);
      }
      res.setHeader('Content-Disposition', `attachment; filename="${slug}_${stamp}.html"`);
      return res.type('text/html; charset=utf-8').send(html);
    }

    // Default: Contacts CSV (Excel UTF-8 BOM)
    const csv = scraperReport.buildContactsCsv(run.contacts || []);
    res.setHeader('Content-Disposition', `attachment; filename="${slug}_${stamp}.csv"`);
    return res.type('text/csv; charset=utf-8').send(csv);
  } catch (err) {
    console.error('[scrapers/export] error:', err.message);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ─── DELETE /api/scrapers/runs/:id ──────────────────────────────────────────
router.delete('/runs/:id', requireAction('scrapers', 'delete'), async (req, res) => {
  try {
    const existing = await scraperManager.getRunById(req.params.id, false);
    if (!existing || !runInScope(req, existing)) {
      return res.status(404).json({ error: 'Scrape run not found' });
    }
    if (existing.status === 'running' || existing.status === 'stopping') {
      return res.status(409).json({ error: 'Stop the active run before deleting it.' });
    }

    await scraperManager.deleteRunById(existing.id);
    await writeAudit(req, `Deleted RocketReach scrape run: "${existing.query}"`, 'general', {
      runId: existing.id,
      query: existing.query,
      contacts: existing.stats?.total_contacts || 0,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete scrape run' });
  }
});

module.exports = router;
