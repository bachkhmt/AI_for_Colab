import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { NATIVE_HOST } from '../bridge/bridge-control.mjs';

const exec = promisify(execFile);
const validId = value => /^[a-p]{32}$/.test(value);
const canonical = value => path.resolve(value).toLowerCase();
const registryKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST}`;

export async function installedExtensionIds(extension, { localAppData = process.env.LOCALAPPDATA } = {}) {
  if (!localAppData) return [];
  const found = new Set();
  for (const browser of ['Google/Chrome/User Data', 'Chromium/User Data']) {
    const base = path.join(localAppData, browser);
    const profiles = await readdir(base, { withFileTypes: true }).catch(() => []);
    for (const profile of profiles.filter(item => item.isDirectory() && /^(Default|Profile \d+)$/.test(item.name))) {
      for (const filename of ['Preferences', 'Secure Preferences']) {
        let settings;
        try { settings = JSON.parse(await readFile(path.join(base, profile.name, filename), 'utf8')).extensions?.settings; }
        catch { continue; }
        for (const [id, item] of Object.entries(settings || {})) {
          if (validId(id) && typeof item.path === 'string' && canonical(item.path) === canonical(extension)) found.add(id);
        }
      }
    }
  }
  return [...found];
}

export async function writeNativeInstallation(root, ids, { nodePath = process.execPath } = {}) {
  if (!ids.length || ids.some(id => !validId(id))) throw new Error('Extension ID phải gồm 32 ký tự a–p.');
  const directory = path.join(root, '.state'); await mkdir(directory, { recursive: true });
  const wrapper = path.join(directory, 'native-host.cmd');
  const escape = value => value.replaceAll('%', '%%');
  await writeFile(wrapper, `@echo off\r\n"${escape(nodePath)}" "${escape(path.join(root, 'bridge/native-host.mjs'))}" %*\r\n`, { mode: 0o600 });
  const manifest = { name: NATIVE_HOST, description: 'Start and stop this Codex for Colab bridge', path: wrapper,
    type: 'stdio', allowed_origins: [...new Set(ids)].map(id => `chrome-extension://${id}/`) };
  const manifestPath = path.join(directory, 'native-host.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { manifest, manifestPath };
}
export async function registerNativeInstallation(manifestPath, { run = exec } = {}) {
  if (process.platform !== 'win32') throw new Error('Bộ cài tự khởi động hiện hỗ trợ Windows.');
  for (const view of ['32', '64']) await run('reg.exe', ['ADD', registryKey, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f', '/reg:' + view], { windowsHide: true });
}
export async function unregisterNativeInstallation(manifestPath, { run = exec } = {}) {
  if (process.platform !== 'win32') throw new Error('Bộ gỡ tự khởi động hiện hỗ trợ Windows.');
  let removed = false;
  for (const view of ['32', '64']) {
    let value;
    try {
      const { stdout } = await run('reg.exe', ['QUERY', registryKey, '/ve', '/reg:' + view], { windowsHide: true });
      value = stdout.match(/REG_SZ\s+(.+)/)?.[1].trim();
    } catch { continue; }
    // Never remove a registration which has since been moved to another checkout.
    if (value && canonical(value) === canonical(manifestPath)) {
      await run('reg.exe', ['DELETE', registryKey, '/f', '/reg:' + view], { windowsHide: true }); removed = true;
    }
  }
  return removed;
}
