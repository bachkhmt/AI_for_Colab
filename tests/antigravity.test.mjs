import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { AntigravityRuntime, antigravityCommand, antigravityCredentials, antigravityModels, antigravityParts, resolveAntigravityCommand } from '../bridge/antigravity-runtime.mjs';

const url = 'https://colab.research.google.com/drive/antigravity-test';
const helper = fileURLToPath(new URL('./helpers/fake-antigravity-worker.mjs', import.meta.url));
const env = { ...process.env, GEMINI_API_KEY: 'test-key' };
async function fixture(t, runtimeEnv = env) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-antigravity-test-'));
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => ({});
  const calls = [], runtimes = [];
  const worker = new EventEmitter(); worker.close = () => {}; worker.start = async () => worker;
  worker.request = async (method, params, { beforeDispatch } = {}) => {
    beforeDispatch?.();
    if (method === 'tools/list') return { tools: ['list_cells', 'execute_cell'].map(name => ({ name, inputSchema: { type: 'object' } })) };
    calls.push(params); return { content: [{ type: 'text', text: 'Cell 0: print(42)' }] };
  };
  const service = new SidebarService('/unused', { stateDir, codex, workerFactory: () => worker,
    antigravityFactory: (cwd, options) => {
      const runtime = new AntigravityRuntime(cwd, { ...options, env: runtimeEnv, interruptGraceMs: 400,
        command: async () => ({ command: process.execPath, args: [helper] }) });
      runtimes.push(runtime); return runtime;
    } });
  await service.load();
  const session = await service.open({ url });
  t.after(async () => { await service.close(); await Promise.all(runtimes.map(runtime => runtime.stopProcess())); await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { service, session, runtimes, calls };
}
const settled = async service => { await new Promise(r => setImmediate(r)); await service.saveChain; };
const answer = session => session.messages.filter(m => m.role === 'assistant').at(-1)?.text;

test('Antigravity is selectable, lists models without starting a worker and reports credentials', async t => {
  const { service, session, runtimes } = await fixture(t);
  await service.selectProvider(session, 'antigravity');
  assert.equal(session.provider, 'antigravity'); assert.equal(runtimes.length, 0);
  const models = await service.models('antigravity');
  assert.equal(models[0].isDefault, true);
  assert.deepEqual(models[0].supportedReasoningEfforts.map(e => e.reasoningEffort), ['minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.equal((await service.account('antigravity')).loggedIn, true);
  assert.deepEqual((await service.account('antigravity')).providers, ['Gemini API']);
  assert.equal(antigravityCredentials({}), null);
  assert.equal(antigravityCredentials({ GOOGLE_GENAI_USE_VERTEXAI: 'True' }), 'Vertex AI');
  assert.deepEqual(antigravityModels({ ANTIGRAVITY_MODELS: 'a, b,a' }).map(m => m.id).slice(1), ['a', 'b']);
});

test('Antigravity streams text, forwards model/effort and keeps one conversation id per chat', async t => {
  const { service, session } = await fixture(t);
  await service.selectProvider(session, 'antigravity');
  const events = []; service.on('event', event => events.push(event));
  await service.send(session, 'hello', 'model-a', [], 'high');
  const runtime = service.runtime(session);
  await runtime.turnTask; await settled(service);
  assert.equal(answer(session), 'Hello model-a high 36');
  assert.equal(events.filter(e => e.type === 'delta').length, 2);
  assert.equal(session.busy, false); assert.equal(session.model, 'model-a');
  const conversationId = session.threadId;
  await service.send(session, 'hello', 'model-b', [], 'low');
  await runtime.turnTask; await settled(service);
  assert.equal(answer(session), 'Hello model-b low 36', 'A model change restarts the worker with the same session');
  assert.equal(session.threadId, conversationId);
});

test('Antigravity uses the shared notebook policy and respects execution denial', async t => {
  const { service, session, calls } = await fixture(t);
  await service.selectProvider(session, 'antigravity');
  await service.send(session, 'read');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(answer(session), 'Cell 0: print(42)');
  assert.deepEqual(calls.map(call => call.name), ['list_cells']);
  await service.send(session, 'execute');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(calls.length, 1, 'Denied execution never reaches the notebook worker');
  assert.match(session.messages.find(m => m.id === 'answer')?.text ?? answer(session), /Execution is disabled/);
  session.allowExecution = true;
  await service.send(session, 'execute');
  await service.runtime(session).turnTask; await settled(service);
  assert.equal(calls.at(-1).name, 'execute_cell');
});

test('Antigravity interrupt settles the turn, errors do not replay, and a missing key explains setup', async t => {
  const { service, session } = await fixture(t);
  await service.selectProvider(session, 'antigravity');
  await service.send(session, 'wait');
  const runtime = service.runtime(session);
  await new Promise(r => setTimeout(r, 150));
  await service.interrupt(session); await runtime.turnTask; await settled(service);
  assert.equal(session.busy, false);
  await service.send(session, 'fail');
  await runtime.turnTask; await settled(service);
  assert.equal(session.busy, false);
  assert.equal(session.messages.filter(m => m.role === 'user').length, 2);
  const noKey = await fixture(t, {});
  assert.equal((await noKey.service.account('antigravity')).loggedIn, false);
  await noKey.service.selectProvider(noKey.session, 'antigravity');
  await assert.rejects(noKey.service.send(noKey.session, 'hello'), /GEMINI_API_KEY/);
  assert.equal(noKey.session.busy, false);
});

test('Antigravity MCP endpoint requires its private token', async t => {
  const { service, session } = await fixture(t);
  await service.selectProvider(session, 'antigravity');
  const runtime = service.runtime(session); await runtime.start();
  const address = `http://127.0.0.1:${runtime.mcp.address().port}/mcp`;
  assert.equal((await fetch(address, { method: 'POST', body: '{}' })).status, 403);
  const response = await fetch(address, { method: 'POST', headers: { Authorization: `Bearer ${runtime.token}` },
    body: JSON.stringify({ id: 1, method: 'tools/list' }) });
  assert.deepEqual((await response.json()).result.tools.map(tool => tool.name), ['colab_list_tools', 'colab_call_tool']);
});

test('Antigravity converts text and inline images only and runs the SDK directly from persistent venv Python', async () => {
  assert.deepEqual(antigravityParts([{ type: 'text', text: 'CSV' }, { type: 'image', url: 'data:image/png;base64,YQ==' }]),
    [{ type: 'text', text: 'CSV' }, { type: 'image', url: 'data:image/png;base64,YQ==' }]);
  assert.throws(() => antigravityParts([{ type: 'localImage', path: '/private' }]), /chưa được/);
  const { command, args } = antigravityCommand('/state/venv-antigravity/bin/python');
  assert.equal(command, '/state/venv-antigravity/bin/python');
  assert.equal(args.length, 1);
  assert.match(args[0], /antigravity_worker\.py$/);
  const override = await resolveAntigravityCommand('/unused', { env: { ANTIGRAVITY_PYTHON_BINARY: '/custom/python' } });
  assert.equal(override.command, '/custom/python');
  assert.match(override.args[0], /antigravity_worker\.py$/);
});
