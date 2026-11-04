import { createServer } from 'node:http';
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const streams = new Set(), waiting = new Map();
const sendEvent = event => { for (const res of streams) res.write('data: ' + JSON.stringify(event) + '\n\n'); };
const json = (res, data) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const server = createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64')) { res.writeHead(401); res.end(); return; }
    const url = new URL(req.url, 'http://localhost');
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    if (url.pathname === '/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"server.connected","properties":{}}\n\n');
      streams.add(res); req.on('close', () => streams.delete(res)); return;
    }
    if (url.pathname === '/provider') return json(res, { all: [
      { id: 'fixture', name: 'Fixture', models: { model: { id: 'model', name: 'Notebook model', capabilities: { toolcall: true }, variants: { low: {}, high: {} } } } },
      { id: 'unconnected', name: 'Unavailable', models: { hidden: { id: 'hidden', name: 'Hidden' } } },
    ], connected: ['fixture'], default: { fixture: 'model' } });
    if (url.pathname === '/config') return json(res, { ...config, model: 'fixture/model' });
    if (url.pathname === '/session' && req.method === 'POST') return json(res, { id: 'ses_' + crypto.randomUUID() });
    const id = url.pathname.split('/')[2];
    if (/^\/session\/[^/]+$/.test(url.pathname)) return json(res, { id });
    if (url.pathname.endsWith('/abort')) { waiting.get(id)?.(); waiting.delete(id); return json(res, true); }
    if (url.pathname.endsWith('/message') && req.method === 'POST') {
      const text = input.parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
      const response = value => json(res, { info: { id: 'assistant', role: 'assistant', sessionID: id },
        parts: [{ id: 'answer', type: 'text', messageID: 'assistant', sessionID: id, text: value }] });
      if (text === 'wait' || text === 'stream-error') {
        waiting.set(id, () => response('Stopped'));
        if (text === 'stream-error') for (const stream of streams) stream.destroy();
        return;
      }
      let answer = 'Hello from OpenCode';
      if (text === 'read' || text === 'execute') {
        const mcp = async (name, args) => {
          const response = await fetch(config.mcp.notebook.url, { method: 'POST', headers: { ...config.mcp.notebook.headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
          return (await response.json()).result;
        };
        await mcp('colab_list_tools', {});
        const result = await mcp('colab_call_tool', { name: text === 'read' ? 'list_cells' : 'execute_cell', arguments: {} });
        answer = result.content.map(p => p.text).join('\n');
      }
      sendEvent({ type: 'message.updated', properties: { info: { id: 'user', sessionID: id, role: 'user' } } });
      sendEvent({ type: 'message.part.updated', properties: { part: { id: 'user-part', sessionID: id, messageID: 'user', type: 'text', text } } });
      sendEvent({ type: 'message.updated', properties: { info: { id: 'assistant', sessionID: id, role: 'assistant' } } });
      sendEvent({ type: 'message.part.delta', properties: { sessionID: id, messageID: 'assistant', partID: 'answer', field: 'text', delta: answer.slice(0, 5) } });
      sendEvent({ type: 'message.part.delta', properties: { sessionID: id, messageID: 'assistant', partID: 'answer', field: 'text', delta: answer.slice(5) } });
      sendEvent({ type: 'message.part.updated', properties: { part: { id: 'answer', sessionID: id, messageID: 'assistant', type: 'text', text: answer } } });
      setTimeout(() => response(answer), 15);
      return;
    }
    res.writeHead(404); res.end();
  } catch (error) { res.writeHead(500); res.end(JSON.stringify({ message: error.message })); }
});
server.listen(0, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + server.address().port));
