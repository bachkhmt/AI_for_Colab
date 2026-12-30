import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { ClaudeRuntime, MAX_RESULT_CHARS, claudeAccount, claudeCommand, claudeContent, claudeEnvironment, claudeModels } from '../bridge/claude-runtime.mjs';

const url = 'https://colab.research.google.com/drive/claude-test';
const helper = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));

async function fixture(t, { mode, command, ...options } = {}) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-claude-test-'));
  if (mode) await writeFile(path.join(stateDir, 'fake-mode'), mode);
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => { throw new Error('Codex must stay idle'); };
  const calls = [], runtimes = [], services = [], state = { output: 'Cell 0: print(42)', delay: null };
  const worker = new EventEmitter(); worker.close = () => {}; worker.start = async () => worker;
  worker.request = async (method, params, { beforeDispatch } = {}) => {
    beforeDispatch?.();
    if (method === 'tools/list') return { tools: ['list_cells', 'execute_cell'].map(name => ({ name, inputSchema: { type: 'object' } })) };
    calls.push(params.name); await state.delay;
    return { content: [{ type: 'text', text: state.output }] };
  };
  const create = () => {
    const created = new SidebarService('/unused', { stateDir, codex, workerFactory: () => worker, claudeFactory: (cwd, extra) => {
      const runtime = new ClaudeRuntime(cwd, { ...extra, ...options, command: command || (async () => ({ command: process.execPath, args: [helper] })) });
      runtimes.push(runtime); return runtime;
    } });
    services.push(created); return created;
  };
  const service = create(); await service.load();
  const session = await service.open({ url }), events = [];
  service.on('event', event => events.push(event));
  t.after(async () => {
    for (const item of services) await item.close();
    await Promise.all(runtimes.map(runtime => runtime.turnTask));
    await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const finish = async (target = service, item = session) => { await target.runtime(item).turnTask; await new Promise(r => setImmediate(r)); await target.saveChain; };
  const say = async (text, model = 'big', effort) => { await service.send(session, text, model, [], effort); await finish(); return last(session); };
  const launches = async runtime => (await readFile(path.join(runtime.cwd, 'launches.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { service, session, events, calls, runtimes, state, stateDir, create, finish, say, launches };
}
const last = session => session.messages.filter(message => message.role === 'assistant').at(-1)?.text;
const errors = events => events.filter(event => event.type === 'error').map(event => event.message);
const until = async check => { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('Condition not reached'); };

test('Claude starts nothing until selected and lists live models without exposing the account email', async t => {
  const { service, session, runtimes, launches } = await fixture(t);
  assert.equal(service.snapshot(session).provider, 'codex'); assert.equal(runtimes.length, 0);
  const [models, account] = await Promise.all([service.models('claude'), service.account('claude')]);
  assert.deepEqual(models.map(model => [model.model, model.displayName, model.isDefault]),
    [['default', 'Mặc định (Big 9)', true], ['big', 'Big 9', false], ['small', 'Small', false]]);
  assert.deepEqual(models[2].supportedReasoningEfforts, []);
  assert.deepEqual(account, { loggedIn: true, type: 'claude', plan: 'max', providers: undefined });
  assert.equal((await launches(runtimes[0])).length, 1, 'Parallel metadata requests share one process');
});

test('Claude streams once, isolates the CLI and applies the notebook execution policy', async t => {
  const parent = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'parent' }, saved = {};
  for (const [key, value] of Object.entries(parent)) { saved[key] = process.env[key]; process.env[key] = value; }
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const { service, session, events, calls, say, launches } = await fixture(t);
  await service.selectProvider(session, 'claude');
  assert.equal(await say('read', 'big', 'high'), 'Cell 0: print(42)');
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.delta).join(''), 'Cell 0: print(42)');
  assert.equal(session.messages.filter(message => message.role === 'assistant').length, 1);
  assert.equal(session.messages.find(message => message.role === 'activity').entries.length, 2);
  assert.match(await say('execute', 'big', 'high'), /Execution is disabled/);
  assert.deepEqual(calls, ['list_cells'], 'Denied execution never reaches the worker');
  session.allowExecution = true; await say('execute', 'big', 'high');
  assert.deepEqual(calls, ['list_cells', 'execute_cell']);
  const runtime = service.runtime(session), [launch, ...rest] = await launches(runtime);
  assert.equal(rest.length, 0, 'Turns reuse one process');
  const value = name => launch.args[launch.args.indexOf(name) + 1];
  assert.equal(value('--tools'), ''); assert.equal(value('--setting-sources'), ''); assert.equal(value('--permission-mode'), 'dontAsk');
  assert.ok(launch.args.includes('--strict-mcp-config'));
  assert.equal(value('--allowedTools'), 'mcp__notebook__colab_list_tools,mcp__notebook__colab_call_tool');
  assert.equal(value('--model'), 'big'); assert.equal(value('--effort'), 'high');
  assert.match(value('--system-prompt'), /You are Claude/);
  assert.equal(launch.args.some(arg => arg.includes(runtime.token)), false, 'The tool token is not on the command line');
  if (process.platform !== 'win32') assert.equal(launch.configMode, 0o600);
  assert.equal((await readdir(runtime.cwd)).some(name => name.startsWith('mcp-')), false, 'The token file is removed');
  assert.equal(launch.env.CLAUDECODE, undefined); assert.equal(launch.env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(launch.env.MCP_TOOL_TIMEOUT, '600000');
});

test('a Claude chat resumes after model, tab and bridge changes, and reset starts a clean session', async t => {
  const { service, session, say, launches, create, finish } = await fixture(t);
  await service.selectProvider(session, 'claude');
  await say('one'); const thread = session.threadId, runtime = service.runtime(session);
  assert.equal(await say('history', 'small'), 'one|history');
  assert.deepEqual((await launches(runtime)).map(({ args }) => args.includes('--resume')), [false, true]);
  await service.send(session, 'history', 'small', [], 'high'); await finish(); assert.equal(session.effort, 'high');
  await service.send(session, 'history', 'small'); await finish(); assert.equal(session.effort, 'high', 'A missing effort keeps the choice');
  await service.send(session, 'history', 'small', [], null); await finish(); assert.equal(session.effort, undefined, 'null returns to the default');
  assert.equal((await launches(runtime)).at(-1).args.includes('--effort'), false);
  const chat = session.chatId;
  await service.createChat(session); assert.equal(runtime.closed, true); assert.equal(session.provider, 'claude');
  await service.selectChat(session, chat); assert.equal(session.threadId, thread);
  assert.equal(await say('history', 'small'), 'one' + '|history'.repeat(5));
  await service.close();
  const restored = create(); t.after(() => restored.close()); await restored.load();
  const reopened = await restored.open({ url }); assert.equal(reopened.provider, 'claude'); assert.equal(reopened.threadId, thread);
  await restored.send(reopened, 'history'); await finish(restored, reopened);
  assert.equal(last(reopened), 'one' + '|history'.repeat(6));
  await restored.reset(reopened);
  await restored.send(reopened, 'history'); await finish(restored, reopened);
  assert.equal(last(reopened), 'history'); assert.notEqual(reopened.threadId, thread);
});

test('an evicted Claude chat resumes its session when it is opened again', async t => {
  const { service, session, say, finish } = await fixture(t);
  await service.selectProvider(session, 'claude'); await say('one');
  service.idleHistoryLimit = 0; service.evictIdle();
  assert.equal(session.messages, undefined); assert.equal(session.resumed, false);
  const owner = {}; await service.open({ url }, owner);
  await service.send(session, 'history'); await finish();
  assert.equal(last(session), 'one|history'); service.detach(session, owner);
});

test('a removed Claude session keeps its thread ID and reports the lost context', async t => {
  const { service, session, events, say } = await fixture(t);
  await service.selectProvider(session, 'claude'); await say('one');
  const thread = session.threadId, chat = session.chatId, { cwd } = service.runtime(session);
  await service.createChat(session); await service.selectChat(session, chat);
  await rm(path.join(cwd, `transcript-${thread}.json`));
  assert.equal(await say('history'), 'history'); assert.equal(session.threadId, thread); assert.equal(session.busy, false);
  assert.match(errors(events).join(), /ngữ cảnh mới/);
});

test('Stop works during startup, an answer and an unresponsive process, then the chat continues', async t => {
  const { service, session, events, say, finish, stateDir } = await fixture(t, { interruptTimeoutMs: 150 });
  await service.selectProvider(session, 'claude');
  await service.send(session, 'never sent', 'big'); await service.interrupt(session); await finish();
  assert.equal(session.busy, false);
  await writeFile(path.join(stateDir, 'fake-mode'), 'hang');
  await service.send(session, 'never sent', 'big'); await until(() => service.runtime(session).process);
  await service.interrupt(session); await finish(); assert.equal(session.busy, false);
  await writeFile(path.join(stateDir, 'fake-mode'), '');
  for (const text of ['wait', 'stubborn']) {
    await service.send(session, text, 'big'); await until(() => service.runtime(session).turn?.sent);
    await new Promise(r => setTimeout(r, 60));
    await service.interrupt(session); await finish(); assert.equal(session.busy, false);
  }
  assert.equal(await say('history'), 'wait|stubborn|history');
  assert.deepEqual(errors(events), [], 'Stopping is not an error');
});

test('Stop during a notebook call blocks later calls from that turn', async t => {
  const { service, session, calls, state, finish, say } = await fixture(t);
  await service.selectProvider(session, 'claude');
  let release; state.delay = new Promise(resolve => { release = resolve; });
  await service.send(session, 'read', 'big'); await until(() => calls.length);
  const runtime = service.runtime(session), { port } = runtime.mcp.address(), token = runtime.token;
  const call = async () => (await (await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'colab_call_tool', arguments: { name: 'list_cells' } } }) })).json()).result;
  await service.interrupt(session); assert.equal((await call()).isError, true);
  await finish(); await assert.rejects(service.send(session, 'too early', 'big'), /công cụ notebook/);
  release(); state.delay = null; await until(() => !session.pendingTools);
  assert.equal(await say('hello', 'small'), 'Hello from Claude');
  const stale = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: '{}' });
  assert.equal(stale.status, 403, 'A replaced process loses its token');
  assert.equal(calls.length, 1);
});

test('a quick return to a tab waits for the previous Claude process to finish writing', async t => {
  const { service, session, say } = await fixture(t, { mode: 'slow-exit' });
  await service.selectProvider(session, 'claude'); await say('one');
  const chat = session.chatId;
  await service.createChat(session); await service.selectChat(session, chat);
  assert.equal(await say('history'), 'one|flushed|history');
});

test('closing the bridge ends an unresponsive model catalog process', async t => {
  const { service, runtimes } = await fixture(t, { mode: 'hang' });
  const pending = service.models('claude'); pending.catch(() => {});
  await until(() => runtimes[0]?.metadataProcess);
  const { exited } = runtimes[0].metadataProcess; await service.close();
  await exited; await assert.rejects(pending);
});

test('a crashed Claude process fails one turn without replay and the next message resumes', async t => {
  const { service, session, events, say } = await fixture(t);
  await service.selectProvider(session, 'claude'); await say('one'); await say('crash');
  assert.equal(session.busy, false); assert.match(errors(events).join(), /ngắt kết nối/);
  assert.equal(await say('history'), 'one|crash|history');
});

test('Claude login, limit, permission and compaction messages settle the turn', async t => {
  const { service, session, events, say } = await fixture(t);
  await service.selectProvider(session, 'claude');
  await say('limit'); assert.equal(last(session), undefined, 'A CLI error is not shown as an answer');
  await say('auth-retry');
  assert.equal(await say('permission'), 'denied: error');
  assert.equal(await say('compact'), 'Hello from Claude');
  assert.equal(session.messages.filter(message => message.role === 'activity').at(-1).entries[0].label, 'Thu gọn ngữ cảnh');
  const [limit, login, ...rest] = errors(events);
  assert.match(limit, /hit your limit/); assert.match(login, /claude auth login/); assert.deepEqual(rest, []);
});

test('logged-out, missing and tool-less Claude installations explain the next step', async t => {
  const cases = [[{ mode: 'logged-out' }, /claude auth login/], [{ mode: 'mcp-failed' }, /công cụ notebook/],
    [{ command: async () => ({ command: '/missing/claude', args: [] }) }, /Chưa tìm thấy Claude Code/]];
  await Promise.all(cases.map(async ([options, expected]) => {
    const { service, session, events, say, stateDir } = await fixture(t, options);
    await service.selectProvider(session, 'claude'); await say('hello');
    assert.equal(session.busy, false); assert.match(errors(events).join(), expected);
    if (options.mode === 'logged-out') assert.equal((await service.account('claude')).loggedIn, false);
    if (options.command) await assert.rejects(service.models('claude'), expected);
    assert.ok(stateDir);
  }));
});

test('an oversized notebook result asks for a smaller range instead of being lost', async t => {
  const { service, session, state, say } = await fixture(t);
  await service.selectProvider(session, 'claude');
  state.output = 'x'.repeat(MAX_RESULT_CHARS); assert.equal((await say('read')).length, MAX_RESULT_CHARS);
  state.output += 'x'; assert.match(await say('read'), /smaller cell range/);
});

test('an idle Claude process closes and the next message resumes', async t => {
  const { service, session, say } = await fixture(t, { idleTimeoutMs: 30 });
  await service.selectProvider(session, 'claude'); await say('one');
  await until(() => !service.runtime(session).process);
  assert.equal(await say('history'), 'one|history');
});

test('closing the bridge during startup or an answer ends the turn', async t => {
  await Promise.all([['hang', 'hello'], [undefined, 'wait']].map(async ([mode, text]) => {
    const { service, session } = await fixture(t, { mode });
    await service.selectProvider(session, 'claude'); await service.send(session, text, 'big');
    const runtime = service.runtime(session); await until(() => runtime.process);
    const { exited } = runtime.process; await service.close(); await exited;
    assert.equal(session.busy, false);
  }));
});

test('Claude helpers convert images, accounts, models, environment and executables', async t => {
  assert.deepEqual(claudeContent([{ type: 'image', url: 'data:image/png;base64,QUJD' }]),
    [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }]);
  assert.throws(() => claudeContent([{ type: 'audio' }]), /chưa được Claude hỗ trợ/);
  assert.equal(claudeAccount({ tokenSource: 'none', apiProvider: 'firstParty' }), null);
  assert.equal(claudeAccount({ tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }).planType, 'API key');
  assert.equal(claudeAccount({ apiProvider: 'bedrock' }).planType, 'bedrock');
  assert.ok(claudeAccount(undefined)); assert.deepEqual(claudeModels(undefined), []);
  const env = claudeEnvironment({ platform: 'linux', env: { CLAUDECODE: '1', CLAUDE_CODE_EFFORT_LEVEL: 'low', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BASE_URL: 'http://gateway' } });
  assert.equal(env.CLAUDECODE, undefined); assert.equal(env.CLAUDE_CODE_EFFORT_LEVEL, undefined);
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '1'); assert.equal(env.ANTHROPIC_BASE_URL, 'http://gateway');
  assert.equal((await claudeCommand({ env: { CLAUDE_BINARY: '/custom/claude' } })).command, '/custom/claude');
  if (process.platform === 'win32') return;
  const home = await mkdtemp(path.join(os.tmpdir(), 'colab-claude-home-')); t.after(() => rm(home, { recursive: true, force: true }));
  const binary = path.join(home, '.local/bin/claude'); await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(binary, '#!/bin/sh\n'); await chmod(binary, 0o755);
  assert.equal((await claudeCommand({ platform: 'darwin', env: { PATH: '' }, home })).command, binary);
});

test('Claude rejects unsafe model names before starting a process', async t => {
  const { service, session } = await fixture(t); await service.selectProvider(session, 'claude');
  await assert.rejects(service.send(session, 'hello', '--dangerously-skip-permissions'), /không hợp lệ/);
  assert.equal(session.busy, false);
});
