/**
 * Windows RDP Remote Provisioner (SSH + SFTP over Port 22)
 *
 * Connects from the Linux VPS (or local ALP host) to a Windows Server RDP via
 * OpenSSH, installs Git + Python 3.12 + RocketReach Scraper + Playwright Chromium,
 * deploys the ALP RDP Worker package, and launches it inside the interactive
 * RDP desktop session (`schtasks /IT`) so headed Chromium windows appear
 * visibly on the user's RDP desktop.
 */
'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { sshConnect, sshExec, sshExecStream } = require('./deploy/ssh');
const { sessionEmit } = require('./deploySession');
const scraperManager = require('./scraperManager');

const WORKER_LOCAL_DIR = path.join(__dirname, 'rdp-scraper-worker');
const WORKER_REMOTE_DIR = 'C:\\Outlawz\\ALP-Worker';

/**
 * Fast TCP reachability probe on `host:port` before attempting SSH handshake.
 */
function probeTcpPort(host, port = 22, timeoutMs = 4500) {
  return new Promise((resolve) => {
    if (!host) return resolve({ reachable: false, reason: 'Host is empty' });
    const sock = new net.Socket();
    let settled = false;
    const finish = (reachable, reason = '') => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve({ reachable, reason });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true, 'ok'));
    sock.once('timeout', () => finish(false, 'Connection timed out'));
    sock.once('error', (err) => finish(false, err.code || err.message || 'Connection refused'));
    try {
      sock.connect(parseInt(port, 10) || 22, host);
    } catch (err) {
      finish(false, err.message);
    }
  });
}

/**
 * Encode a PowerShell script as UTF-16LE Base64 so `powershell.exe -EncodedCommand`
 * runs cleanly whether Windows sshd uses `cmd.exe` or `powershell.exe` as default shell.
 */
function buildPsCommand(psScript) {
  const wrapped = `$ErrorActionPreference = 'Stop';\r\n$ProgressPreference = 'SilentlyContinue';\r\n[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;\r\n` + psScript;
  const b64 = Buffer.from(wrapped, 'utf16le').toString('base64');
  return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${b64}`;
}

async function runPs(client, psScript) {
  return sshExec(client, buildPsCommand(psScript));
}

async function runPsStream(client, psScript, session) {
  return sshExecStream(client, buildPsCommand(psScript), (line, channel) => {
    const clean = String(line || '').trimEnd();
    if (!clean) return;
    // Filter noisy PowerShell CLIXML progress fragments when stderr emits #< CLIXML
    if (clean.startsWith('#< CLIXML') || clean.includes('<Objs Version=')) return;
    sessionEmit(session, {
      type: 'log',
      message: clean,
      level: channel === 'stderr' && /error|exception|fatal/i.test(clean) ? 'warn' : undefined,
    });
  });
}

/**
 * Upload text or binary buffers to a Windows OpenSSH SFTP path (`C:/Outlawz/ALP-Worker/file`).
 */
function sftpWriteFiles(client, filesMap) {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) return reject(err);
      const entries = Object.entries(filesMap);
      let idx = 0;

      const next = () => {
        if (idx >= entries.length) {
          try { sftp.end(); } catch {}
          return resolve();
        }
        const [winPath, content] = entries[idx++];
        // Windows OpenSSH SFTP accepts `/C:/path/to/file` or `C:/path/to/file`
        const posixPath = '/' + winPath.replace(/\\/g, '/').replace(/^\/+/, '');
        const ws = sftp.createWriteStream(posixPath);
        let done = false;
        ws.on('error', (e) => {
          if (done) return;
          done = true;
          // Retry without leading slash in case of custom SFTP root
          const fallbackWs = sftp.createWriteStream(winPath.replace(/\\/g, '/'));
          fallbackWs.on('error', (e2) => {
            try { sftp.end(); } catch {}
            reject(new Error(`SFTP write failed for ${winPath}: ${e2.message || e.message}`));
          });
          fallbackWs.on('close', () => next());
          fallbackWs.end(content);
        });
        ws.on('close', () => {
          if (done) return;
          done = true;
          next();
        });
        ws.end(content);
      };

      next();
    });
  });
}

/**
 * Generate the one-time PowerShell script that installs & enables Windows OpenSSH Server
 * (`sshd`) + Firewall rule on a stock Windows Server / Windows 10/11 RDP.
 */
function buildOpenSshInitScript({ sshPort = 22, panelOrigin = '', pingUrl = '' }) {
  const port = parseInt(sshPort, 10) || 22;
  const safePing = String(pingUrl || '').replace(/"/g, '');
  const scriptUrl = safePing ? safePing.replace(/\/ping$/, '') : '';
  return `# ============================================================================
# ALP OutLaws — Windows RDP OpenSSH Activator (Run in Administrator PowerShell)
# ============================================================================
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Send-Ping($m) {
  if ("${safePing}") {
    try {
      Invoke-WebRequest -Uri ("${safePing}?m=" + [uri]::EscapeDataString([string]$m)) -UseBasicParsing -TimeoutSec 5 | Out-Null
    } catch {}
  }
}

Write-Host ""
Write-Host "  [$] OUTLAWS ALP — Enabling Remote Management (OpenSSH Port ${port})..." -ForegroundColor Yellow
Send-Ping "Bootstrap script started on $env:COMPUTERNAME"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Send-Ping "Requesting Administrator elevation..."
  $localPs = "$env:TEMP\\alp_sshd_init.ps1"
  if (-not (Test-Path $localPs)) {
    if ($PSCommandPath -and (Test-Path $PSCommandPath)) {
      Copy-Item -Path $PSCommandPath -Destination $localPs -Force
    } elseif ("${scriptUrl}") {
      Invoke-WebRequest -Uri "${scriptUrl}" -OutFile $localPs -UseBasicParsing
    }
  }
  if (Test-Path $localPs) {
    Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"$localPs\`""
    exit 0
  }
  Send-Ping "ERROR: PowerShell is not running as Administrator"
  Write-Host "  [!] Please run PowerShell as Administrator!" -ForegroundColor Red
  exit 1
}

try {
  # 1. Install OpenSSH Server (official Win32-OpenSSH MSI first for fast ~6s setup, Windows Capability fallback)
  $sshdSvc = Get-Service -Name sshd -ErrorAction SilentlyContinue
  if (-not $sshdSvc) {
    Send-Ping "Downloading & installing Microsoft OpenSSH-Win64.msi..."
    Write-Host "  -> Downloading official Microsoft Win32-OpenSSH MSI..." -ForegroundColor Cyan
    $installed = $false
    try {
      $msi = "$env:TEMP\\OpenSSH-Win64.msi"
      Invoke-WebRequest -Uri "https://github.com/PowerShell/Win32-OpenSSH/releases/latest/download/OpenSSH-Win64.msi" -OutFile $msi -UseBasicParsing
      $proc = Start-Process msiexec.exe -ArgumentList "/i \`"$msi\`" /qn /norestart" -Wait -PassThru
      Remove-Item $msi -Force -ErrorAction SilentlyContinue
      if ($proc.ExitCode -eq 0 -and (Get-Service -Name sshd -ErrorAction SilentlyContinue)) {
        $installed = $true
      }
    } catch {}
    if (-not $installed) {
      Send-Ping "MSI unavailable; installing Windows OpenSSH.Server capability..."
      Write-Host "  -> Falling back to Windows OpenSSH Server capability..." -ForegroundColor Cyan
      Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
    }
  }

  # 2. Start sshd first so C:\\ProgramData\\ssh\\sshd_config is generated
  Send-Ping "Starting sshd service & opening Firewall TCP port ${port}..."
  Set-Service -Name sshd -StartupType Automatic
  Start-Service sshd

  if (${port} -ne 22) {
    $cfgPath = "$env:ProgramData\\ssh\\sshd_config"
    if (Test-Path $cfgPath) {
      $raw = Get-Content $cfgPath -Raw
      if ($raw -match '(?m)^#?Port\\s+\\d+') {
        $raw = $raw -replace '(?m)^#?Port\\s+\\d+', "Port ${port}"
      } else {
        $raw = "Port ${port}\`r\`n" + $raw
      }
      Set-Content -Path $cfgPath -Value $raw -Encoding UTF8
      Restart-Service sshd
    }
  }

  # 3. Ensure Windows Firewall allows TCP ${port} across all profiles
  try { & netsh.exe advfirewall firewall delete rule name="ALP-OpenSSH-${port}" 2>$null | Out-Null } catch {}
  try { & netsh.exe advfirewall firewall add rule name="ALP-OpenSSH-${port}" dir=in action=allow protocol=TCP localport=${port} | Out-Null } catch {}
  try {
    $ruleName = "ALP-OpenSSH-Server-${port}"
    Remove-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
    New-NetFirewallRule -Name $ruleName -DisplayName "ALP OpenSSH Server (${port})" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -Profile Any -LocalPort ${port} | Out-Null
  } catch {}

  Send-Ping "OpenSSH Server is RUNNING on port ${port}!"
  Write-Host ""
  Write-Host "  [OK] OpenSSH Server is RUNNING on TCP port ${port}!" -ForegroundColor Green
  Write-Host "  [->] Return to your ALP Panel (${panelOrigin || 'Scrapers Page'}) and click 'Setup & Provision RDP' now." -ForegroundColor Yellow
  Write-Host ""
} catch {
  Send-Ping ("ERROR: " + $_.Exception.Message)
  throw
}
`;
}

/**
 * Local bash helper for running Ubuntu VPS provisioning commands with streaming logs.
 */
function execLocal(cmd, args = [], opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout || 15000, env: opts.env || process.env }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function runBashStream(command, session) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], { env: process.env });
    let bufOut = '';
    let bufErr = '';
    const flush = (buf, level) => {
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, '').trim();
        if (line && session) sessionEmit(session, { type: 'log', message: line, level });
        buf = buf.slice(nl + 1);
      }
      return buf;
    };
    child.stdout.on('data', d => { bufOut = flush(bufOut + String(d)); });
    child.stderr.on('data', d => { bufErr = flush(bufErr + String(d)); });
    child.on('error', err => {
      if (session) sessionEmit(session, { type: 'log', message: err.message, level: 'warn' });
      resolve(1);
    });
    child.on('close', code => {
      if (bufOut.trim() && session) sessionEmit(session, { type: 'log', message: bufOut.trim() });
      if (bufErr.trim() && session) sessionEmit(session, { type: 'log', message: bufErr.trim() });
      resolve(code ?? 1);
    });
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function findFreeXDisplay() {
  for (let d = 95; d <= 118; d++) {
    if (!fs.existsSync(`/tmp/.X${d}-lock`)) return d;
  }
  return 99;
}

function setXClipboard(disp, text) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    // Use ignore on stdout/stderr because xclip forks a selection-owner daemon
    // that inherits open pipes if piped.
    const child = spawn('xclip', ['-selection', 'clipboard'], {
      env: { ...process.env, DISPLAY: `:${disp}` },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.once('error', finish);
    child.once('exit', finish);
    setTimeout(finish, 1500);
    try {
      child.stdin.write(text);
      child.stdin.end();
    } catch {
      finish();
    }
  });
}

async function ensureLinuxFreeRdpTools(session) {
  const probeCmd = 'rdp=$(command -v xfreerdp3 || command -v xfreerdp || true); echo "RDP=$rdp"; command -v Xvfb || true; command -v xdotool || true; command -v xclip || true; command -v openbox || true';
  let check = await execLocal('bash', ['-c', probeCmd]);
  const parseState = () => {
    const out = check.stdout;
    const rdpMatch = out.match(/^RDP=(.+)$/m);
    const rdpBin = rdpMatch ? rdpMatch[1].trim() : '';
    const hasXvfb = /\/Xvfb\b/.test(out);
    const hasXdo = /\/xdotool\b/.test(out);
    const hasXclip = /\/xclip\b/.test(out);
    const hasOpenbox = /\/openbox\b/.test(out);
    return {
      ok: !!(rdpBin && hasXvfb && hasXdo && hasXclip && hasOpenbox),
      onlyOpenboxMissing: !!(rdpBin && hasXvfb && hasXdo && hasXclip && !hasOpenbox),
      rdpBin,
    };
  };

  let state = parseState();
  if (!state.ok) {
    if (state.onlyOpenboxMissing) {
      sessionEmit(session, { type: 'log', message: '-> Installing openbox X11 window manager on VPS for RDP focus control…', level: 'cmd' });
      await runBashStream(
        'export DEBIAN_FRONTEND=noninteractive; apt-get install -y --no-install-recommends openbox || (apt-get update -y && apt-get install -y --no-install-recommends openbox)',
        session
      );
    } else {
      sessionEmit(session, { type: 'log', message: '-> Installing FreeRDP, Openbox & Xvfb tools on VPS for zero-touch Port 3389 bootstrap…', level: 'cmd' });
      await runBashStream(
        'export DEBIAN_FRONTEND=noninteractive; apt-get update -y && (apt-get install -y freerdp3-x11 xvfb xdotool xclip x11-utils openbox || apt-get install -y freerdp2-x11 xvfb xdotool xclip x11-utils openbox)',
        session
      );
    }
    check = await execLocal('bash', ['-c', probeCmd]);
    state = parseState();
  }

  if (!state.ok) {
    throw new Error('Could not locate xfreerdp/xfreerdp3, Xvfb, openbox, xdotool, or xclip on the Linux VPS.');
  }
  return state.rdpBin;
}

/**
 * Automatically log into a stock Windows RDP via TCP Port 3389 (headless Xvfb + Openbox + FreeRDP),
 * run the official OpenSSH setup script via shared /drive:alp + short HTTPS URL + Start-Menu fallback,
 * and poll until SSH Port `cfg.port` opens.
 */
async function bootstrapOpenSshViaRdp3389({ cfg, panelOrigin, session }) {
  if (process.platform !== 'linux') {
    throw new Error('Automated Port 3389 RDP bootstrap requires running ALP on a Linux VPS.');
  }

  const rdpBin = await ensureLinuxFreeRdpTools(session);
  const sshPort = parseInt(cfg.port, 10) || 22;
  const token = scraperManager.issueSshBootstrapToken(sshPort, session?.id);
  const tokenMeta = scraperManager.getSshBootstrapMeta(token);
  const cleanOrigin = String(panelOrigin || '').replace(/\/+$/, '');
  const bootstrapUrl = `${cleanOrigin}/api/scrapers/rdp-ssh-init/${token}`;
  const pingUrl = `${bootstrapUrl}/ping`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alp_rdp_init_'));
  const psScript = buildOpenSshInitScript({ sshPort, panelOrigin: cleanOrigin, pingUrl });
  fs.writeFileSync(path.join(tmpDir, 'i.ps1'), psScript, 'utf8');
  fs.writeFileSync(
    path.join(tmpDir, 'i.cmd'),
    '@echo off\r\ncopy /Y "%~dp0i.ps1" "%TEMP%\\alp_sshd_init.ps1" >nul 2>&1\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%TEMP%\\alp_sshd_init.ps1"\r\n',
    'utf8'
  );

  const disp = findFreeXDisplay();
  const xEnv = { ...process.env, DISPLAY: `:${disp}` };
  // Short commands (< 170 chars) so Windows Win+R 259-char limit never truncates
  const driveCmd = '\\\\tsclient\\alp\\i.cmd';
  const httpsCmd = `powershell -NoP -Ep Bypass -W Hidden -C "[Net.ServicePointManager]::SecurityProtocol=3072;irm '${bootstrapUrl}'|iex"`;

  let xvfbProc = null;
  let openboxProc = null;
  let rdpProc = null;
  let authError = null;
  let rdpExited = false;

  try {
    sessionEmit(session, { type: 'log', message: `-> Starting virtual display :${disp} (Xvfb + Openbox) & connecting to ${cfg.host}:3389…`, level: 'cmd' });
    xvfbProc = spawn('Xvfb', [`:${disp}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], {
      stdio: 'ignore',
    });
    await sleep(1000);

    openboxProc = spawn('openbox', [], { env: xEnv, stdio: 'ignore' });
    await sleep(700);

    await setXClipboard(disp, driveCmd);

    const rdpArgs = [
      `/v:${cfg.host}:3389`,
      `/u:${cfg.username}`,
      `/p:${cfg.password}`,
      '/cert:ignore',
      '/size:1280x800',
      '-decorations',
      '+grab-keyboard',
      '/bpp:16',
      '+clipboard',
      `/drive:alp,${tmpDir}`,
      '/audio-mode:2',
    ];

    rdpProc = spawn(rdpBin, rdpArgs, { env: xEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    const watchOutput = (chunk) => {
      const txt = String(chunk || '');
      if (/ERRCONNECT_LOGON_FAILURE|ERRCONNECT_AUTHENTICATION_FAILED|ERRCONNECT_PASSWORD|STATUS_LOGON_FAILURE/i.test(txt)) {
        authError = 'Windows RDP rejected Administrator credentials on port 3389 — double-check username and password.';
      } else if (/ERRCONNECT_CONNECT_FAILED|unable to connect/i.test(txt)) {
        authError = authError || `Could not complete RDP connection to ${cfg.host}:3389.`;
      }
    };
    rdpProc.stdout.on('data', watchOutput);
    rdpProc.stderr.on('data', watchOutput);
    rdpProc.on('exit', () => { rdpExited = true; });

    // Locate the X11 FreeRDP window
    let wid = '';
    for (let i = 0; i < 25; i++) {
      if (authError) throw new Error(authError);
      if (rdpExited) break;
      const res = await execLocal('xdotool', ['search', '--onlyvisible', '--name', '.'], { env: xEnv, timeout: 4000 });
      const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
      if (lines.length > 0) {
        wid = lines[lines.length - 1];
        break;
      }
      await sleep(1000);
    }

    if (authError) throw new Error(authError);
    if (!wid) {
      throw new Error('Timed out waiting for Windows RDP desktop session on port 3389.');
    }

    sessionEmit(session, { type: 'log', message: '✓ Logged into Windows RDP desktop session — waiting 10s for shell initialization…', level: 'ok' });
    await sleep(4000);
    // Clear any Windows Legal Notice dialog if present, then let desktop finish loading
    await execLocal('xdotool', ['mousemove', '640', '400', 'click', '1'], { env: xEnv, timeout: 4000 });
    await execLocal('xdotool', ['key', '--clearmodifiers', 'Return'], { env: xEnv, timeout: 4000 });
    await sleep(6000);
    if (authError) throw new Error(authError);

    const runStrategy = async (attempt) => {
      // Real XTEST pointer move & click activates xfreerdp keyboard grab under Openbox
      await execLocal('xdotool', ['mousemove', '640', '400', 'click', '1'], { env: xEnv, timeout: 4000 });
      await sleep(300);

      if (attempt === 1) {
        sessionEmit(session, { type: 'log', message: '-> Dispatching OpenSSH installer (Attempt 1: Win+R via RDP drive share)…', level: 'info' });
        await setXClipboard(disp, driveCmd);
        await sleep(300);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Super_L+r'], { env: xEnv, timeout: 4000 });
        await sleep(1400);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'BackSpace'], { env: xEnv, timeout: 4000 });
        await execLocal('xdotool', ['key', '--clearmodifiers', 'ctrl+v'], { env: xEnv, timeout: 4000 });
        await sleep(400);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Return'], { env: xEnv, timeout: 4000 });
        await sleep(2200);
        if (!tokenMeta?.started) {
          await execLocal('xdotool', ['key', '--clearmodifiers', 'alt+y'], { env: xEnv, timeout: 4000 });
        }
      } else if (attempt === 2) {
        sessionEmit(session, { type: 'log', message: '-> Dispatching OpenSSH installer (Attempt 2: Win+R via short HTTPS command)…', level: 'info' });
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Escape'], { env: xEnv, timeout: 4000 });
        await sleep(400);
        await setXClipboard(disp, httpsCmd);
        await sleep(300);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Super_L+r'], { env: xEnv, timeout: 4000 });
        await sleep(1400);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'BackSpace'], { env: xEnv, timeout: 4000 });
        await execLocal('xdotool', ['key', '--clearmodifiers', 'ctrl+v'], { env: xEnv, timeout: 4000 });
        await sleep(400);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Return'], { env: xEnv, timeout: 4000 });
        await sleep(2200);
        if (!tokenMeta?.started) {
          await execLocal('xdotool', ['key', '--clearmodifiers', 'alt+y'], { env: xEnv, timeout: 4000 });
        }
      } else {
        sessionEmit(session, { type: 'log', message: '-> Dispatching OpenSSH installer (Attempt 3: Start Menu → PowerShell)…', level: 'info' });
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Escape'], { env: xEnv, timeout: 4000 });
        await sleep(500);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'ctrl+Escape'], { env: xEnv, timeout: 4000 });
        await sleep(1600);
        await execLocal('xdotool', ['type', '--clearmodifiers', '--delay', '55', 'powershell'], { env: xEnv, timeout: 6000 });
        await sleep(1500);
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Return'], { env: xEnv, timeout: 4000 });
        await sleep(3500);
        const psLine = 'copy \\\\tsclient\\alp\\i.ps1 $env:TEMP\\i.ps1; powershell -ep bypass $env:TEMP\\i.ps1';
        await execLocal('xdotool', ['type', '--clearmodifiers', '--delay', '40', psLine], { env: xEnv, timeout: 10000 });
        await execLocal('xdotool', ['key', '--clearmodifiers', 'Return'], { env: xEnv, timeout: 4000 });
      }
    };

    const startedAt = Date.now();
    let triggerCount = 0;
    const maxWaitMs = 110000;

    while ((Date.now() - startedAt) < maxWaitMs) {
      if (authError) throw new Error(authError);
      const elapsed = Date.now() - startedAt;

      if (triggerCount === 0) {
        triggerCount = 1;
        await runStrategy(1);
      } else if (triggerCount === 1 && elapsed >= 20000 && !tokenMeta?.started) {
        triggerCount = 2;
        await runStrategy(2);
      } else if (triggerCount === 2 && elapsed >= 40000 && !tokenMeta?.started) {
        triggerCount = 3;
        await runStrategy(3);
      }

      const probe = await probeTcpPort(cfg.host, sshPort, 2000);
      if (probe.reachable) {
        sessionEmit(session, { type: 'log', message: `✓ OpenSSH Server is now LIVE on ${cfg.host}:${sshPort}!`, level: 'ok' });
        return true;
      }
      await sleep(2500);
    }

    throw new Error(`OpenSSH port ${sshPort} did not open within 110s after Port 3389 bootstrap. Check RDP desktop or firewall settings and try again.`);
  } finally {
    if (rdpProc && !rdpExited) {
      try { rdpProc.kill('SIGTERM'); } catch {}
    }
    if (openboxProc) {
      try { openboxProc.kill('SIGTERM'); } catch {}
    }
    if (xvfbProc) {
      try { xvfbProc.kill('SIGTERM'); } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Run a remote provisioning session against the configured Windows RDP.
 *
 * Modes:
 *  - 'test-ssh'       : Verify SSH login + inspect OS, Python, Git, Scraper folder, active desktop session
 *  - 'full'           : Install Git/Python if missing + clone/verify scraper + .venv/Playwright + upload & start Worker
 *  - 'requirements'   : Re-verify Git/Python + .venv/Playwright + upload & start Worker
 *  - 'update-scraper' : Run `git pull` on rocketreach.co (keeping browser_profile & output) + update deps + restart Worker
 *  - 'restart-worker' : Upload latest worker scripts/config & restart interactive desktop task
 */
async function runProvisioningSession({ mode = 'full', session, panelOrigin = '', needsRdp3389Bootstrap = false }) {
  const cfg = await scraperManager.loadRdpSettings();
  const targetPanelUrl = (cfg.panelUrl || panelOrigin || '').replace(/\/+$/, '');
  const scraperDir = `${cfg.baseDir.replace(/[\\/]+$/, '')}\\rocketreach.co`;

  const step = (id, label, state) => sessionEmit(session, { type: 'step', id, label, state });
  const log = (message, level) => sessionEmit(session, { type: 'log', message, level });

  let client = null;
  try {
    let shouldBootstrap = Boolean(needsRdp3389Bootstrap);
    if (!shouldBootstrap) {
      const sshCheck = await probeTcpPort(cfg.host, cfg.port, 3000);
      if (!sshCheck.reachable) shouldBootstrap = true;
    }

    if (shouldBootstrap) {
      step('rdp3389', 'Auto-enable OpenSSH via Port 3389 (Zero-Touch)', 'running');
      await bootstrapOpenSshViaRdp3389({ cfg, panelOrigin: targetPanelUrl, session });
      step('rdp3389', 'OpenSSH enabled automatically', 'done');
      await sleep(1500);
    }

    step('ssh', `Connect to ${cfg.host}:${cfg.port}`, 'running');
    log(`$ ssh ${cfg.username}@${cfg.host} -p ${cfg.port}`, 'cmd');

    client = await sshConnect({
      host: cfg.host,
      port: cfg.port,
      username: cfg.username,
      password: cfg.password || undefined,
      privateKey: cfg.sshKey || undefined,
    });

    const probeRes = await runPs(client, `
      $os = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue)
      $osName = if ($os) { $os.Caption } else { [Environment]::OSVersion.VersionString }
      $ramGb = if ($os) { [math]::Round($os.TotalVisibleMemorySize / 1MB, 1) } else { 0 }
      $hostName = $env:COMPUTERNAME
      Write-Output "HOST=$hostName | OS=$osName | RAM=\${ramGb}GB"
      $q = (quser 2>$null)
      if ($q) { Write-Output "SESSIONS:"; $q | ForEach-Object { Write-Output "  $_" } }
      else { Write-Output "SESSIONS: (No active interactive RDP login detected right now)" }
    `);
    log(`✓ SSH authenticated! ${probeRes.stdout.trim()}`, 'ok');
    step('ssh', `Connected (${cfg.host})`, 'done');

    if (mode === 'test-ssh') {
      step('inspect', 'Inspect Python, Git & Scraper directory', 'running');
      await runPsStream(client, `
        $env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        $pyCmd  = Get-Command python -ErrorAction SilentlyContinue
        Write-Output ("Git:    " + $(if ($gitCmd) { (& git --version) } else { "NOT INSTALLED" }))
        Write-Output ("Python: " + $(if ($pyCmd)  { (& python --version) } else { "NOT INSTALLED" }))
        Write-Output ("Scraper folder (${scraperDir}): " + $(if (Test-Path "${scraperDir}\\rocketreach_scraper.py") { "READY" } else { "MISSING (run Full Setup to install)" }))
        Write-Output ("Worker folder  (${WORKER_REMOTE_DIR}): " + $(if (Test-Path "${WORKER_REMOTE_DIR}\\worker.py") { "DEPLOYED" } else { "NOT DEPLOYED" }))
      `, session);
      step('inspect', 'Environment inspected', 'done');
      sessionEmit(session, { type: 'done', ok: true, summary: 'SSH connection & RDP check passed' });
      return;
    }

    // ── Step 2: Ensure Git & Python 3.12 (for 'full' and 'requirements') ────
    if (mode === 'full' || mode === 'requirements') {
      step('prereqs', 'Ensure Git & Python 3.11+', 'running');
      const rc = await runPsStream(client, `
        $env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')

        # Check / Install Git
        if (-not (Get-Command git -ErrorAction SilentlyContinue) -and -not (Test-Path "C:\\Program Files\\Git\\cmd\\git.exe")) {
          Write-Output "-> Git not found. Downloading official Git for Windows 64-bit..."
          $gitExe = "$env:TEMP\\git-installer.exe"
          Invoke-WebRequest -Uri "https://github.com/git-for-windows/git/releases/download/v2.47.1.windows.1/Git-2.47.1-64-bit.exe" -OutFile $gitExe -UseBasicParsing
          Write-Output "-> Installing Git silently..."
          Start-Process -FilePath $gitExe -ArgumentList "/VERYSILENT /NORESTART /NOCANCEL /SP- /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS" -Wait
          Remove-Item $gitExe -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path "C:\\Program Files\\Git\\cmd") { $env:Path = "C:\\Program Files\\Git\\cmd;" + $env:Path }
        Write-Output ("✓ " + (& git --version))

        # Check / Install Python >= 3.9
        $needPy = $true
        foreach ($candidate in @("python", "C:\\Program Files\\Python312\\python.exe", "C:\\Program Files\\Python311\\python.exe", "$env:LOCALAPPDATA\\Programs\\Python\\Python312\\python.exe")) {
          try {
            $ver = & $candidate -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
            if ($ver -and ([version]$ver -ge [version]"3.9")) {
              Write-Output "✓ Python $ver available ($candidate)"
              $needPy = $false
              break
            }
          } catch {}
        }

        if ($needPy) {
          Write-Output "-> Python 3.9+ not found. Downloading official Python 3.12.8 (64-bit)..."
          $pyExe = "$env:TEMP\\python-3.12.8-amd64.exe"
          Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe" -OutFile $pyExe -UseBasicParsing
          Write-Output "-> Installing Python 3.12 silently (PrependPath=1)..."
          Start-Process -FilePath $pyExe -ArgumentList "/quiet InstallAllUsers=1 PrependPath=1 Include_test=0 Include_pip=1" -Wait
          Remove-Item $pyExe -Force -ErrorAction SilentlyContinue
          Write-Output "✓ Python 3.12 installed"
        }
      `, session);
      if (rc !== 0) throw new Error(`Git/Python prerequisite installation exited with code ${rc}`);
      step('prereqs', 'Git & Python ready', 'done');
    }

    // ── Step 3: Clone or Update RocketReach Scraper Repo ────────────────────
    if (mode === 'full' || mode === 'update-scraper') {
      const label = mode === 'update-scraper' ? 'Update RocketReach repo (git pull)' : 'Prepare RocketReach scraper repo';
      step('repo', label, 'running');
      const safeBase = cfg.baseDir.replace(/"/g, '');
      const safeScraper = scraperDir.replace(/"/g, '');
      const safeRepoUrl = cfg.repoUrl.replace(/"/g, '');

      const rc = await runPsStream(client, `
        $env:Path = "C:\\Program Files\\Git\\cmd;" + [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
        New-Item -ItemType Directory -Force -Path "${safeBase}" | Out-Null

        if (-not (Test-Path "${safeScraper}\\rocketreach_scraper.py")) {
          Write-Output "-> Cloning ${safeRepoUrl} into ${safeScraper}..."
          if (Test-Path "${safeScraper}") {
            # Folder exists without script; clone into temp and move files in cleanly
            $tmpClone = "$env:TEMP\\rr_clone_$([guid]::NewGuid().ToString('N').Substring(0,6))"
            & git clone "${safeRepoUrl}" "$tmpClone"
            Copy-Item -Path "$tmpClone\\*" -Destination "${safeScraper}" -Recurse -Force
            Remove-Item "$tmpClone" -Recurse -Force -ErrorAction SilentlyContinue
          } else {
            & git clone "${safeRepoUrl}" "${safeScraper}"
          }
          Write-Output "✓ RocketReach scraper cloned to ${safeScraper}"
        } else {
          Write-Output "✓ Existing RocketReach scraper found at ${safeScraper} (browser_profile & output preserved)"
          ${mode === 'update-scraper' ? `
          if (Test-Path "${safeScraper}\\.git") {
            Push-Location "${safeScraper}"
            Write-Output "-> Pulling latest updates from GitHub..."
            & git pull --ff-only
            Pop-Location
          }
          ` : ''}
        }
      `, session);
      if (rc !== 0) throw new Error(`Scraper repository step exited with code ${rc}`);
      step('repo', 'RocketReach repo ready', 'done');
    }

    // ── Step 4: Virtualenv, Pip Dependencies & Playwright Chromium ──────────
    if (mode === 'full' || mode === 'requirements' || mode === 'update-scraper') {
      step('venv', 'Install .venv, Playwright Chromium & Worker deps', 'running');
      const safeScraper = scraperDir.replace(/"/g, '');
      const rc = await runPsStream(client, `
        $env:Path = "C:\\Program Files\\Python312;C:\\Program Files\\Python312\\Scripts;C:\\Program Files\\Git\\cmd;" + [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')

        $pyBin = $null
        foreach ($c in @("C:\\Program Files\\Python312\\python.exe", "C:\\Program Files\\Python311\\python.exe", "$env:LOCALAPPDATA\\Programs\\Python\\Python312\\python.exe", "python")) {
          try {
            $v = & $c -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
            if ($v -and ([version]$v -ge [version]"3.9")) { $pyBin = $c; break }
          } catch {}
        }
        if (-not $pyBin) { throw "Python 3.9+ executable could not be located on PATH." }

        $venvPy = "${safeScraper}\\.venv\\Scripts\\python.exe"
        if (-not (Test-Path $venvPy)) {
          Write-Output "-> Creating virtual environment at ${safeScraper}\\.venv ..."
          & $pyBin -m venv "${safeScraper}\\.venv"
        }

        Write-Output "-> Installing scraper & ALP worker Python packages..."
        & $venvPy -m pip install --upgrade pip --quiet
        if (Test-Path "${safeScraper}\\requirements.txt") {
          & $venvPy -m pip install -r "${safeScraper}\\requirements.txt" --quiet
        } else {
          & $venvPy -m pip install "playwright>=1.49" --quiet
        }
        & $venvPy -m pip install "python-socketio[client]>=5.11" "websocket-client>=1.7" "requests>=2.31" --quiet
        Write-Output "✓ Python packages installed"

        Write-Output "-> Ensuring Playwright Chromium browser binaries..."
        & $venvPy -m playwright install chromium
        Write-Output "✓ Playwright Chromium ready"
      `, session);
      if (rc !== 0) throw new Error(`Python venv / Playwright install exited with code ${rc}`);
      step('venv', 'Playwright & Python venv ready', 'done');
    }

    // ── Step 5: Upload ALP RDP Worker Files & Pre-baked Config via SFTP ─────
    step('upload', 'Deploy ALP RDP Worker & Bridge files', 'running');
    if (!targetPanelUrl) {
      throw new Error('Panel URL could not be determined. Set Panel URL in RDP Settings (e.g. https://your-panel-domain.com).');
    }

    await runPs(client, `New-Item -ItemType Directory -Force -Path "${WORKER_REMOTE_DIR}" | Out-Null`);

    const workerPy = fs.readFileSync(path.join(WORKER_LOCAL_DIR, 'worker.py'));
    const bridgePy = fs.readFileSync(path.join(WORKER_LOCAL_DIR, 'rocketreach_bridge.py'));
    const startBat = fs.readFileSync(path.join(WORKER_LOCAL_DIR, 'start-worker.bat'));
    const keepGuiBat = fs.readFileSync(path.join(WORKER_LOCAL_DIR, 'Disconnect-Keep-GUI.bat'));

    const workerConfig = JSON.stringify({
      panel_url: targetPanelUrl,
      worker_token: cfg.workerToken,
      scraper_dir: scraperDir,
      worker_dir: WORKER_REMOTE_DIR,
    }, null, 2);

    await sftpWriteFiles(client, {
      [`${WORKER_REMOTE_DIR}\\worker.py`]: workerPy,
      [`${WORKER_REMOTE_DIR}\\rocketreach_bridge.py`]: bridgePy,
      [`${WORKER_REMOTE_DIR}\\start-worker.bat`]: startBat,
      [`${WORKER_REMOTE_DIR}\\Disconnect-Keep-GUI.bat`]: keepGuiBat,
      [`${WORKER_REMOTE_DIR}\\config.json`]: Buffer.from(workerConfig, 'utf8'),
    });
    log(`✓ Uploaded worker.py, rocketreach_bridge.py & config.json → ${WORKER_REMOTE_DIR}`, 'ok');
    step('upload', 'Worker files deployed', 'done');

    // ── Step 6: Register Interactive Scheduled Task (/IT) & Start Worker ────
    step('launch', 'Launch Worker in RDP Desktop Session', 'running');
    const safeUser = cfg.username.replace(/"/g, '');
    const launchRc = await runPsStream(client, `
      # Terminate any running old ALP worker.py instances cleanly
      Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*ALP-Worker*worker.py*" } |
        ForEach-Object {
          Write-Output "-> Stopping previous worker PID $($_.ProcessId)..."
          Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }

      # Place quick shortcuts on Public/User Desktop so operator can see them in RDP
      $desk = [Environment]::GetFolderPath('Desktop')
      if ($desk -and (Test-Path $desk)) {
        Copy-Item "${WORKER_REMOTE_DIR}\\Disconnect-Keep-GUI.bat" "$desk\\Disconnect-Keep-GUI.bat" -Force -ErrorAction SilentlyContinue
        Copy-Item "${WORKER_REMOTE_DIR}\\start-worker.bat" "$desk\\ALP-Scraper-Worker.bat" -Force -ErrorAction SilentlyContinue
      }

      $taskName = "ALPScraperWorker"
      $batPath  = "${WORKER_REMOTE_DIR}\\start-worker.bat"

      # Register logon task in interactive user context so headed Playwright opens visibly on RDP desktop
      & schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null
      $createOut = & schtasks.exe /Create /TN $taskName /TR "\`"$batPath\`"" /SC ONLOGON /RU "${safeUser}" /IT /RL HIGHEST /F 2>&1
      if ($LASTEXITCODE -eq 0) {
        Write-Output "✓ Registered interactive desktop task '$taskName' for user ${safeUser}"
        & schtasks.exe /Run /TN $taskName | Out-Null
        Start-Sleep -Seconds 2
      }

      # Verify process started; if no interactive RDP desktop session is logged in yet, start background fallback so worker still connects immediately
      $running = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*ALP-Worker*worker.py*" }
      if ($running) {
        Write-Output "✓ Worker launched inside active RDP Desktop Session (PID $($running[0].ProcessId)) — Chromium windows will be visible on your RDP desktop!"
      } else {
        Write-Output "⚠ No active logged-in RDP desktop window detected right now — starting worker process directly (log into RDP desktop before clicking 'Sign In Browser')."
        Start-Process -FilePath "cmd.exe" -ArgumentList "/c \`"$batPath\`"" -WorkingDirectory "${WORKER_REMOTE_DIR}" -WindowStyle Minimized
      }
    `, session);

    if (launchRc !== 0) {
      log(`⚠ Launcher exited with code ${launchRc}, waiting for worker callback…`, 'warn');
    }

    log(`↻ Waiting for RDP Worker to connect back to ${targetPanelUrl}…`, 'cmd');
    const liveState = await scraperManager.waitForWorkerOnline(14000);
    if (liveState && liveState.online) {
      log(`✓ RDP Worker "${liveState.hostname || cfg.host}" is ONLINE and connected to ALP!`, 'ok');
      step('launch', 'Worker online & connected', 'done');
      sessionEmit(session, {
        type: 'done',
        ok: true,
        summary: `RDP Worker connected (${liveState.hostname || cfg.host})`,
      });
    } else {
      log(`⚠ Setup completed on RDP, but worker hasn't connected back to ${targetPanelUrl} yet. Check that ${targetPanelUrl} is reachable from the RDP.`, 'warn');
      step('launch', 'Started (awaiting callback)', 'warn');
      sessionEmit(session, {
        type: 'done',
        ok: true,
        warning: 'Worker started on RDP; awaiting outbound connection',
        summary: 'Setup finished — waiting for worker socket',
      });
    }
  } catch (err) {
    sessionEmit(session, {
      type: 'error',
      message: `RDP Provisioning failed: ${err.message}`,
    });
  } finally {
    if (client) {
      try { client.end(); } catch {}
    }
  }
}

module.exports = {
  WORKER_LOCAL_DIR,
  WORKER_REMOTE_DIR,
  probeTcpPort,
  buildOpenSshInitScript,
  bootstrapOpenSshViaRdp3389,
  runProvisioningSession,
};
