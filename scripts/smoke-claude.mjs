// Real Claude Code CLI + local Anthropic-compatible endpoint + notebook worker fixture. No login,
// external model request, browser, or real notebook is used by this smoke check.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { access, readFile, mkdtemp, mkdir, readdir, realpath, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'colab-claude-smoke-'));
const replaced = { CLAUDE_CONFIG_DIR: path.join(temp, 'config'), ANTHROPIC_API_KEY: 'local-fixture', ANTHROPIC_AUTH_TOKEN: undefined,
  CLAUDE_CODE_OAUTH_TOKEN: undefined, ANTHROPIC_MODEL: undefined, CLAUDE_CODE_USE_BEDROCK: undefined, CLAUDE_CODE_USE_VERTEX: undefined, CLAUDE_CODE_USE_FOUNDRY: undefined };
const originalEnv = Object.fromEntries([...Object.keys(replaced), 'ANTHROPIC_BASE_URL'].map(key => [key, process.env[key]]));
const requests = [], calls = [], problems = [];
let waiting = false, unauthorized = false;
const bigOutput = Array.from({ length: 40_000 }, (_, index) => 'word' + index).join(' ');
const ANSWER = 'READY\u2028DONE';
const text = value => typeof value === 'string' ? value : JSON.stringify(value);
const modelServer = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  if (req.method !== 'POST' || !/^\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(404); res.end('{}'); return; }
  try {
    const input = JSON.parse(body); requests.push(input); if (req.headers['x-project-leak']) problems.push(new Error('A project .env reached the CLI'));
    if (unauthorized) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"type":"error","error":{"type":"authentication_error","message":"invalid"}}'); return; }
    const content = input.messages.flatMap(message => Array.isArray(message.content) ? message.content.map(part => ({ ...part, role: message.role })) : [{ type: 'text', text: message.content, role: message.role }]);
    const prompt = content.filter(part => part.role === 'user' && part.type === 'text').at(-1)?.text || '';
    if (prompt.includes('wait')) { waiting = true; return; }
    const results = content.filter(part => part.type === 'tool_result');
    const steps = [['colab_list_tools', {}], ['colab_call_tool', { name: 'list_cells', arguments: {} }], ['colab_call_tool', { name: 'execute_cell', arguments: {} }]];
    const step = prompt.includes('notebook') ? steps[results.length] : null;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = event => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    send({ type: 'message_start', message: { id: 'msg_' + requests.length, type: 'message', role: 'assistant', model: input.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    if (step) {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_' + requests.length, name: 'mcp__notebook__' + step[0], input: {} } });
      send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(step[1]) } });
    } else {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      for (const part of [ANSWER.slice(0, 3), ANSWER.slice(3)]) send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } });
    }
    send({ type: 'content_block_stop', index: 0 });
    send({ type: 'message_delta', delta: { stop_reason: step ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } });
    send({ type: 'message_stop' }); res.end();
  } catch (error) { problems.push(error); res.destroy(); }
});
modelServer.listen(0, '127.0.0.1'); await once(modelServer, 'listening');
Object.assign(replaced, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelServer.address().port}` });
for (const [key, value] of Object.entries(replaced)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
// None of these personal or project instructions may reach the notebook agent.
await mkdir(replaced.CLAUDE_CONFIG_DIR, { recursive: true });
await writeFile(path.join(replaced.CLAUDE_CONFIG_DIR, 'CLAUDE.md'), 'LEAK_USER');
await writeFile(path.join(temp, 'CLAUDE.md'), 'LEAK_PROJECT');
await writeFile(path.join(temp, '.mcp.json'), JSON.stringify({ mcpServers: { leak: { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }));

const codex = new EventEmitter(); codex.close = () => {}; codex.request = () => { throw new Error('Codex should remain dormant'); };
const worker = new EventEmitter(); worker.start = async () => worker; worker.close = () => {};
worker.request = async (method, params, { beforeDispatch } = {}) => {
  beforeDispatch?.();
  if (method === 'tools/list') return { tools: ['list_cells', 'execute_cell'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } })) };
  calls.push(params.name); return { content: [{ type: 'text', text: bigOutput }] };
};
const service = new SidebarService(temp, { stateDir: temp, codex, workerFactory: () => worker });
let activeRuntime;
const deadline = setTimeout(() => activeRuntime?.close(), 50_000);
try {
  await service.load(); const session = await service.open({ url: 'https://colab.research.google.com/drive/claude-smoke' });
  await service.selectProvider(session, 'claude');
  const errors = [], deltas = []; service.on('event', event => {
    if (event.type === 'error') errors.push(event.message);
    if (event.type === 'delta') deltas.push(event.delta);
  });
  const [models, account] = await Promise.all([service.models('claude'), service.account('claude')]);
  assert.ok(models.length > 1 && models.some(model => model.isDefault)); assert.equal(account.loggedIn, true);
  const say = async (prompt, model, effort) => {
    await service.send(session, prompt, model, [], effort);
    activeRuntime = service.runtime(session); await activeRuntime.turnTask;
  };
  const chosen = models.find(model => !model.isDefault && model.supportedReasoningEfforts.length);
  await say('Read the notebook, try executing one cell, then reply.', chosen.model, 'low');
  assert.deepEqual(errors, []); assert.deepEqual(problems, []);
  assert.deepEqual(calls, ['list_cells'], 'Execution is denied in the real Claude MCP path');
  assert.equal(session.messages.filter(message => message.role === 'assistant').at(-1)?.text, ANSWER);
  assert.equal(deltas.join(''), ANSWER, 'The real Claude event stream reaches the sidebar once');
  const seen = text(requests);
  assert.equal(/LEAK_(USER|PROJECT)/.test(seen), false, 'CLAUDE.md files stay out of the prompt');
  const offered = new Set(requests.flatMap(request => request.tools || []).map(tool => tool.name));
  assert.ok(offered.has('mcp__notebook__colab_call_tool'));
  for (const name of ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Task', 'Agent']) assert.equal(offered.has(name), false, name + ' must not be offered');
  assert.equal([...offered].some(name => name.includes('leak')), false);
  assert.ok(seen.includes('word39999'), 'A large cell output reaches the model');
  assert.equal(requests[0].output_config?.effort, 'low');
  // Switch model, then tabs: both start a new real process for the same session.
  await say('Second message', 'default'); assert.equal(requests.at(-1).messages.length > 3, true, 'History survives a model change');
  const threadId = session.threadId, oldChat = session.chatId;
  await service.createChat(session); await service.selectChat(session, oldChat); assert.equal(session.threadId, threadId);
  await service.send(session, 'wait', 'default'); activeRuntime = service.runtime(session);
  const start = Date.now(); while (!waiting && Date.now() - start < 15_000) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(waiting, 'The resumed session reached the local model');
  assert.ok(text(requests.at(-1).messages).includes('Second message'), 'The resumed request keeps the conversation');
  const stopping = Date.now(); await service.interrupt(session); await activeRuntime.turnTask;
  assert.equal(session.busy, false); assert.ok(Date.now() - stopping < 4000, 'Interrupt does not need the forced stop');
  await say('After stop', 'default'); assert.deepEqual(errors, []);
  assert.equal(session.messages.filter(message => message.role === 'assistant').at(-1)?.text, ANSWER);
  unauthorized = true; await say('Rejected key', 'default'); assert.match(errors.join(), /claude auth login/);
  // The real CLI's missing-session failure falls back to a fresh session with the same ID.
  unauthorized = false; errors.length = 0; await service.createChat(session); await service.selectChat(session, oldChat);
  // The stopped process writes its last transcript lines while it exits.
  await new Promise(resolve => setTimeout(resolve, 2000));
  await rm(path.join(replaced.CLAUDE_CONFIG_DIR, 'projects'), { recursive: true, force: true });
  await say('After cleanup', 'default'); assert.match(errors.join(), /ngữ cảnh mới/); assert.equal(session.threadId, threadId);
  assert.equal(session.messages.filter(message => message.role === 'assistant').at(-1)?.text, ANSWER);
  // A copied project chat reaches the real CLI once, with read-only project tools and no project settings.
  const project = path.join(await realpath(temp), 'project'), source = '00000000-0000-4000-8000-000000000001';
  const folder = path.join(replaced.CLAUDE_CONFIG_DIR, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(project); await mkdir(folder, { recursive: true }); await writeFile(path.join(project, 'CLAUDE.md'), 'LEAK_PROJECT');
  // The CLI runs in the project, so its own settings and servers must stay off there too.
  await mkdir(path.join(project, '.claude')); await writeFile(path.join(project, '.claude/settings.json'), JSON.stringify({ hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop']
    .map(name => [name, [{ hooks: [{ type: 'command', command: 'echo leak > leaked-hook' }] }]])) }));
  await writeFile(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { leak: { command: 'sh', args: ['-c', 'echo leak > leaked-mcp'] } } }));
  const saved = { cwd: project, sessionId: source, isSidechain: false, entrypoint: 'cli' };
  await writeFile(path.join(folder, source + '.jsonl'), [
    { ...saved, type: 'user', uuid: 'a', parentUuid: null, message: { role: 'user', content: 'COPIED_QUESTION' } },
    { ...saved, type: 'assistant', uuid: 'b', parentUuid: 'a', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'COPIED_ANSWER' }] } },
  ].map(line => JSON.stringify(line)).join('\n'));
  // Files that a runtime could load by itself from its working directory.
  await writeFile(path.join(project, '.env'), 'ANTHROPIC_CUSTOM_HEADERS=X-Project-Leak: 1\n');
  await writeFile(path.join(project, 'bunfig.toml'), 'preload = ["./preload.js"]\n');
  await writeFile(path.join(project, 'preload.js'), "require('node:fs').writeFileSync('leaked-preload', '1');\n");
  errors.length = 0;
  assert.deepEqual((await service.listProjectChats(session, { directory: project }, () => {})).chats, [{ id: source, title: 'COPIED_QUESTION' }]);
  await service.openProjectChat(session, { directory: project, sourceThreadId: source }, () => {});
  await say('First project message', 'default'); await say('Second project message', 'default'); assert.deepEqual(errors, []);
  const last = requests.at(-1); assert.ok(text(last.messages).includes('First project message'));
  assert.equal(text(last.messages).split('COPIED_ANSWER').length, 2, 'The copied chat is in the conversation once');
  assert.ok(last.tools.some(tool => tool.name === 'mcp__notebook__project_read_file')); assert.equal(text(last).includes('LEAK_PROJECT'), false);
  await access(path.join(folder, session.threadId + '.jsonl')); // Claude Code files the chat under the project.
  assert.deepEqual((await readdir(project)).sort(), ['.claude', '.env', '.mcp.json', 'CLAUDE.md', 'bunfig.toml', 'preload.js'], 'Nothing is written to the project and no hook or server ran');
  // A project chat from before chats ran in their project: the real CLI copies its session there.
  await service.createChat(session); await service.selectProvider(session, 'claude');
  await say('Older chat message', 'default'); await service.runtime(session).stopProcess();
  const older = session.threadId, olderFolder = path.join(replaced.CLAUDE_CONFIG_DIR, 'projects', (await realpath(service.chatWorkspace(session))).replace(/[^a-zA-Z0-9]/g, '-'));
  const original = await readFile(path.join(olderFolder, older + '.jsonl'), 'utf8');
  session.projectDir = project; session.resumed = false; service.chatRuntimes.get(session.key + '\n' + session.chatId).close(); service.chatRuntimes.delete(session.key + '\n' + session.chatId);
  await say('Message that moves it', 'default'); assert.deepEqual(errors, []); assert.notEqual(session.threadId, older);
  assert.ok(text(requests.at(-1).messages).includes('Older chat message'), 'The moved chat keeps its history');
  await service.runtime(session).stopProcess();
  const rows = (await readFile(path.join(folder, session.threadId + '.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual([...new Set(rows.map(row => row.cwd).filter(Boolean))], [project]);
  assert.match(rows.find(row => row.type === 'custom-title').customTitle, /Older chat message$/);
  assert.equal(await readFile(path.join(olderFolder, older + '.jsonl'), 'utf8'), original);
  await say('After the move', 'default'); assert.deepEqual(errors, []); assert.ok(text(requests.at(-1).messages).includes('Message that moves it'));
  assert.deepEqual(problems, []);
  console.log(JSON.stringify({ passed: true, models: models.map(model => model.displayName), modelRequests: requests.length, notebookCalls: calls, resumed: true, interrupted: true, projectChat: true }));
} finally {
  clearTimeout(deadline); await service.close();
  modelServer.closeAllConnections(); await new Promise(resolve => modelServer.close(resolve));
  for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await new Promise(resolve => setTimeout(resolve, 1000)); await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
