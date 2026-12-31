import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The mode given to writeFile and mkdir applies only to new files, so existing ones are changed here.
// Windows has no such modes; its files keep the access list of the folder.
const ownerOnly = (file, mode) => chmod(file, mode).catch(error => { if (error.code !== 'ENOENT') throw error; });

export async function writePrivate(file, data) {
  // Some file systems have no modes. The data must still be written; protectInstallation reports it.
  await ownerOnly(file, 0o600).catch(() => {});
  await writeFile(file, data, { mode: 0o600 });
}

// Every place that holds the pairing key or chat history of this installation. Returns what could
// not be protected, so that one failure neither hides the others nor stops the caller.
export async function protectInstallation(root, stateDir) {
  const results = await Promise.allSettled([
    ownerOnly(stateDir, 0o700),
    ...[path.join(stateDir, 'config.json'), path.join(root, 'extension/local-config.js'), path.join(root, '.agents/mcp_config.json')].map(file => ownerOnly(file, 0o600)),
  ]);
  return results.filter(result => result.status === 'rejected').map(result => result.reason);
}
