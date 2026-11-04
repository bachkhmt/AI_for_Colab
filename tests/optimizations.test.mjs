import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { attachmentInput } from '../bridge/attachments.mjs';

const url = 'https://colab.research.google.com/drive/optimizations';
const messages = count => Array.from({ length: count }, (_, index) => ({
  id: String(index), role: index % 2 ? 'assistant' : 'user', text: 'Message ' + index,
}));

function fixture(options = {}) {
  const codex = new EventEmitter();
  codex.rpc = { reply() {} };
  codex.close = () => {};
  const worker = new EventEmitter();
  worker.start = async () => {};
  worker.close = () => { worker.closed = true; };
  worker.request = async (method, params, hooks = {}) => {
    hooks.beforeDispatch?.();
    return method === 'tools/list' ? { tools: [{ name: 'get_cells' }] } : { content: [] };
  };
  const service = new SidebarService('/unused', { codex, workerFactory: () => worker, ...options });
  const session = service.bind({ url });
  session.threadId = 'test-thread';
  return { service, session, worker };
}

async function temporaryState(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-optimization-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('tool timings report seconds on success and failure', async t => {
  const { service, session, worker } = fixture();
  t.after(() => service.close());
  const events = [];
  service.on('event', event => events.push(event));
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  worker.request = async () => { now = 2250; return { tools: [{ name: 'get_cells' }] }; };
  await service.onCodex({ id: 1, method: 'item/tool/call', params: {
    threadId: session.threadId, tool: 'colab_list_tools',
  } });
  assert.match(events.filter(event => event.type === 'activity').at(-1).message, /1\.3 giây$/);
  now = 3000;
  worker.request = async () => { now = 4250; throw new Error('Invalid input'); };
  session.toolCache = null;
  await service.onCodex({ id: 2, method: 'item/tool/call', params: {
    threadId: session.threadId, tool: 'colab_list_tools',
  } });
  assert.match(events.filter(event => event.type === 'activity').at(-1).message, /1\.3 giây · có lỗi$/);
});

test('notebook previews preserve later code and omit outputs, metadata and embedded media', async () => {
  const notebook = {
    nbformat: 4, metadata: { secret: 'METADATA_SENTINEL' },
    cells: [
      { cell_type: 'markdown', source: ['# Analysis\n', 'Intro'], attachments: { image: 'MEDIA_SENTINEL' } },
      { cell_type: 'code', source: ['print("data")'], outputs: [{ text: 'OUTPUT_SENTINEL'.repeat(4000) }] },
      { cell_type: 'code', source: 'IMPORTANT_LATER_CODE = 42', outputs: [] },
    ],
  };
  const [input] = await attachmentInput([{ name: 'study.ipynb', kind: 'text', bytes: Buffer.from(JSON.stringify(notebook)) }]);
  const preview = JSON.parse(input.text.slice(input.text.indexOf('\n') + 1));
  assert.ok(preview.text.includes('IMPORTANT_LATER_CODE'));
  assert.ok(preview.text.includes('# Analysis'));
  assert.doesNotMatch(preview.text, /OUTPUT_SENTINEL|METADATA_SENTINEL|MEDIA_SENTINEL/);
  assert.equal(preview.cellCount, 3);
  assert.equal(preview.truncated, false);
});

test('notebook previews have a total budget and a per-cell budget', async () => {
  const notebook = { nbformat: 4, cells: [
    { cell_type: 'code', source: ['x'.repeat(25000)] },
    ...Array.from({ length: 80 }, (_, index) => ({ cell_type: 'code', source: 'cell_' + index + '=' + 'y'.repeat(1000) })),
  ] };
  const [input] = await attachmentInput([{ name: 'large.ipynb', kind: 'text', bytes: Buffer.from(JSON.stringify(notebook)) }]);
  const preview = JSON.parse(input.text.slice(input.text.indexOf('\n') + 1));
  assert.ok(preview.text.length <= 12000);
  assert.ok(preview.text.includes('cell_0='));
  assert.equal(preview.truncated, true);
  await assert.rejects(attachmentInput([{ name: 'broken.ipynb', kind: 'text', bytes: Buffer.from('not JSON') }]), /broken.ipynb/);
  const [plain] = await attachmentInput([{ name: 'plain.json', kind: 'text', bytes: Buffer.from('{"cells":"plain JSON"}') }]);
  assert.ok(plain.text.includes('plain JSON'));
});

test('legacy history is bounded in memory and paginated without overlap', async t => {
  const stateDir = await temporaryState(t);
  await mkdir(path.join(stateDir, 'workspace'));
  await writeFile(path.join(stateDir, 'sessions.json'), JSON.stringify([
    { key: url, title: 'Legacy', messages: messages(1000), model: 'old-model', effort: 'high' },
  ]));
  const { service } = fixture({ stateDir });
  t.after(() => service.close());
  await service.load();
  const session = service.sessions.get(url);
  assert.equal(session.messages.length, 300);
  const first = service.snapshot(session);
  assert.equal(first.messages.length, 50);
  assert.equal(first.messages[0].id, '950');
  assert.equal(first.hasMore, true);
  const older = service.history(session, { before: first.messages[0].id });
  assert.equal(older.messages.length, 50);
  assert.equal(older.messages[0].id, '900');
  assert.equal(older.messages.at(-1).id, '949');
  assert.equal(older.hasMore, true);
  assert.throws(() => service.history(session, { before: 'missing' }), /lịch sử|history/i);
  assert.throws(() => service.history(session, { before: '950', limit: -1 }));
  assert.equal(service.snapshot(session).model, 'old-model');
  assert.equal(service.snapshot(session).effort, 'high');
});

test('incoming messages respect the existing 300-message retention and remain recoverable on disk', async t => {
  const stateDir = await temporaryState(t);
  const { service, session } = fixture({ stateDir });
  t.after(() => service.close());
  await service.load();
  session.messages = messages(300);
  await service.onCodex({ method: 'item/agentMessage/delta', params: {
    threadId: session.threadId, itemId: 'new', delta: 'Latest response',
  } });
  assert.equal(session.messages.length, 300);
  assert.equal(session.messages[0].id, '1');
  await service.onCodex({ method: 'turn/completed', params: {
    threadId: session.threadId, turn: { status: 'completed' },
  } });
  const stored = JSON.parse(await readFile(path.join(stateDir, 'sessions.json'), 'utf8'));
  assert.equal(stored[0].messages.at(-1).text, 'Latest response');
  assert.equal(stored[0].messages.length, 300);
});

test('overlapping saves coalesce and preserve the latest data from every notebook', async t => {
  const stateDir = await temporaryState(t);
  const { service, session } = fixture({ stateDir });
  t.after(() => service.close());
  await service.load();
  session.messages = messages(1);
  const first = service.save();
  session.messages.push({ id: 'latest', role: 'user', text: 'latest edit' });
  const second = service.save();
  assert.equal(first, second);
  const other = service.bind({ url: url + '-other' });
  other.messages = messages(2);
  await Promise.all([first, second, service.save()]);
  const stored = JSON.parse(await readFile(path.join(stateDir, 'sessions.json'), 'utf8'));
  assert.equal(stored.find(entry => entry.key === url).messages.at(-1).text, 'latest edit');
  assert.equal(stored.find(entry => entry.key === other.key).messages.length, 2);
});

test('failed saves can be retried without leaving a permanently rejected queue', async t => {
  const stateDir = await temporaryState(t);
  const blocked = path.join(stateDir, 'blocked');
  await writeFile(blocked, 'not a directory');
  const { service, session } = fixture({ stateDir: blocked });
  t.after(() => service.close());
  session.messages = messages(1);
  await assert.rejects(service.save());
  service.stateDir = stateDir;
  await service.save();
  assert.equal(JSON.parse(await readFile(path.join(stateDir, 'sessions.json'), 'utf8'))[0].messages.length, 1);
});

test('a save requested during a disk write is included before its promise resolves', async t => {
  const stateDir = await temporaryState(t);
  const { service, session } = fixture({ stateDir });
  t.after(() => service.close());
  await service.load();
  session.messages = messages(1);
  const pending = service.save();
  await new Promise(resolve => setImmediate(resolve));
  session.messages.push({ id: 'during-write', role: 'user', text: 'durable' });
  await service.save();
  await pending;
  const stored = JSON.parse(await readFile(path.join(stateDir, 'sessions.json'), 'utf8'));
  assert.equal(stored[0].messages.at(-1).id, 'during-write');
});

test('orderly shutdown flushes an unfinished streamed response', async t => {
  const stateDir = await temporaryState(t);
  const { service, session } = fixture({ stateDir });
  await service.load();
  await service.onCodex({ method: 'item/agentMessage/delta', params: {
    threadId: session.threadId, itemId: 'streamed', delta: 'Partial response',
  } });
  await service.close();
  const stored = JSON.parse(await readFile(path.join(stateDir, 'sessions.json'), 'utf8'));
  assert.equal(stored[0].messages.at(-1).text, 'Partial response');
});

test('status is compact, respects the discovery cache, and still discovers a lost connection', async t => {
  const { service, session, worker } = fixture();
  t.after(() => service.close());
  let calls = 0;
  worker.request = async () => { calls++; return { tools: [{ name: 'get_cells' }] }; };
  session.messages = messages(100);
  await service.listTools(session);
  const status = await service.status(session);
  assert.equal(calls, 1);
  assert.equal(status.messages, undefined);
  assert.equal(status.connected, true);
  session.toolCache.expiresAt = 0;
  worker.request = async () => { calls++; return { tools: [] }; };
  assert.equal((await service.status(session)).connected, false);
  assert.equal(calls, 2);
});

test('a connection deadline closes a stalled startup and rejects its late result', { timeout: 1000 }, async t => {
  const { service, session, worker } = fixture({ connectionTimeoutMs: 25 });
  t.after(() => service.close());
  let finishStartup;
  worker.start = () => new Promise(resolve => { finishStartup = resolve; });
  let dispatched = 0;
  worker.request = async () => { dispatched++; return { tools: [{ name: 'get_cells' }] }; };
  await assert.rejects(service.connect(session, () => {}, {}), /Kết nối notebook|thời gian/i);
  assert.equal(worker.closed, true);
  assert.equal(session.connected, false);
  assert.equal(session.connecting, false);
  worker.closed = false;
  worker.start = async () => {};
  await service.connect(session, () => {}, {});
  const callsAfterReconnect = dispatched;
  finishStartup();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dispatched, callsAfterReconnect);
  assert.equal(session.connected, true);
});
