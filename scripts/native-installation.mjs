import { readdir, readFile, mkdir, writeFile, chmod, symlink, readlink, unlink, lstat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { homedir } from 'node:os';
import { NATIVE_HOST } from '../bridge/bridge-control.mjs';
import { macosEnvironment } from '../bridge/executables.mjs';

const exec = promisify(execFile);
const validId = value => /^[a-p]{32}$/.test(value);
const canonical = (value, platform = process.platform) => platform === 'win32' ? path.win32.resolve(value).toLowerCase() : path.resolve(value);
const registryKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST}`;
const macBrowsers = ['Google/Chrome', 'Chromium', 'Google/ChromeForTesting'];
const macHostPaths = home => macBrowsers.map(browser => path.join(home, 'Library/Application Support', browser, 'NativeMessagingHosts', NATIVE_HOST + '.json'));
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
async function ownedMacManifest(target, manifestPath, { checkOrigins = false } = {}) {
  let existing;
  try { existing = JSON.parse(await readFile(target, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return false; throw error; }
  if (existing.name !== NATIVE_HOST || existing.type !== 'stdio' ||
      existing.path !== path.join(path.dirname(path.resolve(manifestPath)), 'native-host.sh')) return false;
  if (!checkOrigins) return true;
  const expected = JSON.parse(await readFile(manifestPath, 'utf8'));
  return Array.isArray(existing.allowed_origins) &&
    JSON.stringify([...new Set(existing.allowed_origins)].sort()) === JSON.stringify([...new Set(expected.allowed_origins)].sort());
}

export async function installedExtensionIds(extension, { localAppData = process.env.LOCALAPPDATA, platform = process.platform, home = homedir() } = {}) {
  const bases = platform === 'darwin'
    ? macBrowsers.map(browser => path.join(home, 'Library/Application Support', browser))
    : platform === 'win32' && localAppData ? ['Google/Chrome/User Data', 'Chromium/User Data'].map(browser => path.join(localAppData, browser)) : [];
  const found = new Set();
  for (const base of bases) {
    const profiles = await readdir(base, { withFileTypes: true }).catch(() => []);
    for (const profile of profiles.filter(item => item.isDirectory() && /^(Default|Profile \d+)$/.test(item.name))) {
      for (const filename of ['Preferences', 'Secure Preferences']) {
        let settings;
        try { settings = JSON.parse(await readFile(path.join(base, profile.name, filename), 'utf8')).extensions?.settings; }
        catch { continue; }
        for (const [id, item] of Object.entries(settings || {})) {
          if (validId(id) && typeof item.path === 'string' && canonical(item.path, platform) === canonical(extension, platform)) found.add(id);
        }
      }
    }
  }
  return [...found];
}

export async function writeNativeInstallation(root, ids, { nodePath = process.execPath, platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (!['win32', 'darwin'].includes(platform)) throw new Error('Bộ cài tự khởi động hỗ trợ Windows và macOS. Dùng npm start trên hệ điều hành này.');
  if (!ids.length || ids.some(id => !validId(id))) throw new Error('Extension ID phải gồm 32 ký tự a–p.');
  root = path.resolve(root);
  const directory = path.join(root, '.state'); await mkdir(directory, { recursive: true });
  const wrapper = path.join(directory, platform === 'darwin' ? 'native-host.sh' : 'native-host.cmd');
  if (platform === 'darwin') {
    if (!path.isAbsolute(nodePath)) throw new Error('Node path phải là đường dẫn tuyệt đối.');
    const exports = { PATH: macosEnvironment({ env, home, nodePath }).PATH };
    for (const key of ['CODEX_BINARY', 'UV_BINARY', 'UVX_BINARY', 'COLAB_PYTHON_BINARY', 'ANTIGRAVITY_PYTHON_BINARY', 'OPENCODE_BINARY', 'CLAUDE_BINARY']) if (env[key]) exports[key] = env[key];
    await writeFile(wrapper, '#!/bin/sh\n' + Object.entries(exports).map(([key, value]) => `export ${key}=${shellQuote(value)}\n`).join('') +
      `exec ${shellQuote(nodePath)} ${shellQuote(path.join(root, 'bridge/native-host.mjs'))} "$@"\n`, { mode: 0o700 });
    await chmod(wrapper, 0o700);
  } else {
    const escape = value => value.replaceAll('%', '%%');
    await writeFile(wrapper, `@echo off\r\n"${escape(nodePath)}" "${escape(path.join(root, 'bridge/native-host.mjs'))}" %*\r\n`, { mode: 0o600 });
  }
  const manifest = { name: NATIVE_HOST, description: 'Start and stop this Codex for Colab bridge', path: wrapper,
    type: 'stdio', allowed_origins: [...new Set(ids)].map(id => `chrome-extension://${id}/`) };
  const manifestPath = path.join(directory, 'native-host.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { manifest, manifestPath };
}
export async function registerNativeInstallation(manifestPath, { run = exec, platform = process.platform, home = homedir() } = {}) {
  if (platform === 'darwin') {
    manifestPath = path.resolve(manifestPath);
    const targets = macHostPaths(home);
    // Preflight all browsers before making any changes. An existing regular
    // manifest for this exact wrapper and origin set can remain unchanged.
    const retained = new Set();
    for (const target of targets) {
      const existing = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (!existing) continue;
      if (existing.isSymbolicLink() && await readlink(target) === manifestPath) continue;
      if (existing.isFile() && await ownedMacManifest(target, manifestPath, { checkOrigins: true })) { retained.add(target); continue; }
      throw new Error('Đăng ký Native Messaging khác bản cài hoặc ID hiện tại. Gỡ tự khởi động từ bản cài đang sở hữu đăng ký trước.');
    }
    for (const target of targets) {
      if (retained.has(target)) continue;
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      try { await symlink(manifestPath, target); }
      catch (error) { if (error.code !== 'EEXIST' || await readlink(target) !== manifestPath) throw error; }
    }
    return;
  }
  if (platform !== 'win32') throw new Error('Bộ cài tự khởi động hỗ trợ Windows và macOS.');
  for (const view of ['32', '64']) await run('reg.exe', ['ADD', registryKey, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f', '/reg:' + view], { windowsHide: true });
}
export async function unregisterNativeInstallation(manifestPath, { run = exec, platform = process.platform, home = homedir() } = {}) {
  if (platform === 'darwin') {
    let removed = false;
    for (const target of macHostPaths(home)) {
      let owner;
      try { owner = await readlink(target); }
      catch (error) {
        if (error.code === 'ENOENT') continue;
        if (error.code !== 'EINVAL') throw error;
        if (await ownedMacManifest(target, manifestPath)) { await unlink(target); removed = true; }
        continue;
      }
      if (owner === path.resolve(manifestPath)) { await unlink(target); removed = true; }
    }
    return removed;
  }
  if (platform !== 'win32') throw new Error('Bộ gỡ tự khởi động hỗ trợ Windows và macOS.');
  let removed = false;
  for (const view of ['32', '64']) {
    let value;
    try {
      const { stdout } = await run('reg.exe', ['QUERY', registryKey, '/ve', '/reg:' + view], { windowsHide: true });
      value = stdout.match(/REG_SZ\s+(.+)/)?.[1].trim();
    } catch { continue; }
    // Never remove a registration which has since been moved to another checkout.
    if (value && canonical(value, platform) === canonical(manifestPath, platform)) {
      await run('reg.exe', ['DELETE', registryKey, '/f', '/reg:' + view], { windowsHide: true }); removed = true;
    }
  }
  return removed;
}
