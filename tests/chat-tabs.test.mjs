import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';

const url = 'https://colab.research.google.com/drive/chat-tabs';
const originalMessages = [{ id: 'old-message', role: 'assistant', text: 'Keep my previous conversation' }];
const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};
async function fixture(t) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-chat-tabs-'));
  const codex = new EventEmitter();
  const requests = [];
  codex.close = () => {};
  codex.request = async (method, params) => {
    requests.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'fresh-thread-' + requests.length }, model: 'new-model' };
    if (method === 'turn/start') return { turn: { id: 'new-turn' } };
    return {};
  };
  await writeFile(path.join(stateDir, 'sessions.json'), JSON.stringify([
    { key: url, title: 'Notebook', threadId: 'old-thread', model: 'old-model', messages: originalMessages },
  ]));
  const service = new SidebarService('/unused', { stateDir, codex });
  await service.load();
  const session = await service.open({ url });
  t.after(async () => { await service.close(); await rm(stateDir, { recursive: true, force: true }); });
  return { service, session, stateDir, codex, requests };
}

test('new tabs preserve legacy chat, share the worker, and start a fresh model thread', async t => {
  const { service, session, requests } = await fixture(t);
  const oldId = service.snapshot(session).chatId;
  assert.ok(oldId);
  const worker = { close() {} }; session.worker = worker;
  session.connected = true; session.allowExecution = true;
  const next = await service.createChat(session);
  assert.notEqual(next.chatId, oldId);
  assert.equal(next.chatTabs.length, 2);
  assert.deepEqual(next.messages, []);
  assert.equal(next.threadId, null);
  assert.equal(session.worker, worker);
  assert.equal(session.connected, true);
  assert.equal(session.allowExecution, false);
  assert.equal(requests.length, 0, 'Creating a tab must not call the model');
  await service.send(session, 'New context', 'new-model');
  assert.equal(requests.filter(r => r.method === 'thread/start').length, 1);
  assert.equal(requests.some(r => r.method === 'thread/resume'), false);
  const newId = session.chatId;
  await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { status: 'completed' } } });
  const old = await service.selectChat(session, oldId);
  assert.equal(old.threadId, 'old-thread');
  assert.equal(old.model, 'old-model');
  assert.deepEqual(old.messages, originalMessages);
  const restored = await service.selectChat(session, newId);
  assert.equal(restored.messages[0].text, 'New context');
  assert.equal(restored.model, 'new-model');
});

test('active tab and all archived histories survive a bridge restart', async t => {
  const { service, session, stateDir, codex } = await fixture(t);
  const oldId = service.snapshot(session).chatId;
  const created = await service.createChat(session);
  session.messages.push({ id: 'new-message', role: 'user', text: 'New tab history' });
  await service.save(session); await service.close();
  const restored = new SidebarService('/unused', { stateDir, codex });
  t.after(() => restored.close());
  await restored.load();
  const active = await restored.open({ url });
  assert.equal(active.chatId, created.chatId);
  assert.equal(active.chatTabs.length, 2);
  assert.equal(active.messages[0].text, 'New tab history');
  assert.deepEqual((await restored.selectChat(active, oldId)).messages, originalMessages);
});

test('switching is blocked during work and unknown/foreign tabs cannot be selected', async t => {
  const { service, session } = await fixture(t);
  const oldId = service.snapshot(session).chatId;
  await service.createChat(session);
  for (const flag of ['busy', 'pendingSend', 'connecting', 'loading']) {
    session[flag] = true;
    await assert.rejects(service.selectChat(session, oldId), /chờ|Dừng|xử lý|tải|kết nối/i);
    await assert.rejects(service.createChat(session), /chờ|Dừng|xử lý|tải|kết nối/i);
    session[flag] = false;
  }
  const other = await service.open({ url: url + '-other' });
  const foreign = await service.createChat(other);
  await assert.rejects(service.selectChat(session, foreign.chatId), /chat|tab/i);
  await assert.rejects(service.selectChat(session, '../../foreign'), /chat|tab/i);
});

test('A to B to A advances the generation and rejects stale requests/events', async t => {
  const { service, session } = await fixture(t);
  const old = service.snapshot(session);
  await service.createChat(session);
  const restored = await service.selectChat(session, old.chatId);
  assert.ok(restored.chatGeneration > old.chatGeneration);
  assert.throws(() => service.checkChat(session, { chatId: old.chatId, chatGeneration: old.chatGeneration }), /thay đổi|chat/i);
  const before = structuredClone(session.messages);
  await service.onCodex({ method: 'item/agentMessage/delta', params: { threadId: old.threadId, itemId: 'stale', delta: 'Wrong chat' } });
  assert.deepEqual(session.messages, before);
});

test('an index write failure restores the outgoing active chat and preserves its archive', async t => {
  const { service, session } = await fixture(t);
  const old = service.snapshot(session);
  const write = service.store.atomicWrite.bind(service.store);
  service.store.atomicWrite = async (file, data) => {
    if (path.basename(file) === 'sessions-index.json') throw new Error('Simulated index failure');
    return write(file, data);
  };
  await assert.rejects(service.createChat(session), /index failure/);
  assert.equal(session.chatId, old.chatId);
  assert.deepEqual(session.messages, originalMessages);
  assert.equal((await service.store.read(url)).chatId, old.chatId);
  assert.deepEqual((await service.store.readChat(url, old.chatId)).messages, originalMessages);
  service.store.atomicWrite = write;
});

test('a crash after index and rollback failures still retains both chats on restart', async t => {
  const { service, session, stateDir, codex } = await fixture(t);
  const oldId = service.snapshot(session).chatId;
  const write = service.store.atomicWrite.bind(service.store);
  let activeWrites = 0;
  service.store.atomicWrite = async (file, data) => {
    if (path.basename(file) === 'sessions-index.json') throw new Error('Index unavailable');
    if (file === service.store.file(url) && ++activeWrites > 1) throw new Error('Rollback unavailable');
    return write(file, data);
  };
  await assert.rejects(service.createChat(session));
  // Simulate process loss without flushing the old in-memory active state.
  service.loaded = false; await service.close();
  const restored = new SidebarService('/unused', { stateDir, codex });
  t.after(() => restored.close()); await restored.load();
  const recovered = await restored.open({ url });
  assert.equal(recovered.chatTabs.length, 2);
  assert.notEqual(recovered.chatId, oldId);
  assert.deepEqual((await restored.selectChat(recovered, oldId)).messages, originalMessages);
});

test('concurrent sidebars cannot overlap a tab transaction; close and targeted save wait for it', async t => {
  const { service, session } = await fixture(t);
  const gate = deferred(), entered = deferred();
  const commit = service.store.commitChat?.bind(service.store);
  assert.ok(commit, 'Chat commits must use a bounded store transaction');
  service.store.commitChat = async (...args) => { entered.resolve(); await gate.promise; return commit(...args); };
  const first = service.createChat(session);
  await entered.promise;
  assert.equal(service.pinned(session), true);
  await assert.rejects(service.createChat(session), /chờ|đổi|xử lý/i);
  const save = service.save(session), closing = service.close();
  gate.resolve();
  const created = await first;
  await Promise.all([save, closing]);
  assert.equal((await service.store.read(url)).chatId, created.chatId);
  assert.equal(session.chatTabs.length, 2);
});

test('saving the active chat never rewrites inactive chat archives', async t => {
  const { service, session } = await fixture(t);
  await service.createChat(session);
  const written = [];
  const write = service.store.atomicWrite.bind(service.store);
  service.store.atomicWrite = async (file, data) => { written.push(file); return write(file, data); };
  session.messages.push({ id: 'active-only', role: 'user', text: 'Only active history changes' });
  await service.save(session);
  assert.deepEqual(written, [service.store.file(url)]);
});

test('interrupting the model cannot switch chats while an old notebook tool is still running', async t => {
  const { service, session, codex } = await fixture(t);
  const gate = deferred(), started = deferred();
  codex.rpc = { reply() {} };
  const worker = new EventEmitter(); worker.start = async () => {}; worker.close = () => {};
  worker.request = async method => {
    if (method === 'tools/list') return { tools: [{ name: 'get_cells' }] };
    started.resolve(); return gate.promise;
  };
  session.worker = worker; session.resumed = true; session.busy = true; session.turnId = 'old-turn';
  const pending = service.onCodex({ id: 99, method: 'item/tool/call', params: {
    threadId: session.threadId, turnId: 'old-turn', tool: 'colab_call_tool', arguments: { name: 'get_cells', arguments: {} },
  } });
  await started.promise;
  await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { id: 'old-turn', status: 'interrupted' } } });
  assert.equal(session.busy, false);
  try { await assert.rejects(service.createChat(session), /công cụ|tác vụ|Chờ/i); }
  finally { gate.resolve({ content: [{ type: 'text', text: 'Finished read' }] }); await pending; }
  assert.equal(session.pendingTools, 0);
  assert.equal((await service.createChat(session)).chatTabs.length, 2);
});
