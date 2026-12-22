// A stateful OpenCode server for both API versions (last argument: 1 or 2). Sessions are kept in
// the chat's working directory, like the real database, so they survive a restart.
import { createServer } from 'node:http';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const v2 = process.argv.includes('2'), config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const mcp = v2 ? config.mcp?.servers.notebook : config.mcp?.notebook;
const mode = () => existsSync('../../../fake-opencode-mode') ? readFileSync('../../../fake-opencode-mode', 'utf8') : '';
const file = id => `fake-${id}.json`;
const load = id => JSON.parse(readFileSync(file(id), 'utf8')), save = (id, session) => writeFileSync(file(id), JSON.stringify(session));
appendFileSync('launches.jsonl', JSON.stringify(v2 ? [config.permissions, config.agents['colab-sidebar'].permissions] : [config.permission, config.agent['colab-sidebar'].permission]) + '\n');
const streams = new Set(), send = event => { for (const res of streams) res.write('data: ' + JSON.stringify(event) + '\n\n'); };
async function rpc(method, params) {
  const response = await fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await response.json()).result;
}
async function answer(session, text) {
  if (text === 'seen') return { text: session.messages.map(message => message.text).filter(Boolean).join('\n=====\n') };
  if (text === 'tools') return { text: (await rpc('tools/list')).tools.map(tool => tool.name).join() };
  const [name, input] = text === 'read' ? ['colab_call_tool', { name: 'list_cells', arguments: {} }] : text.startsWith('page ') ? ['handoff_read', { page: Number(text.slice(5)) }]
    : text.startsWith('file ') ? ['project_read_file', { path: text.slice(5) }] : [];
  if (!name) return { text: 'Hello from OpenCode' };
  const result = await rpc('tools/call', { name, arguments: input }), output = result.content.map(item => item.text).join('\n');
  return { text: 'Used ' + name + ': ' + output.slice(0, 200), tool: { name, input, output: output + ' NATIVE_ONLY_OUTPUT' } };
}
const v2Message = ({ role, synthetic, text, tool }, index) => ({ id: 'msg_' + index, time: { created: index }, ...(role === 'user' ? { type: synthetic ? 'synthetic' : 'user', text }
  : { type: 'assistant', content: [{ type: 'reasoning', text: 'PRIVATE_REASONING' }, ...(tool ? [{ type: 'tool', id: 'call', name: 'notebook_' + tool.name,
    state: { status: 'completed', input: tool.input, content: [{ type: 'text', text: tool.output }] } }] : []), { type: 'text', text }] }) });
const v1Message = ({ role, synthetic, text, tool }, index) => ({ info: { id: 'msg_' + index, role }, parts: [...(role === 'assistant' ? [{ type: 'reasoning', text: 'PRIVATE_REASONING' }] : []),
  ...(tool ? [{ type: 'tool', tool: 'notebook_' + tool.name, state: { status: 'completed', input: tool.input, output: tool.output } }] : []), { type: 'text', text, ...(synthetic ? { synthetic } : {}) }] });

const server = createServer(async (req, res) => {
  const json = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  try {
    const url = new URL(req.url, 'http://localhost'), route = v2 ? url.pathname.replace(/^\/api/, '') : url.pathname;
    let body = ''; for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    if (route === '/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"type":"server.connected","properties":{},"data":{}}\n\n');
      streams.add(res); req.on('close', () => streams.delete(res)); return;
    }
    if (route === '/session') {
      const id = 'ses_' + crypto.randomUUID(); save(id, { permission: input.permissions || input.permission, messages: [] });
      return json(v2 ? { data: { id } } : { id });
    }
    const [, , id, action] = route.split('/');
    if (!existsSync(file(id))) return json({ message: 'Session not found' }, 404);
    const session = load(id);
    if (!action) { if (req.method === 'DELETE') appendFileSync('deleted.txt', id + '\n'); return json(v2 ? { data: { id } } : { id }); }
    if (action === 'abort' || action === 'interrupt' || action === 'model') return json({});
    if (action === 'message' && req.method === 'GET') {
      if (mode() === 'history-error') return json({ message: 'History unavailable' }, 500);
      if (!v2) return json(session.messages.map(v1Message).slice(-(Number(url.searchParams.get('limit')) || Infinity)));
      // Two messages a page, newest first.
      const end = Number(url.searchParams.get('cursor') ?? session.messages.length), start = Math.max(0, end - 2);
      return json({ data: session.messages.map(v2Message).slice(start, end).reverse(), cursor: { next: start ? String(start) : null } });
    }
    const context = action === 'synthetic' || input.noReply;
    if (context && mode() === 'context-error') return json({ message: 'Context refused' }, 500);
    if (action === 'synthetic') {
      session.messages.push({ role: 'user', synthetic: true, text: input.text }); save(id, session);
      return json({ data: { id: input.id } });
    }
    const text = v2 ? input.text : input.parts.map(part => part.text).join('\n');
    // Version 1 may drop the synthetic mark, so the text itself must be recognized too.
    if (context) { session.messages.push({ role: 'user', text }); save(id, session); return json({ info: {}, parts: [] }); }
    session.messages.push({ role: 'user', text });
    const reply = await answer(session, text); session.messages.push({ role: 'assistant', ...reply }); save(id, session);
    if (!v2) return json({ info: { id: 'assistant', role: 'assistant', sessionID: id }, parts: [{ id: 'answer-' + session.messages.length, type: 'text', text: reply.text }] });
    json({ data: { id: 'accepted' } });
    const data = { sessionID: id, assistantMessageID: 'answer-' + session.messages.length, ordinal: 0 };
    send({ type: 'session.text.ended', data: { ...data, text: reply.text } }); send({ type: 'session.execution.succeeded', data });
  } catch (error) { json({ message: error.message }, 500); }
});
server.listen(0, '127.0.0.1', () => console.log((v2 ? '' : 'opencode ') + 'server listening on http://127.0.0.1:' + server.address().port));
