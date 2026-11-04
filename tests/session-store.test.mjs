import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../bridge/session-store.mjs';
import { SidebarService } from '../bridge/runtime.mjs';
import { EventEmitter } from 'node:events';

const key = index => `https://colab.research.google.com/drive/cache-${index}`;
const entry = index => ({ key: key(index), title: `Notebook ${index}`, threadId: `thread-${index}`,
  model: 'fixture', effort: 'high', messages: [{ id: `message-${index}`, role: 'assistant', text: 'Retained code' }] });
async function directory(t) {
  const result = await mkdtemp(path.join(os.tmpdir(), 'colab-store-test-'));
  t.after(() => rm(result, { recursive: true, force: true }));
  return result;
}
function serviceAt(stateDir, options = {}) {
  const codex = new EventEmitter(); codex.close = () => {};
  return new SidebarService('/unused', { stateDir, codex, ...options });
}

test('migration preserves its legacy backup and retries after an interrupted index commit', async t => {
  const root = await directory(t);
  const legacy = JSON.stringify([entry(0), entry(1)]);
  await writeFile(path.join(root, 'sessions.json'), legacy);
  const interrupted = new SessionStore(root);
  const atomicWrite = interrupted.atomicWrite.bind(interrupted);
  interrupted.atomicWrite = async (file, data) => {
    if (path.basename(file) === 'sessions-index.json') throw new Error('Injected index commit failure');
    return atomicWrite(file, data);
  };
  await assert.rejects(interrupted.load(), /Injected/);
  assert.equal((await readdir(path.join(root, 'sessions'))).length, 2);
  assert.equal(await readFile(path.join(root, 'sessions.json'), 'utf8'), legacy);
  const store = new SessionStore(root);
  const metadata = await store.load();
  assert.equal(metadata.length, 2);
  assert.equal(metadata[0].messages, undefined);
  assert.deepEqual(await store.read(key(0)), entry(0));
  assert.equal(await readFile(path.join(root, 'sessions.json'), 'utf8'), legacy);
  const reopened = new SessionStore(root);
  assert.equal((await reopened.load()).length, 2);
  assert.deepEqual(await reopened.read(key(1)), entry(1));
});

test('saving one notebook never rewrites other histories and unchanged saves write nothing', async t => {
  const root = await directory(t);
  const store = new SessionStore(root);
  await store.load();
  await store.write([entry(0), entry(1)]);
  const writes = [];
  const original = store.atomicWrite.bind(store);
  store.atomicWrite = async (file, data) => { writes.push(file); await original(file, data); };
  await store.write([entry(0)]);
  assert.equal(writes.length, 0);
  const changed = entry(0); changed.messages[0].text = 'Updated';
  await store.write([changed]);
  assert.equal(writes.length, 1);
  assert.equal(path.dirname(writes[0]), path.join(root, 'sessions'));
  assert.deepEqual(await store.read(key(1)), entry(1));
  assert.equal((await readdir(path.join(root, 'sessions'))).length, 2);
});

test('lazy histories are coalesced, bounded by LRU, and protected while viewed, busy or dirty', async t => {
  const root = await directory(t);
  const store = new SessionStore(root); await store.load();
  await store.write(Array.from({ length: 12 }, (_, index) => entry(index)));
  const service = serviceAt(root, { idleHistoryLimit: 3 });
  t.after(() => service.close());
  await service.load();
  assert.equal([...service.sessions.values()].filter(item => item.messages).length, 0);
  const owner = {};
  const viewed = await service.open({ url: key(0) }, owner);
  const busy = await service.open({ url: key(1) }); busy.busy = true;
  const dirty = await service.open({ url: key(2) });
  dirty.messages[0].text = 'Unsaved'; service.markDirty(dirty);
  for (let index = 3; index < 12; index++) await service.open({ url: key(index) });
  assert.ok(viewed.messages); assert.ok(busy.messages); assert.ok(dirty.messages);
  assert.equal([...service.sessions.values()].filter(item => item.messages && !service.pinned(item)).length, 3);
  const evicted = service.sessions.get(key(3)); assert.equal(evicted.messages, undefined);
  let reads = 0;
  const original = service.store.read.bind(service.store);
  service.store.read = async value => { reads++; return original(value); };
  const [one, two] = await Promise.all([service.open({ url: key(3) }), service.open({ url: key(3) })]);
  assert.equal(one, two); assert.equal(reads, 1);
  assert.equal(one.messages[0].text, 'Retained code');
  service.detach(viewed, owner); busy.busy = false;
  await service.save(dirty);
  service.evictIdle();
  assert.equal([...service.sessions.values()].filter(item => item.messages).length, 3);
  const restarted = serviceAt(root); await restarted.load();
  assert.equal((await restarted.open({ url: key(2) })).messages[0].text, 'Unsaved');
  await restarted.close();
});

test('a rename during lazy loading survives another notebook save and writing histories stay pinned', async t => {
  const root = await directory(t);
  const store = new SessionStore(root); await store.load(); await store.write([entry(0), entry(1)]);
  const service = serviceAt(root, { idleHistoryLimit: 1 }); t.after(() => service.close());
  await service.load();
  const zero = service.bind({ url: key(0), title: 'Renamed during load' });
  const one = await service.open({ url: key(1) });
  one.messages[0].text = 'New text';
  let release, started;
  const writing = new Promise(resolve => { started = resolve; });
  const write = service.store.write.bind(service.store);
  service.store.write = async entries => {
    started(); await new Promise(resolve => { release = resolve; });
    return write(entries);
  };
  const pending = service.save(one); await writing;
  service.evictIdle(); assert.ok(one.messages, 'pending disk write must remain pinned');
  release(); await pending; service.store.write = write;
  assert.ok(service.dirtySessions.has(zero.key), 'unloaded metadata was not silently discarded');
  await service.open({ url: key(0) });
  const reopened = new SessionStore(root); await reopened.load();
  assert.equal((await reopened.read(key(0))).title, 'Renamed during load');
  assert.equal((await reopened.read(key(1))).messages[0].text, 'New text');
});

test('an interrupted notebook-file replacement preserves the previous complete history and retries', async t => {
  const root = await directory(t);
  const store = new SessionStore(root); await store.load(); await store.write([entry(0)]);
  const write = store.atomicWrite.bind(store);
  store.atomicWrite = async (file, data) => {
    await writeFile(file + '.tmp', data.slice(0, 8));
    throw new Error('Interrupted file replacement');
  };
  const changed = entry(0); changed.messages[0].text = 'Durable update';
  await assert.rejects(store.write([changed]), /Interrupted/);
  const reopened = new SessionStore(root); await reopened.load();
  assert.deepEqual(await reopened.read(key(0)), entry(0));
  store.atomicWrite = write; await store.write([changed]);
  assert.deepEqual(await reopened.read(key(0)), changed);
});

test('a fast completed turn stays loaded until its outstanding send request finishes', async t => {
  const root = await directory(t);
  const service = serviceAt(root, { idleHistoryLimit: 1 }); t.after(() => service.close());
  await service.load(); const target = await service.open({ url: key(0) });
  let finish, requested;
  let publishedThread;
  service.on('event', event => { if (event.type === 'state') publishedThread = event.session.threadId; });
  const started = new Promise(resolve => { requested = resolve; });
  service.codex.request = async method => {
    if (method === 'thread/start') return { thread: { id: 'fast-thread' } };
    if (method === 'turn/start') {
      assert.equal(publishedThread, 'fast-thread', 'client learns its thread ID before activity starts');
      requested(); return new Promise(resolve => { finish = resolve; });
    }
    throw new Error('Unexpected method ' + method);
  };
  const send = service.send(target, 'Hello'); await started;
  await service.onCodex({ method: 'turn/completed', params: { threadId: 'fast-thread', turn: { id: 'fast', status: 'completed' } } });
  for (let index = 1; index < 8; index++) await service.open({ url: key(index) });
  assert.equal(target.busy, false); assert.ok(target.messages, 'send is still awaiting its RPC result');
  finish({ turn: { id: 'fast' } });
  assert.deepEqual(await send, { turnId: 'fast' });
  assert.equal(target.pendingSend, false);
});
