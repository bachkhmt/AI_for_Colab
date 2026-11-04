import { randomUUID } from 'node:crypto';
import { open, readFile, unlink, stat } from 'node:fs/promises';

const alive = pid => {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};

// Exclusive local file, shared by CLI and native launches. A dead owner may be
// recovered; a live or freshly-created incomplete lock must never be stolen.
export async function acquireProcessLock(file) {
  const record = { pid: process.pid, nonce: randomUUID() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(record)); } finally { await handle.close(); }
      return { async release() {
        try {
          const current = JSON.parse(await readFile(file, 'utf8'));
          if (current.nonce === record.nonce) await unlink(file);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      } };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Serialize dead-owner recovery. Two launchers observing the same stale
      // file must not unlink a fresh lock created by the other launcher.
      let recovery;
      try { recovery = await open(file + '.recovery', 'wx', 0o600); }
      catch (recoveryError) { if (recoveryError.code === 'EEXIST') return null; throw recoveryError; }
      let original;
      try {
        original = await readFile(file, 'utf8');
        let owner;
        try { owner = JSON.parse(original); }
        catch {
          if (Date.now() - (await stat(file)).mtimeMs < 30_000) return null;
        }
        if (alive(owner?.pid)) return null;
        if (await readFile(file, 'utf8') === original) await unlink(file);
      } catch (readError) { if (readError.code !== 'ENOENT') throw readError; }
      finally { await recovery.close(); await unlink(file + '.recovery').catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    }
  }
  return null;
}
