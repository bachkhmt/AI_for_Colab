// Real OpenCode CLI + local model endpoint + notebook worker fixture. No API key,
// external model request, browser, or real notebook is used by this smoke check.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'colab-opencode-smoke-'));
const originalEnv = Object.fromEntries(['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'OPENCODE_CONFIG'].map(key => [key, process.env[key]]));
const modelRequests = [], calls = [], streamClients = new Set();
let waiting;
const modelServer = createServer(async (req, res) => {
  try {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = JSON.parse(body); modelRequests.push(input);
    if (input.messages.some(message => message.content === 'wait')) { waiting = true; return; }
    const toolMessages = input.messages.filter(message => message.role === 'tool');
    const tools = [
      { name: 'notebook_colab_list_tools', arguments: '{}' },
      { name: 'notebook_colab_call_tool', arguments: JSON.stringify({ name: 'list_cells', arguments: {} }) },
      { name: 'notebook_colab_call_tool', arguments: JSON.stringify({ name: 'execute_cell', arguments: {} }) },
    ];
    const tool = tools[toolMessages.length];
    if (tool) assert.ok(input.tools.some(entry => entry.function.name === tool.name), `Missing tool ${tool.name}`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); streamClients.add(res); res.on('close', () => streamClients.delete(res));
    const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'test-completion', object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000), model: 'fixture', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    if (tool) {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + toolMessages.length, type: 'function', function: tool }] });
      chunk({}, 'tool_calls');
    } else { chunk({ role: 'assistant', content: 'READY' }); chunk({}, 'stop'); }
    res.end('data: [DONE]\n\n');
  } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
});
modelServer.listen(0, '127.0.0.1'); await once(modelServer, 'listening');
process.env.XDG_DATA_HOME = path.join(temp, 'data'); process.env.XDG_CONFIG_HOME = path.join(temp, 'config'); process.env.XDG_STATE_HOME = path.join(temp, 'state');
process.env.OPENCODE_CONFIG = path.join(temp, 'opencode.json');
await writeFile(process.env.OPENCODE_CONFIG, JSON.stringify({ enabled_providers: ['sidebar-test'], provider: { 'sidebar-test': {
  name: 'Local fixture', npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${modelServer.address().port}/v1`, apiKey: 'local-fixture' },
  models: { fixture: { name: 'Fixture', limit: { context: 8192, output: 1024 } } },
} } }));
const codex = new EventEmitter(); codex.close = () => {}; codex.request = () => { throw new Error('Codex should remain dormant'); };
const worker = new EventEmitter(); worker.start = async () => worker; worker.close = () => {};
worker.request = async (method, params, { beforeDispatch } = {}) => {
  beforeDispatch?.();
  if (method === 'tools/list') return { tools: ['list_cells', 'execute_cell'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } })) };
  calls.push(params.name); return { content: [{ type: 'text', text: 'Cell 0: print(42)' }] };
};
const service = new SidebarService(temp, { stateDir: temp, codex, workerFactory: () => worker });
let activeRuntime;
const deadline = setTimeout(() => activeRuntime?.close(), 60_000);
try {
  await service.load(); const session = await service.open({ url: 'https://colab.research.google.com/drive/opencode-smoke' });
  await service.selectProvider(session, 'opencode');
  const errors = [], deltas = []; service.on('event', event => {
    if (event.type === 'error') errors.push(event.message);
    if (event.type === 'delta') deltas.push(event.delta);
  });
  await service.send(session, 'Read the notebook, try executing one cell, then reply READY.', 'sidebar-test/fixture');
  activeRuntime = service.runtime(session); await activeRuntime.turnTask;
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, ['list_cells'], 'Execution is denied in the real OpenCode MCP path');
  assert.equal(session.messages.filter(message => message.role === 'assistant').at(-1)?.text, 'READY');
  assert.equal(deltas.join(''), 'READY', 'The real OpenCode event stream reaches the sidebar once');
  const threadId = session.threadId;
  const oldChat = session.chatId;
  await service.createChat(session); await service.selectChat(session, oldChat);
  assert.equal(session.threadId, threadId);
  // Resume through a newly launched real OpenCode server and abort an active model request.
  await service.send(session, 'wait', 'sidebar-test/fixture');
  activeRuntime = service.runtime(session);
  const start = Date.now(); while (!waiting && Date.now() - start < 10_000) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(waiting, 'The resumed session reached the local model');
  await service.interrupt(session); await activeRuntime.turnTask;
  assert.equal(session.busy, false);
  console.log(JSON.stringify({ passed: true, modelRequests: modelRequests.length, notebookCalls: calls, resumed: true, interrupted: true }));
} finally {
  clearTimeout(deadline); await service.close();
  for (const res of streamClients) res.destroy();
  modelServer.closeAllConnections(); await new Promise(resolve => modelServer.close(resolve));
  for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await new Promise(resolve => setTimeout(resolve, 300)); await rm(temp, { recursive: true, force: true });
}
