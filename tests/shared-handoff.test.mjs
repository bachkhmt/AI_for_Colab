import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, SidebarService } from '../bridge/runtime.mjs';
import { ClaudeRuntime } from '../bridge/claude-runtime.mjs';
import { OpenCodeRuntime } from '../bridge/opencode-runtime.mjs';
import { AntigravityRuntime } from '../bridge/antigravity-runtime.mjs';
import { NotebookMcpRuntime } from '../bridge/notebook-mcp.mjs';

const url = 'https://colab.research.google.com/drive/shared-handoff-test';
const helper = name => fileURLToPath(new URL(`./helpers/${name}.mjs`, import.meta.url));
const bound = () => {};
const count = (text, part) => text.split(part).length - 1;

async function fixture(t, { apiVersion = 2, startupTimeoutMs } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'colab-shared-'))), stateDir = path.join(root, 'state');
  const previousConfig = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
  const services = [], runtimes = [], injected = [], items = [];
  let sequence = 0;
  const create = async () => {
    const codex = new EventEmitter(); codex.close = () => {}; codex.rpc = { reply: () => {}, rejectRequest: () => {} };
    codex.request = async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 'codex-' + ++sequence } };
      if (method === 'thread/inject_items') { injected.push(params.items[0].content[0].text); return {}; }
      if (method === 'turn/start') { items.push({ type: 'userMessage', content: [{ type: 'text', text: params.input[0].text }] }); return { turn: { id: 'turn-' + ++sequence } }; }
      if (method === 'thread/items/list') return { data: items.toReversed() };
      return { data: [] };
    };
    const worker = new EventEmitter(); worker.close = () => {}; worker.start = async () => worker;
    worker.request = async (method, params, { beforeDispatch } = {}) => {
      beforeDispatch?.();
      return method === 'tools/list' ? { tools: [{ name: 'list_cells', inputSchema: { type: 'object' } }] } : { content: [{ type: 'text', text: 'Cell 0: print(42)' }] };
    };
    const track = runtime => { runtimes.push(runtime); return runtime; };
    const service = new SidebarService(root, { stateDir, codex, workerFactory: () => worker,
      claudeFactory: (cwd, extra) => track(new ClaudeRuntime(cwd, { ...extra, command: async () => ({ command: process.execPath, args: [helper('fake-claude')] }) })),
      openCodeFactory: (cwd, extra) => track(new OpenCodeRuntime(cwd, { ...extra, ...(startupTimeoutMs ? { startupTimeoutMs } : {}),
        command: async () => ({ command: process.execPath, args: [helper('fake-opencode-memory'), String(apiVersion)], apiVersion }) })),
      antigravityFactory: (cwd, extra) => track(new AntigravityRuntime(cwd, { ...extra, env: { ...process.env, GEMINI_API_KEY: 'test-key' },
        command: async () => ({ command: process.execPath, args: [helper('fake-antigravity-worker')] }) })) });
    services.push(service); await service.load();
    return { service, session: await service.open({ url }), worker };
  };
  t.after(async () => {
    for (const service of services) await service.close();
    await Promise.all(runtimes.map(runtime => runtime.stopProcess?.()));
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousConfig;
    await new Promise(resolve => setTimeout(resolve, 80)); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const mode = value => writeFile(path.join(stateDir, 'fake-opencode-mode'), value);
  return { ...await create(), create, root, runtimes, injected, mode };
}

async function ask(service, session, text) {
  const provider = service.provider(session);
  await service.send(session, text, { codex: 'model', claude: 'big', opencode: 'fixture/model', antigravity: 'model-a', fourth: 'any' }[provider]);
  if (provider === 'codex') {
    const id = 'answer-' + text; await service.onCodex({ method: 'item/completed', params: { threadId: session.threadId, item: { id, type: 'agentMessage', text: 'Codex answer to ' + text } } });
    await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { id: session.turnId, status: 'completed' } } });
  } else await service.runtime(session).turnTask;
  await service.saveChain;
  assert.equal(session.messages.findLast(message => message.role === 'user').turnStatus, 'completed', provider + ': ' + session.messages.at(-1)?.turnError);
  return session.messages.findLast(message => message.role === 'assistant')?.text;
}
const pages = session => session.handoff.pages.join('');

test('every provider can continue the chat of every other one without a model call', async t => {
  const { service, session, worker } = await fixture(t);
  for (const source of Object.keys(PROVIDERS)) for (const target of Object.keys(PROVIDERS)) {
    if (source === target) continue;
    await service.createChat(session); await service.selectProvider(session, source);
    session.worker = worker; session.connected = true; session.allowExecution = true;
    const marker = `ASK_${source}_${target}`; await ask(service, session, marker);
    const sourceId = session.chatId, before = structuredClone(session.messages);
    const next = await service.handoffChat(session, target, bound);
    assert.deepEqual([next.provider, next.threadId, next.connected, next.allowExecution, next.handoff.sourceProvider], [target, null, true, false, source]);
    assert.equal(session.worker, worker); assert.ok(pages(session).includes(marker)); assert.ok(next.messages.every(message => message.imported));
    assert.deepEqual((await service.store.readChat(session.key, sourceId)).messages, before, 'the source chat is untouched');
    await ask(service, session, 'continue');
  }
});

for (const apiVersion of [1, 2]) {
  test(`OpenCode API ${apiVersion}: a chain of transfers keeps the first message once and OpenCode's own tool output`, async t => {
    const { service, session, injected } = await fixture(t, { apiVersion });
    await ask(service, session, 'FIRST_CODEX_REQUEST');
    await service.handoffChat(session, 'opencode', bound);
    const seen = await ask(service, session, 'seen');
    assert.equal(count(seen, 'Provider handoff — historical context only.'), 1);
    assert.ok(seen.indexOf('FIRST_CODEX_REQUEST') < seen.lastIndexOf('seen'), 'the memory comes before the new message');
    assert.match(await ask(service, session, 'read'), /Cell 0: print\(42\)/);
    await service.handoffChat(session, 'claude', bound);
    assert.equal(session.handoff.incomplete, false);
    assert.match(pages(session), /NATIVE_ONLY_OUTPUT/); assert.match(pages(session), /colab_call_tool/);
    assert.doesNotMatch(pages(session), /PRIVATE_REASONING/);
    // The answer to "seen" quotes the memory, so count the request record itself.
    const record = JSON.stringify({ role: 'user', text: 'FIRST_CODEX_REQUEST' }), first = count(pages(session), record);
    await ask(service, session, 'CLAUDE_STEP');
    await service.handoffChat(session, 'opencode', bound); await ask(service, session, 'hello again');
    await service.handoffChat(session, 'codex', bound); await ask(service, session, 'done');
    assert.equal(count(pages(session), record), first, 'copied text is not copied again');
    for (const text of ['NATIVE_ONLY_OUTPUT', 'CLAUDE_STEP', 'hello again']) assert.ok(pages(session).includes(text), text);
    assert.equal(injected.length, 1); assert.match(injected[0], /hello again/);
  });

  test(`OpenCode API ${apiVersion}: the memory arrives once across restarts, and a refused memory sends nothing`, async t => {
    const { service, session, create, mode } = await fixture(t, { apiVersion });
    await ask(service, session, 'EARLIER_REQUEST'); await service.handoffChat(session, 'opencode', bound);
    await mode('context-error');
    await assert.rejects(service.send(session, 'Blocked', 'fixture/model'), /Chưa nạp được ngữ cảnh vào chat OpenCode.*Context refused/);
    assert.equal(session.threadId, null); assert.equal(session.messages.at(-1).failed, true);
    const cwd = service.chatWorkspace(session), saved = (await readdir(cwd)).filter(name => name.startsWith('fake-ses_'));
    assert.deepEqual(JSON.parse(await readFile(path.join(cwd, saved[0]), 'utf8')).messages, []);
    assert.ok((await readFile(path.join(cwd, 'deleted.txt'), 'utf8')).includes(saved[0].slice(5, -5)));
    await mode(''); await service.close();
    const { service: second, session: again } = await create();
    assert.equal(count(await ask(second, again, 'seen'), 'historical context only'), 1);
    // The runtime was replaced while the session still counts as resumed.
    second.runtime(again).close(); assert.equal(again.resumed, true);
    await ask(second, again, 'after a lost server'); await second.close();
    const { service: third, session: last } = await create();
    await ask(third, last, 'final');
    const stored = JSON.parse(await readFile(path.join(third.chatWorkspace(last), `fake-${last.threadId}.json`), 'utf8')).messages.filter(message => message.role === 'user').map(message => message.text);
    assert.match(stored[0], /^Provider handoff/); assert.deepEqual(stored.slice(1), ['seen', 'after a lost server', 'final']);
  });

  test(`OpenCode API ${apiVersion}: only the tools of the chat are allowed`, async t => {
    const { service, session, root } = await fixture(t, { apiVersion });
    const allowed = async () => {
      const cwd = service.chatWorkspace(session), names = rules => (Array.isArray(rules) ? rules.map(rule => [rule.action === 'allow' || rule.action === 'deny' ? rule.permission : rule.action, rule.effect || rule.action]) : Object.entries(rules));
      const [config, agent] = JSON.parse((await readFile(path.join(cwd, 'launches.jsonl'), 'utf8')).trim().split('\n').at(-1)).map(names);
      const created = names(JSON.parse(await readFile(path.join(cwd, `fake-${session.threadId}.json`), 'utf8')).permission);
      assert.deepEqual(created, config); assert.deepEqual(agent, config); assert.deepEqual(config[0], ['*', 'deny']); assert.ok(config.slice(1).every(([, effect]) => effect === 'allow'));
      return config.slice(1).map(([name]) => name.replace('notebook_', '')).join();
    };
    await service.selectProvider(session, 'opencode');
    assert.equal(await ask(service, session, 'tools'), 'colab_list_tools,colab_call_tool'); assert.equal(await allowed(), 'colab_list_tools,colab_call_tool');
    const project = path.join(root, 'project'); await mkdir(project); await writeFile(path.join(project, 'notes.txt'), 'PROJECT_NOTES');
    await service.createChat(session); await service.selectProvider(session, 'codex');
    await service.openProjectChat(session, { directory: project }, bound); await ask(service, session, 'PROJECT_REQUEST');
    await service.handoffChat(session, 'opencode', bound); assert.equal(session.projectDir, project);
    const expected = 'colab_list_tools,colab_call_tool,project_list_files,project_read_file,handoff_search,handoff_read';
    assert.equal(await ask(service, session, 'tools'), expected); assert.equal(await allowed(), expected);
    assert.match(await ask(service, session, 'file notes.txt'), /PROJECT_NOTES/); assert.match(await ask(service, session, 'page 1'), /PROJECT_REQUEST/);
    await rm(project, { recursive: true }); service.runtime(session).close();
    await assert.rejects(service.send(session, 'No folder', 'fixture/model'), /thư mục/i);
  });
}

test('an unavailable OpenCode still hands over the sidebar history and leaves no server running', async t => {
  const { service, session, runtimes, mode } = await fixture(t);
  await service.selectProvider(session, 'opencode'); await ask(service, session, 'SIDEBAR_ONLY');
  await mode('history-error'); await service.handoffChat(session, 'claude', bound);
  assert.equal(session.handoff.incomplete, true); assert.match(pages(session), /SIDEBAR_ONLY/); assert.match(pages(session), /native conversation was unavailable/);
  assert.ok(runtimes.filter(runtime => runtime instanceof OpenCodeRuntime).every(runtime => runtime.closed));
  // A handoff that fails after it had to start OpenCode closes that server again.
  await mode(''); await service.createChat(session); await service.selectProvider(session, 'opencode'); await ask(service, session, 'hello');
  service.runtime(session).close(); let checks = 0;
  await assert.rejects(service.handoffChat(session, 'codex', () => { if (++checks > 1) throw new Error('Tab changed'); }), /Tab changed/);
  assert.equal(service.provider(session), 'opencode');
  assert.ok(runtimes.filter(runtime => runtime instanceof OpenCodeRuntime).every(runtime => runtime.closed));
  assert.equal(await ask(service, session, 'still here'), 'Hello from OpenCode');
});

test('a compact chat keeps the provider, model and connection but starts a new conversation', async t => {
  const { service, session, worker } = await fixture(t);
  for (const provider of Object.keys(PROVIDERS)) {
    await service.createChat(session); await service.selectProvider(session, provider);
    session.worker = worker; session.connected = true;
    await ask(service, session, 'LONG_CHAT_' + provider);
    const { chatId, threadId, model } = session, before = structuredClone(session.messages);
    const next = await service.handoffChat(session, provider, bound);
    assert.deepEqual([next.provider, next.model, next.threadId, next.connected, next.handoff.sourceProvider], [provider, model, null, true, provider]);
    assert.notEqual(next.chatId, chatId); assert.match(session.handoff.brief, new RegExp('LONG_CHAT_' + provider));
    await ask(service, session, 'short'); assert.notEqual(session.threadId, threadId);
    assert.deepEqual((await service.store.readChat(session.key, chatId)).messages, before);
  }
});

test('a new provider joins with one entry and one runtime, and works with all the others', async t => {
  const { service, session } = await fixture(t);
  // It knows nothing about other providers and has no reader for its own history.
  class FourthRuntime extends NotebookMcpRuntime {
    async request(method, params) {
      if (method === 'thread/start' || method === 'thread/resume') { this.threadId = params.threadId || 'fourth-' + crypto.randomUUID(); this.context = params.importedContext; return { thread: { id: this.threadId } }; }
      if (method !== 'turn/start') throw new Error('Unsupported ' + method);
      const turn = this.turn = { id: crypto.randomUUID() };
      this.turnTask = (async () => {
        await new Promise(resolve => setImmediate(resolve)); this.notify('turn/started', { turn });
        this.notify('item/completed', { item: { id: crypto.randomUUID(), type: 'agentMessage', text: 'Fourth saw: ' + (this.context || 'nothing') } });
        this.notify('turn/completed', { turn: { ...turn, status: 'completed' } }); this.turn = null;
      })();
      return { turn };
    }
    close() { this.closed = true; }
  }
  PROVIDERS.fourth = 'Fourth'; t.after(() => { delete PROVIDERS.fourth; });
  service.chatFactories.fourth = () => new FourthRuntime();
  for (const other of ['codex', 'claude', 'opencode']) {
    await service.createChat(session); await service.selectProvider(session, other); await ask(service, session, 'FROM_' + other);
    await service.handoffChat(session, 'fourth', bound); assert.match(await ask(service, session, 'TO_FOURTH_' + other), new RegExp('FROM_' + other));
    await service.handoffChat(session, other, bound);
    assert.equal(session.handoff.incomplete, true, 'the missing native history is reported');
    for (const text of ['FROM_' + other, 'TO_FOURTH_' + other]) assert.ok(pages(session).includes(text));
    await ask(service, session, 'back');
  }
});
