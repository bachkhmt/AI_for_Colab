import test from 'node:test';
import { readStored } from './helpers/storage.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';

function fixture(options = {}) {
  const codex = new EventEmitter();
  codex.rpc = { reply() {} };
  codex.close = () => {};
  const worker = new EventEmitter();
  worker.start = async () => {};
  worker.close = () => {};
  worker.request = async method => method === 'tools/list' ? { tools: [{ name: 'get_cells' }] } : { content: [] };
  const service = new SidebarService('/unused', { codex, workerFactory: () => worker, ...options });
  const session = service.bind({ url: 'https://colab.research.google.com/drive/activity' });
  session.threadId = 'thread-a';
  const events = [];
  service.on('event', event => events.push(event));
  const notify = (method, params = {}) => service.onCodex({ method, params: {
    threadId: session.threadId, turnId: 'turn-a', ...params,
  } });
  return { service, session, worker, events, notify };
}

test('tool work appears before completion and updates the same entry without copying notebook content', async t => {
  const { service, session, worker, notify, events } = fixture();
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  worker.request = async method => method === 'tools/list' ? { tools: [{ name: 'get_cells' }] } : result;
  const running = service.onCodex({ id: 7, method: 'item/tool/call', params: {
    threadId: session.threadId, turnId: 'turn-a', tool: 'colab_call_tool',
    arguments: JSON.stringify({ name: 'get_cells', arguments: { cellIndexStart: 0, cellIndexEnd: 9, source: 'SECRET_SOURCE' } }),
  } });
  await new Promise(resolve => setImmediate(resolve));
  const group = session.messages.find(message => message.role === 'activity');
  assert.ok(group);
  assert.equal(group.entries[0].status, 'running');
  assert.match(group.entries[0].label, /Đọc/);
  assert.ok(events.some(event => event.type === 'work' && event.message.id === group.id));
  finish({ content: [{ type: 'text', text: 'SECRET_OUTPUT' }] });
  await running;
  assert.equal(group.entries.length, 1);
  assert.equal(group.entries[0].status, 'completed');
  assert.ok(group.entries[0].durationMs >= 0);
  assert.doesNotMatch(JSON.stringify(group), /SECRET_SOURCE|SECRET_OUTPUT/);
});

test('failed tools remain failed when the turn ends, while successful work keeps its duration', async t => {
  const { service, session, worker, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  worker.request = async method => {
    if (method === 'tools/list') return { tools: [{ name: 'get_cells' }] };
    throw new Error('Invalid cell index');
  };
  await service.onCodex({ id: 1, method: 'item/tool/call', params: {
    threadId: session.threadId, tool: 'colab_call_tool', arguments: { name: 'get_cells', arguments: {} },
  } });
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'completed' } });
  const group = session.messages.find(message => message.role === 'activity');
  assert.equal(group.status, 'completed');
  assert.equal(group.entries[0].status, 'failed');
  assert.match(group.entries[0].error, /Invalid cell/);
  assert.ok(group.endedAt >= group.startedAt);
});

test('public item events are deduplicated and interrupted turns never mark running work successful', async t => {
  const { service, session, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  const item = { type: 'webSearch', id: 'search-1', query: 'Colab documentation' };
  await notify('item/started', { item });
  await notify('item/started', { item });
  await notify('item/reasoning/textDelta', { itemId: 'reasoning', delta: 'PRIVATE_REASONING' });
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'interrupted' } });
  const group = session.messages.find(message => message.role === 'activity');
  assert.equal(group.entries.length, 1);
  assert.equal(group.status, 'interrupted');
  assert.equal(group.entries[0].status, 'interrupted');
  assert.doesNotMatch(JSON.stringify(session.messages), /PRIVATE_REASONING/);
});

test('old turns and unrelated notebooks cannot alter the current work group', async t => {
  const { service, session, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  await notify('item/started', { item: { id: 'first', type: 'webSearch', query: 'first' } });
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'completed' } });
  await notify('turn/started', { turn: { id: 'turn-b' } });
  await notify('item/started', { turnId: 'turn-b', item: { id: 'second', type: 'webSearch', query: 'second' } });
  const current = session.messages.filter(message => message.role === 'activity').at(-1);
  await notify('item/completed', { turnId: 'turn-a', item: { id: 'first', type: 'webSearch', query: 'late' } });
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'completed' } });
  await service.onCodex({ method: 'item/started', params: { threadId: 'other', turnId: 'turn-b',
    item: { id: 'foreign', type: 'webSearch', query: 'foreign' } } });
  assert.equal(current.entries.length, 1);
  assert.equal(current.entries[0].status, 'running');
  assert.equal(current.status, 'running');
  assert.doesNotMatch(JSON.stringify(current), /late|foreign/);
});

test('declined command items are not reported as successfully executed', async t => {
  const { service, session, notify } = fixture();
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  const item = { type: 'commandExecution', id: 'command', command: 'python script.py' };
  await notify('item/started', { item });
  await notify('item/completed', { item: { ...item, status: 'declined', exitCode: null } });
  const group = session.messages.find(message => message.role === 'activity');
  assert.equal(group.entries[0].status, 'failed');
  assert.match(group.entries[0].error, /từ chối/);
});

test('dynamic-tool lifecycle notifications do not duplicate bridge tool calls', async t => {
  const { service, session, notify } = fixture();
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  const item = { type: 'dynamicToolCall', id: 'tool', tool: 'colab_list_tools' };
  await notify('item/started', { item });
  await service.onCodex({ id: 1, method: 'item/tool/call', params: {
    threadId: session.threadId, turnId: 'turn-a', tool: 'colab_list_tools', arguments: {},
  } });
  await notify('item/completed', { item: { ...item, status: 'completed', success: true } });
  assert.equal(session.messages.filter(message => message.role === 'activity').length, 1);
  assert.equal(session.messages[0].entries.length, 1);
  assert.equal(session.messages[0].entries[0].status, 'completed');
});

test('each work group retains at most 100 bounded activity entries', async t => {
  const { service, session, notify } = fixture();
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  for (let index = 0; index < 110; index++) {
    const item = { type: 'webSearch', id: String(index), query: 'q'.repeat(500) };
    await notify('item/started', { item });
    await notify('item/completed', { item });
  }
  const group = session.messages[0];
  assert.equal(group.entries.length, 100);
  assert.equal(group.omittedCount, 10);
  assert.ok(group.entries.every(entry => entry.detail.length <= 240));
});

test('activity history persists and interrupted recovery is honest after restarting the bridge', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-activity-test-'));
  const { service, session, notify } = fixture({ stateDir: directory });
  try {
    await service.load();
    await notify('turn/started', { turn: { id: 'turn-a' } });
    await notify('item/started', { item: { type: 'webSearch', id: 'search', query: 'query' } });
    await service.close();
    const stored = await readStored(directory);
    assert.equal(stored[0].messages[0].role, 'activity');
    const restored = fixture({ stateDir: directory }).service;
    try {
      await restored.load();
      const group = (await restored.open({ url: session.key })).messages[0];
      assert.equal(group.status, 'interrupted');
      assert.equal(group.entries[0].status, 'interrupted');
    } finally { await restored.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

const web = id => ({ item: { type: 'webSearch', id, query: id } });
const outline = session => session.messages.map(message => message.role === 'activity' ? message.entries.map(entry => entry.id.replace('item:', '')) : message.text);

test('work and answers keep the order they happened in, live and after a snapshot', async t => {
  const { service, session, notify, events } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  await notify('item/agentMessage/delta', { itemId: 'intro', delta: 'First ' });
  await notify('item/agentMessage/delta', { itemId: 'intro', delta: 'look' });
  for (const id of ['one', 'two']) { await notify('item/started', web(id)); await notify('item/completed', web(id)); }
  await notify('item/agentMessage/delta', { itemId: 'middle', delta: 'Next' });
  await notify('item/completed', { item: { type: 'agentMessage', id: 'middle', text: 'Next' } });
  await notify('item/started', web('three'));
  assert.deepEqual(outline(session), ['First look', ['one', 'two'], 'Next', ['three']]);
  const [first, second] = session.messages.filter(message => message.role === 'activity');
  assert.equal(first.status, 'completed'); assert.ok(first.endedAt >= first.startedAt); assert.equal(second.status, 'running');
  await notify('item/completed', web('three'));
  await notify('item/completed', { item: { type: 'agentMessage', id: 'end', text: 'Done' } });
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'completed' } });
  assert.deepEqual(outline(session), ['First look', ['one', 'two'], 'Next', ['three'], 'Done']);
  assert.ok(session.messages.every(message => message.role !== 'activity' || message.status === 'completed'));
  // A client that only follows events, as the sidebar does, sees the same order.
  const seen = []; for (const event of events) { const id = event.type === 'delta' ? event.id : event.type === 'work' ? event.message.id : null; if (id && !seen.includes(id)) seen.push(id); }
  assert.deepEqual(seen, session.messages.slice(0, 4).map(message => message.id));
});

test('a tool that outlasts the start of an answer finishes in its own group', async t => {
  const { service, session, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  await notify('item/started', web('slow'));
  await notify('item/agentMessage/delta', { itemId: 'text', delta: 'Meanwhile' });
  await notify('item/started', web('later'));
  await notify('item/completed', web('slow'));
  const [slow, later] = session.messages.filter(message => message.role === 'activity');
  assert.deepEqual(outline(session), [['slow'], 'Meanwhile', ['later']]);
  assert.equal(slow.status, 'completed'); assert.equal(slow.entries[0].status, 'completed'); assert.equal(later.status, 'running');
  await notify('item/started', web('stuck'));
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'interrupted' } });
  assert.equal(slow.status, 'completed'); assert.equal(later.status, 'interrupted');
});

test('stopping a turn closes every group that still has a running tool', async t => {
  const { service, session, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  await notify('item/started', web('one'));
  await notify('item/agentMessage/delta', { itemId: 'text', delta: 'Text' });
  await notify('item/started', web('two'));
  await notify('turn/completed', { turn: { id: 'turn-a', status: 'interrupted' } });
  assert.deepEqual(session.messages.filter(message => message.role === 'activity').map(group => [group.status, group.entries[0].status]),
    [['interrupted', 'interrupted'], ['interrupted', 'interrupted']]);
});

test('line breaks between two tools do not create an empty answer or split the work group', async t => {
  const { service, session, notify } = fixture();
  service.save = async () => {};
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  await notify('item/started', web('one')); await notify('item/completed', web('one'));
  await notify('item/agentMessage/delta', { itemId: 'blank', delta: '\n\n' });
  await notify('item/completed', { item: { type: 'agentMessage', id: 'blank', text: '\n\n' } });
  await notify('item/started', web('two'));
  assert.deepEqual(outline(session), [['one', 'two']]);
});

test('Stop holds back a notebook tool that is still waiting for its turn in the queue', async t => {
  const { service, session, worker, notify } = fixture();
  service.save = async () => {};
  service.codex.request = async () => ({});
  t.after(() => service.close());
  await notify('turn/started', { turn: { id: 'turn-a' } });
  const dispatched = []; let release;
  const first = new Promise(resolve => { release = resolve; });
  let chain = Promise.resolve();
  worker.request = async (method, params, { beforeDispatch } = {}) => {
    if (method === 'tools/list') return { tools: [{ name: 'get_cells' }, { name: 'update_cell' }] };
    const run = chain.then(async () => { beforeDispatch?.(); dispatched.push(params.name); if (params.name === 'get_cells') await first; return { content: [] }; });
    chain = run.catch(() => {}); return run;
  };
  const call = (id, name) => service.onCodex({ id, method: 'item/tool/call', params: { threadId: session.threadId, turnId: 'turn-a', tool: 'colab_call_tool', arguments: { name, arguments: {} } } });
  const running = [call(1, 'get_cells'), call(2, 'update_cell')];
  await new Promise(resolve => setTimeout(resolve, 20)); assert.deepEqual(dispatched, ['get_cells']);
  await service.interrupt(session); release(); await Promise.all(running);
  assert.deepEqual(dispatched, ['get_cells'], 'The provider has not confirmed Stop yet, but the edit must not run');
});
