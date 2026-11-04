import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { OpenCodeRuntime, openCodeParts } from '../bridge/opencode-runtime.mjs';

const url = 'https://colab.research.google.com/drive/provider-test';
const helper = fileURLToPath(new URL('./helpers/fake-opencode-server.mjs', import.meta.url));
async function fixture(t) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-provider-test-'));
  const codex = new EventEmitter(); codex.close = () => {};
  const requests = [];
  codex.request = async (method, params) => {
    requests.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'codex-thread' }, model: 'codex-model' };
    if (method === 'turn/start') return { turn: { id: 'codex-turn' } };
    if (method === 'model/list') return { data: [{ model: 'codex-model' }] };
    if (method === 'account/read') return { account: { type: 'chatgpt' } };
    return {};
  };
  const calls = [], runtimes = [];
  const worker = new EventEmitter(); worker.close = () => {}; worker.start = async () => worker;
  worker.request = async (method, params, { beforeDispatch } = {}) => {
    beforeDispatch?.();
    if (method === 'tools/list') return { tools: ['list_cells', 'execute_cell'].map(name => ({ name, inputSchema: { type: 'object' } })) };
    calls.push(params); return { content: [{ type: 'text', text: 'Cell 0: print(42)' }] };
  };
  const service = new SidebarService('/unused', { stateDir, codex, workerFactory: () => worker,
    openCodeFactory: (cwd, options) => {
      const runtime = new OpenCodeRuntime(cwd, { ...options, command: async () => ({ command: process.execPath, args: [helper] }) });
      runtimes.push(runtime); return runtime;
    } });
  await service.load();
  const session = await service.open({ url });
  t.after(async () => { await service.close(); await new Promise(r => setTimeout(r, 80)); await rm(stateDir, { recursive: true, force: true }); });
  return { service, session, requests, runtimes, calls, stateDir, codex };
}
const settled = async service => { await new Promise(r => setImmediate(r)); await service.saveChain; };

test('Codex stays the default and never starts OpenCode until selected', async t => {
  const { service, session, runtimes, requests } = await fixture(t);
  assert.equal(service.snapshot(session).provider, 'codex');
  await service.models(); await service.account();
  await service.send(session, 'hello');
  assert.equal(runtimes.length, 0);
  assert.equal(requests.some(r => r.method === 'turn/start'), true);
  await assert.rejects(service.selectProvider(session, 'opencode'), /Dừng/);
});

test('switching providers archives the previous chat and restores provider/model/history after restart', async t => {
  const { service, session, stateDir, codex, runtimes } = await fixture(t);
  await service.send(session, 'Codex history');
  await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { id: session.turnId, status: 'completed' } } });
  const codexId = session.chatId;
  await service.selectProvider(session, 'opencode');
  assert.equal(session.provider, 'opencode'); assert.equal(session.model, null);
  assert.equal(session.chatTabs.length, 2); assert.deepEqual(session.messages, []);
  assert.equal(runtimes.length, 0, 'Selecting a provider does not run a model');
  await service.send(session, 'hello', 'fixture/model', [], 'high');
  const runtime = service.runtime(session);
  await runtime.turnTask; await settled(service);
  const openCodeId = session.chatId;
  assert.equal(session.messages.filter(m => m.role === 'assistant').at(-1).text, 'Hello from OpenCode');
  await service.selectChat(session, codexId);
  assert.equal(service.provider(session), 'codex'); assert.equal(session.threadId, 'codex-thread');
  assert.equal(session.messages[0].text, 'Codex history'); assert.equal(runtime.closed, true);
  await service.selectChat(session, openCodeId);
  assert.equal(session.provider, 'opencode'); assert.equal(session.model, 'fixture/model'); assert.equal(session.effort, 'high');
  await service.close();
  const restored = new SidebarService('/unused', { stateDir, codex }); t.after(() => restored.close());
  await restored.load(); const loaded = await restored.open({ url });
  assert.equal(loaded.provider, 'opencode'); assert.equal(loaded.threadId, session.threadId);
  assert.equal((await restored.selectChat(loaded, codexId)).provider, 'codex');
});

test('OpenCode models only include connected providers and do not depend on Codex login', async t => {
  const { service, requests } = await fixture(t);
  const models = await service.models('opencode');
  assert.deepEqual(models.map(m => m.model), ['fixture/model']);
  assert.deepEqual(models[0].supportedReasoningEfforts.map(e => e.reasoningEffort), ['low', 'high']);
  assert.equal((await service.account('opencode')).loggedIn, true);
  assert.equal(requests.length, 0);
  await assert.rejects(service.models('unknown'), /không được hỗ trợ/);
});

test('OpenCode streams without echoing the user, uses the shared notebook policy and respects execution denial', async t => {
  const { service, session, calls } = await fixture(t);
  await service.selectProvider(session, 'opencode');
  const events = []; service.on('event', event => events.push(event));
  await service.send(session, 'read', 'fixture/model');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(session.busy, false); assert.equal(session.messages.filter(m => m.role === 'assistant').length, 1);
  assert.equal(session.messages.find(m => m.role === 'assistant').text, 'Cell 0: print(42)');
  assert.deepEqual(calls.map(call => call.name), ['list_cells']);
  assert.equal(events.filter(e => e.type === 'delta').length, 2);
  assert.equal(session.messages.find(m => m.role === 'activity').entries.length, 2);
  await service.send(session, 'execute', 'fixture/model');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(calls.length, 1, 'Denied execution never reaches the worker');
  assert.match(session.messages.find(m => m.id === 'answer').text, /Execution is disabled/);
  session.allowExecution = true;
  await service.send(session, 'execute', 'fixture/model');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(calls.at(-1).name, 'execute_cell');
});

test('OpenCode abort settles before allowing another turn and stream errors abort without replay', async t => {
  const { service, session } = await fixture(t);
  await service.selectProvider(session, 'opencode');
  await service.send(session, 'wait', 'fixture/model');
  const runtime = service.runtime(session);
  // Wait until the server has accepted the prompt, not only the local turn ID.
  await new Promise(r => setTimeout(r, 100));
  await service.interrupt(session); await runtime.turnTask; await settled(service);
  assert.equal(session.busy, false);
  await service.send(session, 'stream-error', 'fixture/model');
  await runtime.turnTask; await settled(service);
  assert.equal(session.busy, false);
  assert.equal(session.messages.filter(m => m.role === 'user').length, 2);
});

test('MCP endpoints require their private token and stale provider sends do not add messages', async t => {
  const { service, session } = await fixture(t);
  await service.selectProvider(session, 'opencode');
  await assert.rejects(service.send(session, 'stale', 'codex-model', [], undefined, 'codex'), /thay đổi/);
  assert.equal(session.messages.length, 0);
  const runtime = service.runtime(session); await runtime.start();
  const address = `http://127.0.0.1:${runtime.mcp.address().port}/mcp`;
  assert.equal((await fetch(address, { method: 'POST', body: '{}' })).status, 403);
  const response = await fetch(address, { method: 'POST', headers: { Authorization: `Bearer ${runtime.token}` },
    body: JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'colab_list_tools' } }) });
  assert.equal((await response.json()).result.isError, true, 'No tool call outside an active turn');
});

test('missing OpenCode executable gives installation guidance and closes its MCP listener', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'colab-opencode-missing-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const runtime = new OpenCodeRuntime(cwd, { command: async () => ({ command: path.join(cwd, 'missing-opencode'), args: [] }) });
  await assert.rejects(runtime.start(), /npm install -g @opencode\/cli/);
  assert.equal(runtime.closed, true);
  assert.equal(runtime.mcp.listening, false);
});

test('OpenCode converts extracted text and images without local-file access', () => {
  assert.deepEqual(openCodeParts([{ type: 'text', text: 'CSV preview' }, { type: 'image', url: 'data:image/png;base64,YQ==' }]),
    [{ type: 'text', text: 'CSV preview' }, { type: 'file', mime: 'image/png', url: 'data:image/png;base64,YQ==' }]);
  assert.throws(() => openCodeParts([{ type: 'localImage', path: '/private' }]), /chưa được/);
});

test('interrupting OpenCode while its event stream opens cannot submit a prompt afterwards', async () => {
  const runtime = new OpenCodeRuntime('/unused'); let submitted = 0;
  runtime.client = {
    event: { subscribe: async (_, { signal }) => ({ stream: (async function* () {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    })() }) },
    session: { prompt: async () => { submitted++; }, abort: async () => {} },
  };
  runtime.threadId = 'opening';
  const events = []; runtime.on('message', event => events.push(event));
  const { turn } = await runtime.request('turn/start', { input: [{ type: 'text', text: 'Do not submit' }] });
  await runtime.request('turn/interrupt', { turnId: turn.id }); await runtime.turnTask;
  assert.equal(submitted, 0);
  assert.equal(events.at(-1).params.turn.status, 'interrupted');
  runtime.close();
});

test('concurrent OpenCode notebooks keep separate runtime tokens, tools and histories', async t => {
  const { service, session } = await fixture(t);
  const other = await service.open({ url: url + '-other' });
  await Promise.all([service.selectProvider(session, 'opencode'), service.selectProvider(other, 'opencode')]);
  await Promise.all([service.send(session, 'First notebook', 'fixture/model'), service.send(other, 'Second notebook', 'fixture/model')]);
  const firstRuntime = service.runtime(session), otherRuntime = service.runtime(other);
  await Promise.all([firstRuntime.turnTask, otherRuntime.turnTask]); await settled(service);
  assert.notEqual(firstRuntime.token, otherRuntime.token);
  assert.notEqual(firstRuntime.mcp.address().port, otherRuntime.mcp.address().port);
  assert.equal(session.messages[0].text, 'First notebook'); assert.equal(other.messages[0].text, 'Second notebook');
  const wrongToken = await fetch(`http://127.0.0.1:${firstRuntime.mcp.address().port}/mcp`, { method: 'POST',
    headers: { Authorization: `Bearer ${otherRuntime.token}` }, body: '{}' });
  assert.equal(wrongToken.status, 403);
});
