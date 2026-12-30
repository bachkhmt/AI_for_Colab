import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink, readlink, access, cp } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { installedExtensionIds, writeNativeInstallation, registerNativeInstallation, unregisterNativeInstallation } from '../scripts/native-installation.mjs';
import { openCodeCommand } from '../bridge/opencode-runtime.mjs';
import { encodeNativeMessage } from '../bridge/native-protocol.mjs';
import { bridgeRequest, probeBridge } from '../bridge/bridge-control.mjs';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const ours = 'a'.repeat(32), other = 'b'.repeat(32);
async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'colab-macos-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

describe('macOS installation and native integration', { skip: process.platform !== 'darwin' }, () => {
test('macOS discovery matches the exact checkout without modifying Chrome preferences', async t => {
  const home = await fixture(t), extension = path.join(home, 'Project/extension');
  const profile = path.join(home, 'Library/Application Support/Google/Chrome/Default');
  await mkdir(profile, { recursive: true });
  const file = path.join(profile, 'Preferences');
  const preferences = JSON.stringify({ extensions: { settings: {
    [ours]: { path: extension }, [other]: { path: extension.replace('/Project/', '/project/') },
    invalid: { path: extension },
  } } });
  await writeFile(file, preferences);
  assert.deepEqual(await installedExtensionIds(extension, { platform: 'darwin', home }), [ours]);
  assert.equal(await readFile(file, 'utf8'), preferences);
});

test('macOS wrapper executes fixed Node and host with literal paths, args and a native frame under GUI PATH', { skip: process.platform === 'win32' }, async t => {
  const home = await fixture(t);
  const root = path.join(home, "Project's $(touch SHOULD_NOT_EXIST) `echo bad` Folder");
  await mkdir(path.join(root, 'bridge'), { recursive: true });
  const nodePath = path.join(root, "Node's executable"); await symlink(process.execPath, nodePath);
  await writeFile(path.join(root, 'bridge/native-host.mjs'), `
    const data = Buffer.from(JSON.stringify({ origin: process.argv[2], args: process.argv.slice(3), path: process.env.PATH, uv: process.env.UV_BINARY, uvx: process.env.UVX_BINARY }));
    const size = Buffer.alloc(4); size.writeUInt32LE(data.length); process.stdout.end(Buffer.concat([size, data]));
  `);
  const custom = path.join(home, "Tool's $(echo literal) bin");
  const { manifest } = await writeNativeInstallation(root, [ours, ours], {
    platform: 'darwin', home, nodePath, env: { PATH: custom + ':/usr/bin:/bin', UV_BINARY: path.join(custom, 'uv'), UVX_BINARY: path.join(custom, 'uvx') },
  });
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${ours}/`]);
  assert.ok(path.isAbsolute(manifest.path));
  assert.equal((await stat(manifest.path)).mode & 0o777, 0o700);
  const origin = `chrome-extension://${ours}/`;
  const { stdout, stderr } = await exec(manifest.path, [origin, 'literal $(echo nope)', "a'b"], {
    cwd: home, env: { PATH: '/usr/bin:/bin' }, encoding: 'buffer',
  });
  assert.equal(stderr.length, 0);
  assert.equal(stdout.readUInt32LE(), stdout.length - 4, 'stdout contains exactly one native frame');
  const result = JSON.parse(stdout.subarray(4));
  assert.equal(result.origin, origin); assert.deepEqual(result.args, ['literal $(echo nope)', "a'b"]);
  assert.ok(result.path.split(':').includes(custom)); assert.ok(result.path.split(':').includes('/opt/homebrew/bin'));
  assert.equal(result.uv, path.join(custom, 'uv'));
  assert.equal(result.uvx, path.join(custom, 'uvx'));
  await assert.rejects(access(path.join(home, 'SHOULD_NOT_EXIST')), { code: 'ENOENT' });
});

test('macOS registration is per-user and never replaces or removes another checkout', async t => {
  const home = await fixture(t), root = path.join(home, 'Project');
  const { manifestPath } = await writeNativeInstallation(root, [ours], { platform: 'darwin', home });
  const options = { platform: 'darwin', home };
  await registerNativeInstallation(manifestPath, options);
  const target = path.join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bachkhmt.colab_codex_sidebar.json');
  assert.equal(await readlink(target), manifestPath);
  await registerNativeInstallation(manifestPath, options);
  assert.equal(await unregisterNativeInstallation(manifestPath.replace('/Project/', '/project/'), options), false);
  const different = path.join(home, 'Other/.state/native-host.json');
  await assert.rejects(registerNativeInstallation(different, options), /khác|another|different/i);
  assert.equal(await readlink(target), manifestPath);
  assert.equal(await unregisterNativeInstallation(manifestPath, options), true);
  await assert.rejects(access(target), { code: 'ENOENT' });
  assert.equal(await unregisterNativeInstallation(manifestPath, options), false);
});

test('macOS registration preserves regular manifests and preflights all browser targets', async t => {
  const home = await fixture(t), root = path.join(home, 'Project');
  const { manifestPath } = await writeNativeInstallation(root, [ours], { platform: 'darwin', home });
  const base = path.join(home, 'Library/Application Support');
  const filename = 'NativeMessagingHosts/com.bachkhmt.colab_codex_sidebar.json';
  const foreign = path.join(base, 'Chromium', filename);
  await mkdir(path.dirname(foreign), { recursive: true }); await writeFile(foreign, '{"owner":"other installer"}');
  await assert.rejects(registerNativeInstallation(manifestPath, { platform: 'darwin', home }), /khác/);
  await assert.rejects(access(path.join(base, 'Google/Chrome', filename)), { code: 'ENOENT' });
  assert.equal(await unregisterNativeInstallation(manifestPath, { platform: 'darwin', home }), false);
  assert.equal(await readFile(foreign, 'utf8'), '{"owner":"other installer"}');
});

test('macOS installer retains an existing regular manifest for the exact checkout and origins', async t => {
  const home = await fixture(t), root = path.join(home, 'Project');
  const { manifestPath } = await writeNativeInstallation(root, [ours], { platform: 'darwin', home });
  const target = path.join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bachkhmt.colab_codex_sidebar.json');
  await mkdir(path.dirname(target), { recursive: true });
  const contents = await readFile(manifestPath, 'utf8'); await writeFile(target, contents);
  const options = { platform: 'darwin', home };
  await registerNativeInstallation(manifestPath, options);
  assert.ok((await stat(target)).isFile());
  assert.equal(await readFile(target, 'utf8'), contents);
  assert.equal(await unregisterNativeInstallation(manifestPath, options), true);
  await assert.rejects(access(target), { code: 'ENOENT' });
});

test('real macOS native wrapper starts, authenticates, reuses and stops an isolated bridge without model or Colab calls', { skip: process.platform !== 'darwin', timeout: 20000 }, async t => {
  const home = await fixture(t), root = path.join(home, "Real host's checkout");
  const source = fileURLToPath(new URL('../', import.meta.url));
  await mkdir(root); await cp(path.join(source, 'bridge'), path.join(root, 'bridge'), { recursive: true });
  await mkdir(path.join(root, 'extension'));
  for (const filename of ['connection-policy.js', 'attachment-formats.js']) await cp(path.join(source, 'extension', filename), path.join(root, 'extension', filename));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await symlink(path.join(source, 'node_modules'), path.join(root, 'node_modules'));
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const { manifest } = await writeNativeInstallation(root, [ours], { platform: 'darwin', home, env: { PATH: '/usr/bin:/bin' } });
  const config = { port, token: 'isolated-native-test-token' };
  await writeFile(path.join(root, '.state/config.json'), JSON.stringify(config), { mode: 0o600 });
  // Missing executables make any unintended model/Colab launch fail locally.
  const call = async (action, id = ours) => {
    const child = spawn(manifest.path, [`chrome-extension://${id}/`], {
      env: { PATH: '/usr/bin:/bin', CODEX_BINARY: '/missing/codex', UV_BINARY: '/missing/uv', UVX_BINARY: '/missing/uvx' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const output = [], errors = []; child.stdout.on('data', bytes => output.push(bytes)); child.stderr.on('data', bytes => errors.push(bytes));
    child.stdin.end(encodeNativeMessage({ action })); const [code] = await once(child, 'close');
    const bytes = Buffer.concat(output); assert.equal(bytes.readUInt32LE(), bytes.length - 4);
    assert.equal(Buffer.concat(errors).length, 0);
    return { code, result: JSON.parse(bytes.subarray(4)) };
  };
  try {
    assert.equal((await call('status')).result.running, false);
    const blocked = await call('start', other); assert.equal(blocked.code, 1); assert.match(blocked.result.error, /origin/i);
    assert.equal(await probeBridge(config, root), null);
    const started = await call('start'); assert.equal(started.code, 0); assert.equal(started.result.managed, true);
    assert.equal((await call('start')).result.instanceId, started.result.instanceId);
    const rejected = await call('exec'); assert.equal(rejected.code, 1); assert.match(rejected.result.error, /action/i);
    assert.equal((await call('stop')).result.stopped, true);
  } finally {
    if (await probeBridge(config, root)) await bridgeRequest(config, 'bridge/stop');
    for (let attempt = 0; attempt < 60; attempt++) {
      if (!await access(path.join(root, '.state/bridge.lock')).then(() => true, () => false)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await assert.rejects(access(path.join(root, '.state/bridge.lock')), { code: 'ENOENT' });
  }
});

test('GUI executable lookup includes Node sibling, user tools and both Homebrew locations without running a shell', async t => {
  const { macosEnvironment, resolveMacExecutable } = await import('../bridge/executables.mjs');
  const home = await fixture(t), bin = path.join(home, '.local/bin');
  await mkdir(bin, { recursive: true });
  const uvx = path.join(bin, 'uvx'); await writeFile(uvx, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await mkdir(path.join(bin, 'codex'), { recursive: true });
  const options = { env: { PATH: '/usr/bin:/bin', SENTINEL: 'preserved' }, home, nodePath: path.join(home, 'node/bin/node') };
  const env = macosEnvironment(options);
  assert.equal(env.SENTINEL, 'preserved');
  for (const directory of [bin, '/opt/homebrew/bin', '/usr/local/bin', path.join(home, 'node/bin')]) assert.ok(env.PATH.split(':').includes(directory));
  assert.equal(await resolveMacExecutable('uvx', options), uvx);
  assert.equal(await resolveMacExecutable('missing-tool', options), 'missing-tool');
  assert.notEqual(await resolveMacExecutable('codex', options), path.join(bin, 'codex'), 'a directory is not executable');
});

test('optional local OpenCode package follows bin metadata even when a Unix executable is named .exe', async t => {
  const home = await fixture(t), packageJson = path.join(home, 'package.json');
  const binary = path.join(home, 'bin/opencode.exe'); await mkdir(path.dirname(binary));
  await writeFile(packageJson, JSON.stringify({ bin: { opencode: 'bin/opencode.exe' } }));
  await writeFile(binary, '#!/bin/sh\necho 2.0.0\n', { mode: 0o700 });
  const result = await openCodeCommand({ platform: 'linux', env: { PATH: '/usr/bin:/bin' }, home,
    resolvePackage: name => { if (name === '@opencode/cli/package.json') return packageJson; throw new Error('not installed'); } });
  assert.equal(result.command, binary); assert.equal(result.apiVersion, 2);
});
});
