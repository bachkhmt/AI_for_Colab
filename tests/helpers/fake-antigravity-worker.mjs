// Speaks the same JSON-line protocol as bridge/antigravity_worker.py without the SDK or a model.
import { createInterface } from 'node:readline';

let config, active;
const out = message => process.stdout.write(JSON.stringify(message) + '\n');
const mcp = async (name, args) => (await (await fetch(config.mcpUrl, { method: 'POST',
  headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;

createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line);
  if (request.op === 'start') { config = request.config; out({ event: 'ready', conversationId: config.conversationId, model: config.model, effort: config.effort }); }
  else if (request.op === 'interrupt') { active?.(); active = null; }
  else if (request.op === 'close') process.exit(0);
  else if (request.op === 'chat') {
    const text = request.parts.map(part => part.text || `[${part.type}]`).join('\n');
    if (text === 'wait') { active = () => out({ event: 'done', turnId: request.turnId, interrupted: true }); return; }
    if (text === 'fail') { out({ event: 'error', turnId: request.turnId, message: 'model unavailable' }); return; }
    let answer = `Hello ${config.model || 'default'} ${config.effort || '-'} ${config.conversationId.length}`;
    if (text === 'read' || text === 'execute') {
      await mcp('colab_list_tools', {});
      const result = await mcp('colab_call_tool', { name: text === 'read' ? 'list_cells' : 'execute_cell', arguments: {} });
      answer = result.content.map(part => part.text).join('\n');
    }
    out({ event: 'delta', turnId: request.turnId, text: answer.slice(0, 5) });
    out({ event: 'delta', turnId: request.turnId, text: answer.slice(5) });
    out({ event: 'done', turnId: request.turnId });
  }
});
