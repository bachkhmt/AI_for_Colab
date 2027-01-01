// Speaks the subset of the Claude Code stream-json protocol that the bridge uses.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
// Chats run in workspace/claude/<hash>, the catalog in workspace/claude-catalog.
const modeFile = ['../../../fake-mode', '../../fake-mode'].find(file => existsSync(file));
const mode = modeFile ? readFileSync(modeFile, 'utf8') : '';
const configPath = value('--mcp-config');
const server = configPath && JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.notebook;
// A fork reads another session's file and writes under a new ID in the current folder.
const forked = args.includes('--fork-session') && value('--resume');
const sessionId = forked ? value('--session-id') : value('--resume') || value('--session-id');
const transcript = path.resolve(`transcript-${sessionId}.json`);
appendFileSync('launches.jsonl', JSON.stringify({ args, configMode: configPath && statSync(configPath).mode & 0o777, env: {
  CLAUDECODE: process.env.CLAUDECODE, CLAUDE_CODE_SESSION_ID: process.env.CLAUDE_CODE_SESSION_ID, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT } }) + '\n');
const out = message => process.stdout.write(JSON.stringify({ session_id: sessionId, ...message }) + '\n');
if (value('--resume') && !existsSync(forked || transcript)) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, startup_failure_reason: 'resume_target_not_found',
    errors: ['No conversation found with session ID: ' + sessionId] });
  process.exit(1);
}
if (!value('--resume') && value('--session-id') && existsSync(transcript)) { process.stderr.write(`Error: Session ID ${sessionId} is already in use.`); process.exit(1); }
if (mode === 'hang') process.on('SIGTERM', () => {});
const savedText = line => { const content = JSON.parse(line).message?.content; return typeof content === 'string' ? content : content?.map(part => part.text).join(''); };
const history = forked ? readFileSync(forked, 'utf8').trim().split('\n').map(savedText).filter(Boolean)
  : existsSync(transcript) ? JSON.parse(readFileSync(transcript, 'utf8')) : [];
let sequence = 0, interrupted = false;
async function tool(name, args = {}) {
  const response = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }) });
  const { result } = await response.json(); return result.content[0].text;
}
function answer(text) {
  const id = 'msg_' + Date.now() + '_' + ++sequence, stream = event => out({ type: 'stream_event', event, parent_tool_use_id: null });
  stream({ type: 'message_start', message: { id } });
  stream({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  const middle = Math.ceil(text.length / 2);
  for (const part of [text.slice(0, middle), text.slice(middle)]) stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: part } });
  out({ type: 'assistant', uuid: 'u' + sequence, parent_tool_use_id: null, message: { id, content: [{ type: 'text', text }] } });
  stream({ type: 'content_block_stop', index: 1 });
  out({ type: 'result', subtype: 'success', is_error: false, result: text });
}
async function prompt(content) {
  const texts = content.filter(part => part.type === 'text').map(part => part.text), text = texts.at(-1);
  interrupted = false;
  history.push(...texts); writeFileSync(transcript, JSON.stringify(history));
  out({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'notebook', status: mode === 'mcp-failed' ? 'failed' : 'connected' }] });
  if (text === 'crash') process.exit(7);
  if (text === 'wait' || text === 'stubborn') return;
  if (text === 'auth-retry') { for (const attempt of [1, 2, 3]) out({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, error: 'authentication_failed' }); return; }
  if (text === 'limit') {
    out({ type: 'assistant', error: 'rate_limit', message: { id: 'x', content: [{ type: 'text', text: 'You have hit your limit' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'You have hit your limit' }); return;
  }
  if (text === 'compact') { out({ type: 'system', subtype: 'status', status: 'compacting' }); out({ type: 'system', subtype: 'compact_boundary' }); }
  if (text === 'permission') { out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash' } }); return; }
  if (text === 'image') { answer(JSON.stringify(content.find(part => part.type === 'image').source)); return; }
  if (text === 'history') { answer(history.join('|')); return; }
  if (text.startsWith('project ')) { out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'tool-message' } }, parent_tool_use_id: null }); answer(await tool('project_read_file', { path: text.slice(8) })); return; }
  if (text === 'tools') {
    const response = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/list' }) });
    answer((await response.json()).result.tools.map(item => item.name).join()); return;
  }
  if (text === 'read' || text === 'execute') {
    await tool('colab_list_tools');
    const result = await tool('colab_call_tool', { name: text === 'read' ? 'list_cells' : 'execute_cell', arguments: {} });
    if (!interrupted) answer(result);
    return;
  }
  answer('Hello from Claude');
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'user') { prompt(message.message.content); return; }
  if (message.type === 'control_response') { answer('denied: ' + message.response.subtype); return; }
  const { subtype } = message.request, reply = response => out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
  if (subtype === 'rename_session') { appendFileSync('titles.jsonl', JSON.stringify({ sessionId, title: message.request.title }) + '\n'); reply({}); return; }
  if (subtype === 'initialize') {
    if (mode === 'hang') return;
    const levels = ['low', 'medium', 'high'];
    reply({ account: mode === 'logged-out' ? { tokenSource: 'none', apiProvider: 'firstParty' } : { email: 'person@example.com', subscriptionType: 'max' },
      models: [
        { value: 'default', resolvedModel: 'claude-big-9', displayName: 'Default (recommended)', description: 'Use the default model', supportsEffort: true, supportedEffortLevels: levels },
        { value: 'big', resolvedModel: 'claude-big-9', displayName: 'Big', description: 'Big 9 · Everyday work', supportsEffort: true, supportedEffortLevels: levels },
        { value: 'small', resolvedModel: 'claude-small-9', displayName: 'Small', description: 'Fast model for tests', supportsEffort: false },
      ] });
  } else if (subtype === 'interrupt') {
    if (history.at(-1) === 'stubborn') return;
    interrupted = true; reply({}); out({ type: 'result', subtype: 'error_during_execution', is_error: true });
  }
}).on('close', () => {
  if (mode === 'hang') { setInterval(() => {}, 1000); return; }
  if (mode !== 'slow-exit') process.exit(0);
  setTimeout(() => { history.push('flushed'); writeFileSync(transcript, JSON.stringify(history)); process.exit(0); }, 400);
});
