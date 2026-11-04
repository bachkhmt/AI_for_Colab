import { WebSocket } from 'ws';
import { once } from 'node:events';

export const fakeTools = [
  { name: 'list_cells', description: 'List the cells in this notebook', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'update_cell', description: 'Update a cell', inputSchema: { type: 'object', properties: { index: { type: 'integer' }, source: { type: 'string' } } } },
  { name: 'execute_cell', description: 'Execute a cell', inputSchema: { type: 'object', properties: { index: { type: 'integer' } } } },
];

export async function fakeColab(browserUrl, { onCall } = {}) {
  const parameters = new URLSearchParams(new URL(browserUrl).hash.slice(1));
  const token = parameters.get('mcpProxyToken');
  const port = parameters.get('mcpProxyPort');
  const socket = new WebSocket(`ws://localhost:${port}/?access_token=${token}`, 'mcp', { origin: 'https://colab.research.google.com' });
  const calls = [];
  socket.on('message', raw => {
    const request = JSON.parse(raw);
    if (request.id === undefined) return;
    let result;
    if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'FakeColab', version: '1.0.0' } };
    else if (request.method === 'tools/list') result = { tools: fakeTools };
    else if (request.method === 'tools/call') {
      calls.push(request.params);
      const text = request.params.name === 'list_cells' ? 'Cell 0: print("sidebar test")' : `${request.params.name} successful`;
      result = onCall ? onCall(request.params) : { content: [{ type: 'text', text }], isError: false };
      if (result === undefined) return; // Simulate a frontend that never responds.
    } else if (request.method === 'ping') result = {};
    else { socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unknown test method' } })); return; }
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
  });
  await once(socket, 'open');
  return { socket, calls };
}
