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

test('real bridge authenticates, pages history and returns compact status scoped to its bound notebook', { timeout: 15000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-state-api-test-'));
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const alpha = 'https://colab.research.google.com/drive/api-alpha';
  const bravo = 'https://colab.research.google.com/drive/api-bravo';
  await writeFile(path.join(directory, 'config.json'), JSON.stringify({ port, token: 'test-pairing-key' }));
  await writeFile(path.join(directory, 'sessions.json'), JSON.stringify([
    { key: alpha, title: 'Alpha', threadId: 'alpha', messages: Array.from({ length: 120 }, (_, index) => ({
      id: String(index), role: 'assistant', text: 'message-' + index + 'x'.repeat(1000),
    })) },
    { key: bravo, title: 'Bravo', messages: [{ id: 'private-bravo', role: 'user', text: 'Bravo-only' }] },
  ]));
  const child = spawn(process.execPath, ['bridge/server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, COLAB_CODEX_STATE_DIR: directory },
  });
  let socket;
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', data => { if (data.toString().includes('ready:')) resolve(); });
      child.once('error', reject);
      child.once('exit', code => reject(new Error('Bridge exited ' + code)));
    });
    socket = new WebSocket(`ws://127.0.0.1:${port}/bridge`);
    await once(socket, 'open');
    const pending = new Map();
    let nextId = 0;
    socket.on('message', raw => {
      const message = JSON.parse(raw);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    function request(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    await request('auth', { token: 'test-pairing-key', capabilities: { chatTabs: true } });
    const initial = await request('bind', { url: alpha });
    assert.equal(initial.messages.length, 50);
    assert.equal(initial.messages[0].id, '70');
    assert.equal(initial.hasMore, true);
    const status = await request('status');
    assert.equal(status.key, alpha);
    assert.equal(status.messages, undefined);
    assert.ok(JSON.stringify(status).length < 500);
    const previous = await request('history', { before: '70', url: bravo });
    assert.equal(previous.key, alpha);
    assert.equal(previous.messages[0].id, '20');
    assert.equal(previous.messages.at(-1).id, '69');
    await assert.rejects(request('history', { before: 'nonexistent' }), /lịch sử/);
    const fresh = await request('chat/new', { chatId: initial.chatId, chatGeneration: initial.chatGeneration });
    assert.equal(fresh.chatTabs.length, 2);
    assert.deepEqual(fresh.messages, []);
    await assert.rejects(request('send', { text: 'Must not run', chatId: initial.chatId, chatGeneration: initial.chatGeneration }), /chat.*thay đổi/i);
    await assert.rejects(request('history', { before: '70', chatId: initial.chatId, chatGeneration: initial.chatGeneration }), /chat.*thay đổi/i);
    await assert.rejects(request('reset'), /Tải lại tiện ích/);
    const oldChat = await request('chat/select', { chatId: fresh.chatId, chatGeneration: fresh.chatGeneration, targetChatId: initial.chatId });
    assert.equal(oldChat.threadId, 'alpha');
    assert.equal(oldChat.messages[0].id, '70');
    assert.equal(oldChat.chatTabs.length, 2);
    await assert.rejects(request('chat/select', { chatId: oldChat.chatId, chatGeneration: oldChat.chatGeneration, targetChatId: 'foreign-tab' }), /Tab chat/);
    // A title change binds the same notebook again while a project request is still running.
    const scope = { notebookKey: alpha, chatId: oldChat.chatId, chatGeneration: oldChat.chatGeneration };
    const opening = request('project/open', { ...scope, directory });
    await request('bind', { url: alpha, title: 'Renamed' });
    assert.match((await opening).projectDir, /colab-state-api-test-/);
    const rebound = await request('bind', { url: bravo });
    assert.deepEqual(rebound.messages.map(message => message.id), ['private-bravo']);
    assert.equal(rebound.chatTabs.length, 1);
    await request('shutdown');
    await once(child, 'exit');
  } finally {
    socket?.terminate();
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      if (child.connected) child.disconnect();
      else child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
