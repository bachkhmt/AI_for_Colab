import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BridgeLauncher } from '../extension/bridge-launcher.js';
import { installedExtensionIds, writeNativeInstallation, registerNativeInstallation, unregisterNativeInstallation } from '../scripts/native-installation.mjs';

function storage() {
  const listeners = new Set(), values = { local: {}, session: {} };
  const area = name => ({ get: async () => ({ ...values[name] }), set: async update => {
    const changes = {};
    for (const [key, value] of Object.entries(update)) { changes[key] = { newValue: value }; values[name][key] = value; }
    for (const listener of listeners) listener(changes, name);
  } });
  return { values, local: area('local'), session: area('session'), onChanged: {
    addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener),
  } };
}
test('auto-start preference and explicit stop are shared, while manual start remains available', async () => {
  const store = storage(); let calls = 0;
  const runtime = { sendNativeMessage: async (host, request) => {
    assert.equal(host, 'com.bachkhmt.colab_codex_sidebar'); assert.deepEqual(request, { action: 'start' });
    calls++; return { ok: true };
  } };
  const one = new BridgeLauncher({ storage: store, runtime }), two = new BridgeLauncher({ storage: store, runtime });
  await Promise.all([one.load(), two.load()]);
  await one.setEnabled(false); assert.equal(two.enabled, false);
  assert.equal((await two.start()).skipped, true); assert.equal(calls, 0);
  await one.setPaused(true); assert.equal(two.paused, true);
  await two.start({ manual: true }); assert.equal(one.paused, false); assert.equal(calls, 1);
  assert.equal(one.enabled, false, 'manual start must not change the persistent preference');
  const reopened = new BridgeLauncher({ storage: store, runtime }); await reopened.load(); assert.equal(reopened.enabled, false);
  one.close(); two.close(); reopened.close();
});

test('a burst of launch requests is coalesced and missing helper errors are actionable', async () => {
  let calls = 0, respond;
  const launcher = new BridgeLauncher({ runtime: { sendNativeMessage: () => { calls++; return new Promise(resolve => { respond = resolve; }); } } });
  const first = launcher.start(), second = launcher.start();
  assert.equal(calls, 1); respond({ ok: true }); await Promise.all([first, second]);
  await assert.rejects(new BridgeLauncher({ runtime: {} }).start(), /Install Bridge Autostart/);
  await assert.rejects(new BridgeLauncher({ runtime: { sendNativeMessage: async () => { throw new Error('Specified native messaging host not found.'); } } }).start(), /Install Bridge Autostart/);
  await assert.rejects(new BridgeLauncher({ runtime: { sendNativeMessage: async () => ({ ok: false, error: 'Busy fixture' }) } }).start(), /Busy fixture/);
});

test('legacy maintenance pauses are cleared, but explicit user stops survive reopening', async () => {
  const store = storage();
  store.values.session.bridgeStopped = true;
  const launcher = new BridgeLauncher({ storage: store }); await launcher.load();
  assert.equal(launcher.paused, false); assert.equal(store.values.session.bridgeStopped, false);
  await launcher.setPaused(true);
  assert.equal(store.values.session.bridgeStopSource, 'sidebar');
  const reopened = new BridgeLauncher({ storage: store }); await reopened.load();
  assert.equal(reopened.paused, true);
  launcher.close(); reopened.close();
});

test('installer discovers only this checkout and writes an explicit origin allowlist and fixed executable', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'colab-native-install-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'Google/Chrome/User Data/Default'); await mkdir(profile, { recursive: true });
  const extension = path.join(root, 'extension'); const ours = 'a'.repeat(32), other = 'b'.repeat(32);
  await writeFile(path.join(profile, 'Secure Preferences'), JSON.stringify({ extensions: { settings: {
    [ours]: { path: extension }, [other]: { path: path.join(root, 'other-extension') }, invalid: { path: extension },
  } } }));
  assert.deepEqual(await installedExtensionIds(extension, { localAppData: root, platform: 'win32' }), [ours]);
  const { manifest, manifestPath } = await writeNativeInstallation(root, [ours, ours], { platform: 'win32' });
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${ours}/`]);
  assert.equal(JSON.parse(await readFile(manifestPath)).type, 'stdio');
  const wrapper = await readFile(manifest.path, 'utf8');
  assert.ok(wrapper.includes(process.execPath)); assert.ok(wrapper.includes(path.join(root, 'bridge/native-host.mjs')));
  assert.doesNotMatch(wrapper, /powershell|iex|npm| -c /i);
  await assert.rejects(writeNativeInstallation(root, ['*']), /Extension ID/);
});

test('Windows registration stays per-user and uninstall leaves a different checkout untouched', async () => {
  const calls = [], target = 'C:\\Colab\\.state\\native-host.json';
  await registerNativeInstallation(target, { platform: 'win32', run: async (command, args, options) => {
    calls.push(args); assert.equal(command, 'reg.exe'); assert.equal(options.windowsHide, true);
    assert.match(args[1], /^HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\/);
  } });
  assert.equal(calls.filter(args => args[0] === 'ADD').length, 2);
  const removed = [];
  assert.equal(await unregisterNativeInstallation(target, { platform: 'win32', run: async (_, args) => {
    if (args[0] === 'QUERY') return { stdout: ' (Default)    REG_SZ    C:\\Other\\.state\\native-host.json\r\n' };
    removed.push(args);
  } }), false);
  assert.equal(removed.length, 0);
  assert.equal(await unregisterNativeInstallation(target, { platform: 'win32', run: async (_, args) => {
    if (args[0] === 'QUERY') return { stdout: ' (Default)    REG_SZ    ' + target + '\r\n' };
    removed.push(args);
  } }), true);
  assert.equal(removed.length, 2);
});
