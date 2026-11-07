import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { SidebarService } from '../bridge/runtime.mjs';
import { notebookIdentity, colabConnectionUrl, requiresExecution } from '../bridge/policy.mjs';
import { fakeTools } from './fake-colab.mjs';

const a = 'https://colab.research.google.com/drive/alpha';
const b = 'https://colab.research.google.com/drive/bravo';

test('pairing is scoped to the selected Colab notebook and preserves its URL settings', () => {
  const connected = new URL(colabConnectionUrl(`${a}?authuser=2#scrollTo=abc`, 'https://colab.research.google.com/notebooks/empty.ipynb#mcpProxyToken=test&mcpProxyPort=9898'));
  assert.equal(notebookIdentity(connected.href), a);
  assert.equal(connected.searchParams.get('authuser'), '2');
  assert.ok(connected.searchParams.has('codexSidebar'));
  assert.equal(new URLSearchParams(connected.hash.slice(1)).get('scrollTo'), 'abc');
  assert.equal(new URLSearchParams(connected.hash.slice(1)).get('mcpProxyToken'), 'test');
  assert.throws(() => colabConnectionUrl(a, 'https://evil.example/notebook#mcpProxyToken=test&mcpProxyPort=9898'));
  assert.throws(() => notebookIdentity('https://colab.research.google.com/'));
});

test('execution is gated even when marked read-only; unknown tools are gated', () => {
  for (const name of ['run_code_cell', 'executeCell', 'get_runtime', 'unknown_tool', 'get_python_result', 'create_web_service', 'set_keepalive', 'getCells', 'constructor', '__proto__']) {
    assert.equal(requiresExecution({ name, annotations: { readOnlyHint: true } }), true, name);
  }
  for (const name of ['get_cells', 'list_cells', 'add_code_cell', 'add_text_cell', 'update_cell', 'delete_cell', 'move_cell']) assert.equal(requiresExecution({ name }), false);
  assert.equal(requiresExecution({}), true);
  assert.equal(requiresExecution(null), true);
});

test('two notebook sessions stay isolated and tool calls respect the execution switch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'colab-sidebar-test-'));
  const codex = new EventEmitter();
  const replies = [];
  codex.rpc = { reply: (id, result) => replies.push({ id, result }) };
  codex.close = () => {};
  const workers = [];
  const service = new SidebarService(root, { codex, workerFactory: () => {
    const worker = new EventEmitter(); worker.start = async () => {}; worker.close = () => {}; worker.calls = [];
    worker.request = async (method, params) => {
      if (method === 'tools/list') return { tools: fakeTools };
      worker.calls.push(params); return { content: [{ type: 'text', text: `worker ${workers.indexOf(worker)} ${params.name}` }] };
    };
    workers.push(worker); return worker;
  } });
  try {
    await service.load();
    const one = service.bind({ url: a, title: 'A' }); one.threadId = 'thread-a';
    const two = service.bind({ url: b, title: 'B' }); two.threadId = 'thread-b';
    const call = (id, session, name) => service.onCodex({ id, method: 'item/tool/call', params: { threadId: session.threadId, tool: 'colab_call_tool', arguments: { name, arguments: {} } } });
    await call(1, one, 'list_cells');
    await call(2, two, 'list_cells');
    assert.match(replies[0].result.contentItems[0].text, /worker 0/);
    assert.match(replies[1].result.contentItems[0].text, /worker 1/);
    await call(3, one, 'execute_cell');
    assert.equal(replies[2].result.success, false);
    assert.equal(workers[0].calls.length, 1);
    one.allowExecution = true;
    await call(4, one, 'execute_cell');
    assert.equal(replies[3].result.success, true);
    assert.equal(workers[0].calls.length, 2);
    assert.equal(two.allowExecution, false);
    await service.onCodex({ method: 'item/agentMessage/delta', params: { threadId: 'thread-a', itemId: 'agent', delta: 'Cell 0' } });
    await service.onCodex({ method: 'turn/completed', params: { threadId: 'thread-a', turn: { status: 'completed' } } });
    const restored = new SidebarService(root, { codex }); await restored.load();
    await restored.open({ url: a }); await restored.open({ url: b });
    assert.equal(restored.sessions.get(a).messages.find(message => message.role === 'assistant').text, 'Cell 0');
    assert.equal(restored.sessions.get(a).allowExecution, false);
    assert.equal(restored.sessions.get(b).messages.filter(message => message.role === 'assistant').length, 0);
    assert.equal(restored.sessions.get(b).messages.find(message => message.role === 'activity').entries.length, 1);
  } finally { service.close(); await rm(root, { recursive: true, force: true }); }
});
