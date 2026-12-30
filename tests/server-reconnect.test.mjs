import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const url = 'https://colab.research.google.com/drive/reconnect-test';

test('only a closed sidebar disconnects the notebook, a dropped or replaced socket does not',
  { timeout: 15_000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-reconnect-test-'));
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  await writeFile(path.join(directory, 'config.json'), JSON.stringify({ port, token: 'test-pairing-key' }));
  const child = spawn(process.execPath, ['bridge/server.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    env: {
      ...process.env,
      COLAB_CODEX_STATE_DIR: directory,
      COLAB_PYTHON_BINARY: process.execPath,
      COLAB_WORKER_SCRIPT: path.join(root, 'tests/helpers/fake-uvx.mjs'),
    } });
  const sockets = [];
  async function sidebar(panelId) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge`);
    sockets.push(socket);
    const pending = new Map(); let nextId = 0;
    socket.on('message', raw => {
      const { id, result, error } = JSON.parse(raw), request = pending.get(id);
      if (request) error ? request.reject(new Error(error.message)) : request.resolve(result);
    });
    await once(socket, 'open');
    const request = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++nextId, { resolve, reject }); socket.send(JSON.stringify({ id: nextId, method, params }));
    });
    await request('auth', { token: 'test-pairing-key', capabilities: { chatTabs: true, panelId } });
    const session = await request('bind', { url });
    const leave = async code => {
      const closed = once(socket, 'close');
      code === 1006 ? socket.terminate() : socket.close(code);
      await closed; await new Promise(resolve => setTimeout(resolve, 100));
    };
    return { request, session, leave };
  }
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', data => { if (data.toString().includes('ready:')) resolve(); });
      child.once('exit', code => reject(new Error('Bridge exited ' + code)));
    });
    const panel = 'a'.repeat(32);
    let current = await sidebar(panel);
    await current.request('connect');
    await current.request('execution', { enabled: true });
    for (const code of [1006, 1000, undefined]) {
      await current.leave(code);
      current = await sidebar(panel);
      assert.equal(current.session.connected, true, `code ${code} keeps the notebook`);
      assert.equal(current.session.allowExecution, true);
    }
    const other = await sidebar('b'.repeat(32));
    await other.leave(1001);
    assert.equal((await current.request('status')).connected, true, 'another panel closing changes nothing');

    await current.leave(1001);
    current = await sidebar(panel);
    assert.equal(current.session.connected, false);
    assert.equal(current.session.allowExecution, false);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.disconnect(); await exited; }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
