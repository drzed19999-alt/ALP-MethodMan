/**
 * SFTP helpers — walk a local directory and upload it via an ssh2 client's
 * sftp channel. Extracted so both the full Host wizard (routes/website-deploy.js)
 * and the on-demand domain attach (services/vpsDomain.js) can use them.
 */

const fs   = require('fs');
const path = require('path');
const { sshExec } = require('./ssh');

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

async function sftpUploadDir(client, localDir, remoteDir, onProgress) {
  const entries = walkDir(localDir);
  const dirs  = entries.filter(e => e.isDir);
  const files = entries.filter(e => !e.isDir);

  // Create remote root + all subdirectories via SSH mkdir -p (reliable & recursive)
  const allDirs = [remoteDir, ...dirs.map(d => path.posix.join(remoteDir, d.rel))];
  const quotedDirs = allDirs.map(d => '"' + String(d).replace(/(["\\$`])/g, '\\$1') + '"');
  await sshExec(client, 'mkdir -p ' + quotedDirs.join(' '));

  if (!files.length) return { files: 0 };

  // Upload files via SFTP channel with bounded fastPut concurrency and close/error guards
  return new Promise((resolve, reject) => {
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

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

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
        if (i >= files.length) {
          settled = true;
          cleanup();
          return resolve({ files: files.length });
        }
        const rp = path.posix.join(remoteDir, files[i].rel);
        sftp.fastPut(files[i].abs, rp, { concurrency: 4, chunkSize: 16384 }, (e) => {
          if (settled) return;
          if (e) return fail(new Error(`Upload ${files[i].rel} failed: ${e.message}`));
          uploaded++;
          if (onProgress) onProgress(uploaded, files.length, files[i].rel);
          upload(i + 1);
        });
      }
      upload(0);
    });
  });
}

module.exports = { walkDir, sftpUploadDir };
