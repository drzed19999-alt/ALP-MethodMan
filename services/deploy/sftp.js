/**
 * SFTP helpers — walk a local directory and upload it via an ssh2 client's
 * sftp channel. Extracted so both the full Host wizard (routes/website-deploy.js)
 * and the on-demand domain attach (services/vpsDomain.js) can use them.
 */

const fs   = require('fs');
const path = require('path');
const { sshExec } = require('./ssh');
const crypto = require('crypto');

function walkDir(rootDir) {
  const results = [];
  function walk(dir, base) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.posix.join(base, entry.name);
      if (entry.isDirectory()) { results.push({ abs, rel, isDir: true }); walk(abs, rel); }
      else if (entry.isFile()) { results.push({ abs, rel, isDir: false, size: fs.statSync(abs).size }); }
    }
  }
  walk(rootDir, '');
  return results;
}

async function sftpUploadDir(client, localDir, remoteDir, onProgress, opts = {}) {
  const entries = walkDir(localDir);
  const dirs  = entries.filter(e => e.isDir);
  let   files = entries.filter(e => !e.isDir);
  const totalFiles = files.length;

  // Create remote root + all subdirectories via SSH mkdir -p (reliable & recursive)
  const allDirs = [remoteDir, ...dirs.map(d => path.posix.join(remoteDir, d.rel))];
  const quotedDirs = allDirs.map(d => '"' + String(d).replace(/(["\\$`])/g, '\\$1') + '"');
  await sshExec(client, 'mkdir -p ' + quotedDirs.join(' '));

  // ── Delta sync: skip files whose remote md5 already matches (one round-trip).
  //    Safe fallback — any hashing hiccup just uploads everything.
  let skipped = 0;
  if (opts.delta && files.length) {
    try {
      const out = (await sshExec(client, `find "${remoteDir}" -type f -exec md5sum {} + 2>/dev/null`)).stdout || '';
      const remoteHash = {};
      for (const line of out.split('\n')) {
        const m = line.match(/^([0-9a-f]{32})\s+(.*)$/);
        if (!m) continue;
        let rel = m[2];
        if (rel.startsWith(remoteDir + '/')) rel = rel.slice(remoteDir.length + 1);
        remoteHash[rel] = m[1];
      }
      const before = files.length;
      files = files.filter(f => {
        try {
          const h = crypto.createHash('md5').update(fs.readFileSync(f.abs)).digest('hex');
          return remoteHash[f.rel] !== h;
        } catch { return true; }
      });
      skipped = before - files.length;
    } catch { /* hashing unavailable — fall back to full upload */ }
  }

  if (!files.length) return { files: 0, skipped, total: totalFiles };

  // With atomic mode each file lands on a ".part" sidecar, then all are renamed
  // into place in one command — so visitors never see a half-written file.
  const jobs = files.map(f => {
    const final = path.posix.join(remoteDir, f.rel);
    return { abs: f.abs, rel: f.rel, final, remote: opts.atomic ? final + '.part' : final };
  });

  await new Promise((resolve, reject) => {
    let settled = false;
    let sftpStream = null;

    const cleanup = () => {
      client.off('error', onClientError);
      client.off('close', onClientClose);
      if (sftpStream) {
        sftpStream.off('error', onSftpError);
        sftpStream.off('close', onSftpClose);
        try { sftpStream.end(); } catch (_) {}
      }
    };
    const fail = (err) => { if (settled) return; settled = true; cleanup(); reject(err); };
    const onClientError = (err) => fail(err);
    const onClientClose = () => fail(client._lastError || new Error('SSH connection closed during SFTP upload'));
    const onSftpError   = (err) => fail(err);
    const onSftpClose   = () => fail(client._lastError || new Error('SFTP channel closed unexpectedly'));

    client.on('error', onClientError);
    client.on('close', onClientClose);

    client.sftp((err, sftp) => {
      if (err) return fail(err);
      if (settled) { try { sftp.end(); } catch (_) {} return; }
      sftpStream = sftp;
      sftp.on('error', onSftpError);
      sftp.on('close', onSftpClose);

      let uploaded = 0;
      function upload(i) {
        if (settled) return;
        if (i >= jobs.length) { settled = true; cleanup(); return resolve(); }
        sftp.fastPut(jobs[i].abs, jobs[i].remote, { concurrency: 4, chunkSize: 16384 }, (e) => {
          if (settled) return;
          if (e) return fail(new Error(`Upload ${jobs[i].rel} failed: ${e.message}`));
          uploaded++;
          if (onProgress) onProgress(uploaded, jobs.length, jobs[i].rel);
          upload(i + 1);
        });
      }
      upload(0);
    });
  });

  // Atomic swap: move every ".part" onto its final name.
  if (opts.atomic) {
    const mvs = jobs.map(j => `mv -f "${j.remote}" "${j.final}"`).join(' ; ');
    if (mvs) await sshExec(client, mvs);
  }

  return { files: jobs.length, skipped, total: totalFiles };
}

module.exports = { walkDir, sftpUploadDir };
