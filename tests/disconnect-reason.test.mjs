import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { SidebarService, ColabWorker } from '../bridge/runtime.mjs';
import { fakeColab } from './fake-colab.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = 'https://colab.research.google.com/drive/disconnect-reason';

function fixture({ listTools } = {}) {
  const codex = new EventEmitter(), workers = [], log = [];
  codex.close = () => {}; codex.request = async () => ({});
  const service = new SidebarService('/unused', { codex, workerFactory: () => {
    const worker = new ColabWorker('/unused');
    worker.start = async () => worker;
    worker.rpc = { closed: false, close() { this.closed = true; },
      request: async method => method === 'tools/list' ? { tools: listTools ? await listTools() : [{ name: 'get_cells' }] } : { content: [] } };
    workers.push(worker); return worker;
  } });
  service.on('notebook', event => log.push(event));
  const session = service.bind({ url, title: 'Alpha.ipynb - Colab' });
  const connect = owner => service.connect(session, () => {}, owner);
  const last = () => service.snapshot(session, { includeMessages: false }).lastDisconnect;
  return { service, session, workers, log, connect, last };
}

test('each way of losing the notebook is reported with its own reason and time', async () => {
  const owner = { panelId: 'panel-one-0123456789' };
  const cases = [
    ['closed sidebar', /Sidebar đã đóng/, ({ service, session }) => service.release(session, owner)],
    ['dropped sidebar', /Sidebar mất kết nối/, async ({ service, session }) => {
      service.holdConnection(session, owner, 5); await new Promise(resolve => setTimeout(resolve, 30));
    }],
    ['another notebook', /chuyển khỏi notebook/, ({ service, session }) => service.release(session, owner, 'navigated')],
    ['closed Colab tab', /Tab Colab đã tải lại/, ({ workers }) => workers[0].emit('disconnected', { code: 'COLAB_DISCONNECTED' })],
    ['oversized frame', /quá lớn/, ({ workers }) => workers[0].emit('disconnected', { code: 'COLAB_OUTPUT_DISCONNECTED' })],
    ['stopped worker', /Tiến trình kết nối/, ({ workers }) => workers[0].emit('exit')],
  ];
  for (const [name, reason, lose] of cases) {
    const context = fixture();
    try {
      await context.connect(owner);
      assert.equal(context.last(), null, name);
      const before = Date.now();
      await lose(context);
      assert.equal(context.session.connected, false, name);
      assert.match(context.last().reason, reason, name);
      assert.ok(context.last().at >= before && context.last().at <= Date.now(), name);
      assert.deepEqual(context.log.map(event => event.type), ['connected', 'disconnected'], name);
      assert.equal(context.log[1].title, 'Alpha.ipynb'); assert.match(context.log[1].reason, reason, name);
    } finally { await context.service.close(); }
  }
});

test('a later release keeps the first reason and a new connection clears it', async () => {
  const owner = {}, { service, session, workers, log, connect, last } = fixture();
  try {
    await connect(owner);
    workers[0].emit('disconnected', { code: 'COLAB_DISCONNECTED' });
    service.release(session, owner);
    assert.match(last().reason, /Tab Colab/);
    assert.equal(log.length, 2);
    await connect(owner);
    assert.equal(last(), null);
    assert.equal(log.at(-1).type, 'connected');
  } finally { await service.close(); }
});

test('a second sidebar taking over and a failed connection are explained', async () => {
  const taken = fixture();
  try {
    await taken.connect({}); await taken.connect({});
    assert.match(taken.log[1].reason, /sidebar khác/i);
  } finally { await taken.service.close(); }
  const failed = fixture({ listTools: () => [] });
  try {
    await assert.rejects(failed.connect({}));
    assert.match(failed.last().reason, /không thành công/);
  } finally { await failed.service.close(); }
});

test('stopping the bridge does not report a broken worker', async () => {
  const { service, workers, log, connect } = fixture();
  await connect({});
  const closed = service.close(); workers[0].emit('exit'); await closed;
  assert.deepEqual(log.map(event => event.type), ['connected']);
});

test('the bridge log records when and why a notebook disconnected', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-disconnect-log-'));
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  await writeFile(path.join(directory, 'config.json'), JSON.stringify({ port, token: 'test-pairing-key' }));
  const child = spawn(process.execPath, ['bridge/server.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit', 'ipc'], env: {
    ...process.env, COLAB_CODEX_STATE_DIR: directory, COLAB_PYTHON_BINARY: process.execPath,
    COLAB_WORKER_SCRIPT: path.join(root, 'tests/helpers/fake-uvx.mjs'),
  } });
  let output = '';
  const printed = async pattern => {
    for (const deadline = Date.now() + 3000; !pattern.test(output);) {
      assert.ok(Date.now() < deadline, `no ${pattern} in:\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  child.stdout.on('data', data => { output += data; });
  try {
    await printed(/ready:/);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge`);
    await once(socket, 'open');
    let id = 0; const replies = new Map();
    socket.on('message', raw => { const message = JSON.parse(raw); replies.get(message.id)?.(message); });
    const request = (method, params) => new Promise(resolve => {
      replies.set(++id, resolve); socket.send(JSON.stringify({ id, method, params }));
    });
    await request('auth', { token: 'test-pairing-key', capabilities: { chatTabs: true, panelId: 'a'.repeat(32) } });
    await request('bind', { url, title: 'Alpha\n[notebook] forged.ipynb - Colab' });
    await request('connect', {});
    socket.close(1001);
    await printed(/Đã ngắt.*Sidebar đã đóng/);
    const time = String.raw`\d{4}-\d\d-\d\d \d\d:\d\d:\d\d`;
    assert.match(output, new RegExp(`^${time} Colab Codex Sidebar ready:`, 'm'));
    assert.match(output, new RegExp(`^${time} \\[notebook\\] Đã kết nối "Alpha\\\\n`, 'm'));
    assert.match(output, new RegExp(`^${time} \\[notebook\\] Đã ngắt .*Sidebar đã đóng`, 'm'));
    assert.doesNotMatch(output, /^\[notebook\]/m, 'a title cannot add its own log line');
    assert.ok(!output.includes(url) && !output.includes('test-pairing-key'));
    child.disconnect();
    await printed(new RegExp(`${time} Bridge đang dừng`));
  } finally {
    if (child.exitCode === null) { const exited = once(child, 'exit'); if (child.connected) child.disconnect(); await exited; }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

const python = process.env.COLAB_TEST_PYTHON || path.join(root, '.state/venv-colab/bin/python');
test('the real worker reports a closed Colab tab at once, without waiting for the next call',
  { skip: !existsSync(python) && 'the Colab Python environment is not installed', timeout: 30_000 }, async () => {
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => ({});
  const service = new SidebarService(root, { codex, workerFactory: () => new ColabWorker(root, {
    command: () => ({ command: python, args: [path.join(root, 'bridge/colab_worker.py')] }),
  }) });
  try {
    const session = service.bind({ url, title: 'Real' });
    let colab;
    await service.connect(session, target => { colab = fakeColab(target); }, {});
    const { socket } = await colab;
    assert.equal(session.connected, true);
    const lost = once(service, 'notebook', { signal: AbortSignal.timeout(3000) });
    socket.close(1001);
    assert.equal((await lost)[0].type, 'disconnected');
    assert.match(service.snapshot(session).lastDisconnect.reason, /Tab Colab/);
  } finally { await service.close(); }
});
