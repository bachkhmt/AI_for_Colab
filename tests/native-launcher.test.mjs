import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { NativeLauncher } from '../bridge/native-launcher.mjs';
import { bridgeRequest, probeBridge } from '../bridge/bridge-control.mjs';
import { samplePdf } from '../scripts/bench-attachments.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
async function fixture(t) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-native-launch-test-'));
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const config = { port, token: 'fixture-native-token' };
  await writeFile(path.join(stateDir, 'config.json'), JSON.stringify(config));
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null) {
      const exited = once(child, 'exit'); if (child.connected) child.disconnect(); else child.kill(); await exited;
    }
    await rm(stateDir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function start(managed = true, idleMs = 10000) {
    const child = spawn(process.execPath, ['bridge/server.mjs'], { cwd: root, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, COLAB_CODEX_STATE_DIR: stateDir,
        CODEX_BINARY: path.join(stateDir, 'missing-test-codex.exe'),
        COLAB_CODEX_AUTOSTART: managed ? '1' : '0', COLAB_CODEX_IDLE_MS: String(idleMs) } });
    children.push(child);
    await new Promise((resolve, reject) => {
      child.stdout.on('data', value => { if (value.toString().includes('ready:')) resolve(); });
      child.once('error', reject); child.once('exit', code => reject(new Error('Bridge exited ' + code)));
    });
    return child;
  }
  return { stateDir, config, start, children };
}

test('a bridge that refuses connections while closing counts as stopping, not as a failure', async t => {
  const server = http.createServer(); server.on('upgrade', (request, socket) => socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'));
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  assert.deepEqual(await probeBridge({ port: server.address().port, token: 'token' }, root), { stopping: true });
});

test('concurrent native starts create one bridge and reuse its authenticated instance', { timeout: 15000 }, async t => {
  const fixtureData = await fixture(t); const { stateDir, config, start, children } = fixtureData;
  let launches = 0;
  const launcher = () => new NativeLauncher(root, { stateDir, spawnBridge: async () => { launches++; await start(); } });
  const results = await Promise.all([launcher().execute('start'), launcher().execute('start'), launcher().execute('start')]);
  assert.equal(launches, 1);
  assert.equal(new Set(results.map(item => item.instanceId)).size, 1);
  assert.equal((await launcher().execute('status')).running, true);
  assert.equal((await launcher().execute('start')).reused, true);
  await assert.rejects(probeBridge({ ...config, token: 'wrong' }, root), /pairing key rejected/);
  await assert.rejects(probeBridge(config, path.join(root, 'other-project')), /bản cài khác/);
  const other = new NativeLauncher(root, { stateDir, spawnBridge: async () => { throw new Error('Must not launch'); } });
  const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`, { origin: 'chrome-extension://' + 'a'.repeat(32) });
  await once(socket, 'open');
  const authenticated = once(socket, 'message'); socket.send(JSON.stringify({ id: 1, method: 'auth', params: { token: config.token } }));
  await authenticated;
  const events = []; socket.on('message', data => events.push(JSON.parse(data)));
  const closed = once(socket, 'close'), exited = once(children[0], 'exit');
  assert.equal((await other.execute('stop')).stopped, true);
  await closed; await exited;
  assert.ok(events.some(item => item.event?.type === 'bridge/stopping' && item.event.reason === 'user'));
  assert.equal((await other.execute('status')).running, false);
  await assert.rejects(readFile(path.join(stateDir, 'bridge.lock')), { code: 'ENOENT' });
  const restarted = await launcher().execute('start');
  const secondExit = once(children[1], 'exit');
  assert.notEqual(restarted.instanceId, results[0].instanceId);
  await other.execute('stop');
  // Start immediately, before the old server's close/flush has finished.
  const immediate = await launcher().execute('start');
  assert.notEqual(immediate.instanceId, restarted.instanceId); await secondExit;
  const finalExit = once(children[2], 'exit'); await other.execute('stop'); await finalExit;
});

test('manual bridge is reused without idle shutdown; managed bridge stops after sidebars leave', { timeout: 15000 }, async t => {
  const { stateDir, config, start } = await fixture(t);
  const manual = await start(false, 150);
  const launcher = new NativeLauncher(root, { stateDir, spawnBridge: async () => { throw new Error('Already running'); } });
  assert.equal((await launcher.execute('start')).managed, false);
  await delay(350); assert.ok(await probeBridge(config, root));
  const manualExit = once(manual, 'exit'); await launcher.execute('stop'); await manualExit;
  const managed = await start(true, 300);
  const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`, { origin: 'chrome-extension://' + 'a'.repeat(32) });
  await once(socket, 'open');
  const authenticated = once(socket, 'message'); socket.send(JSON.stringify({ id: 1, method: 'auth', params: { token: config.token } })); await authenticated;
  await delay(500); assert.ok(await probeBridge(config, root), 'open sidebar prevents idle shutdown');
  const exited = once(managed, 'exit'); socket.close(); await exited;
  assert.equal(await probeBridge(config, root), null);
});

test('maintenance restart broadcasts restart, replaces the instance and preserves the bridge configuration', { timeout: 15000 }, async t => {
  const { stateDir, config, start } = await fixture(t); await start();
  const launcher = new NativeLauncher(root, { stateDir, spawnBridge: () => start() });
  const before = await launcher.execute('status');
  const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`); await once(socket, 'open');
  const authenticated = once(socket, 'message'); socket.send(JSON.stringify({ id: 1, method: 'auth', params: { token: config.token } })); await authenticated;
  const events = []; socket.on('message', data => events.push(JSON.parse(data)));
  const closed = once(socket, 'close');
  const after = await launcher.execute('restart'); await closed;
  assert.notEqual(after.instanceId, before.instanceId);
  assert.equal(after.running, true);
  assert.ok(events.some(item => item.event?.type === 'bridge/stopping' && item.event.reason === 'restart'));
  assert.deepEqual(JSON.parse(await readFile(path.join(stateDir, 'config.json'), 'utf8')), config);
});

test('bridge Stop is rejected while another notebook prepares a turn, without issuing a model call', { timeout: 15000 }, async t => {
  const { config, start } = await fixture(t); const child = await start(false);
  const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`); await once(socket, 'open');
  t.after(() => socket.terminate());
  const pending = new Map(); let next = 0, busy;
  const preparing = new Promise(resolve => { busy = resolve; });
  socket.on('message', bytes => {
    const value = JSON.parse(bytes);
    if (value.event?.type === 'state' && value.event.session.busy) busy();
    const call = pending.get(value.id);
    if (!call) return; pending.delete(value.id);
    value.error ? call.reject(new Error(value.error.message)) : call.resolve(value.result);
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
  });
  await request('auth', { token: config.token });
  await request('bind', { url: 'https://colab.research.google.com/drive/preparing-fixture' });
  const send = request('send', { text: 'Fixture', attachments: [{ name: 'fixture.pdf', base64: samplePdf().toString('base64') }] });
  const failed = assert.rejects(send, /ENOENT|spawn|closed/i);
  await preparing;
  // This connection is not bound to the busy notebook, so the guard must be global.
  await assert.rejects(bridgeRequest(config, 'bridge/stop'), /phiên.*xử lý/i);
  assert.equal(socket.readyState, WebSocket.OPEN);
  await failed;
  const exited = once(child, 'exit'); await request('bridge/stop'); await exited;
});
