import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { dynamicTools } from './policy.mjs';

export const errorText = error => error?.data?.message || error?.message || JSON.stringify(error);

// Loopback MCP endpoint that gives one agent CLI the notebook tools of its own chat, and the
// project file tools when the chat has a project folder.
// Tool calls become the same messages Codex sends, so SidebarService applies one policy.
export class NotebookMcpRuntime extends EventEmitter {
  constructor() {
    super();
    this.pendingTools = new Map(); this.closed = false; this.tools = dynamicTools();
    this.rpc = {
      reply: (id, result) => { this.pendingTools.get(id)?.resolve(result); this.pendingTools.delete(id); },
      rejectRequest: (id, message) => { this.pendingTools.get(id)?.reject(new Error(message)); this.pendingTools.delete(id); },
    };
  }

  async listenMcp() {
    if (!this.mcp) {
      const server = createServer((req, res) => this.handleMcp(req, res).catch(() => { res.writeHead(500); res.end(); }));
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      this.mcp = server;
      if (this.closed) server.close();
    }
    return `http://127.0.0.1:${this.mcp.address().port}/mcp`;
  }

  closeMcp(message) {
    for (const pending of this.pendingTools.values()) pending.reject(new Error(message));
    this.pendingTools.clear();
    this.mcp?.close(); this.mcp?.closeAllConnections();
  }

  mcpTools() { return this.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })); }
  checkToolResult() {}

  async handleMcp(req, res) {
    const expected = Buffer.from(`Bearer ${this.token}`), received = Buffer.from(req.headers.authorization || '');
    if (req.url !== '/mcp' || received.length !== expected.length || !timingSafeEqual(received, expected)) {
      res.writeHead(403); res.end(); return;
    }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    const chunks = []; let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 2_000_000) { res.writeHead(413); res.end(); return; }
      chunks.push(chunk);
    }
    let request;
    try { request = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end(); return; }
    if (request.id === undefined) { res.writeHead(202); res.end(); return; }
    const response = { jsonrpc: '2.0', id: request.id };
    try {
      if (request.method === 'initialize') response.result = { protocolVersion: request.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} }, serverInfo: { name: 'colab-sidebar', version: '0.1.0' } };
      else if (request.method === 'ping') response.result = {};
      else if (request.method === 'tools/list') response.result = { tools: this.mcpTools() };
      else if (request.method === 'tools/call') {
        if (!this.turn || this.turn.interrupted || !this.tools.some(tool => tool.name === request.params?.name)) throw new Error('Lượt chat hoặc công cụ không còn hợp lệ.');
        const id = randomUUID();
        const result = await new Promise((resolve, reject) => {
          this.pendingTools.set(id, { resolve, reject });
          this.emit('message', { id, method: 'item/tool/call', params: { threadId: this.threadId, turnId: this.turn.id,
            tool: request.params.name, arguments: request.params.arguments } });
        });
        this.checkToolResult(result);
        response.result = { isError: !result.success, content: result.contentItems.map(item => item.type === 'inputImage'
          ? { type: 'image', mimeType: item.imageUrl.slice(5, item.imageUrl.indexOf(';')), data: item.imageUrl.split(',')[1] }
          : { type: 'text', text: item.text }) };
      } else { response.error = { code: -32601, message: 'Unsupported MCP method' }; }
    } catch (error) { response.result = { isError: true, content: [{ type: 'text', text: errorText(error) }] }; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(response));
  }

  notify(method, params = {}) { this.emit('message', { method, params: { threadId: this.threadId, turnId: this.turn?.id, ...params } }); }
}
