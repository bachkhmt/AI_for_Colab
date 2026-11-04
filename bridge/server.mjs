import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { SidebarService } from './runtime.mjs';
import { MAX_ATTACHMENT_PAYLOAD } from './attachments.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stateDir = process.env.COLAB_CODEX_STATE_DIR || path.join(root, '.state');
const config = JSON.parse(await readFile(path.join(stateDir, 'config.json'), 'utf8').catch(() => { throw new Error('Run npm run setup first.'); }));
const service = new SidebarService(root, { stateDir });
await service.load();
service.on('serviceError', error => console.error('[service]', error.message));

function validToken(value) {
  if (typeof value !== 'string') return false;
  const a = Buffer.from(value), b = Buffer.from(config.token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = http.createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ name: 'colab-codex-sidebar', version: '0.1.0' }));
  } else { response.writeHead(404); response.end(); }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_ATTACHMENT_PAYLOAD });
server.on('upgrade', (request, socket, head) => {
  const origin = request.headers.origin;
  if (request.url !== '/bridge' || (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) || request.headers.host !== `127.0.0.1:${config.port}`) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
  }
  wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request));
});

const clients = new Set();
const send = (ws, value) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value)); };
service.on('event', event => { for (const client of clients) if (client.session?.key === event.key) send(client.ws, { event }); });
wss.on('connection', (ws, request) => {
  const client = { ws, authenticated: false, session: null };
  const timer = setTimeout(() => ws.close(1008, 'Authentication timeout'), 5000);
  clients.add(client);
  ws.on('error', () => {});
  ws.on('close', () => { clearTimeout(timer); clients.delete(client); service.release(client.session, client); });
  ws.on('message', async data => {
    let message;
    try {
      message = JSON.parse(data.toString());
      const { id, method, params = {} } = message;
      if (!client.authenticated) {
        if (method !== 'auth' || !validToken(params.token)) { ws.close(1008, 'Invalid pairing key'); return; }
        clearTimeout(timer); client.authenticated = true; send(ws, { id, result: { version: '0.1.0', attachments: true } }); return;
      }
      let result;
      if (method === 'shutdown' && !request.headers.origin) { send(ws, { id, result: {} }); setImmediate(shutdown); return; }
      if (method === 'bind') {
        const next = service.bind(params);
        if (client.session !== next) service.release(client.session, client);
        client.session = next; result = service.snapshot(next);
      }
      else if (method === 'unbind') { service.release(client.session, client); client.session = null; result = {}; }
      else if (method === 'models') {
        const response = await service.codex.request('model/list', {});
        result = response.data.map(({ id, model, displayName, isDefault, defaultReasoningEffort, supportedReasoningEfforts }) =>
          ({ id, model, displayName, isDefault, defaultReasoningEffort, supportedReasoningEfforts }));
      } else if (method === 'account') {
        const response = await service.codex.request('account/read', { refreshToken: false });
        result = { loggedIn: Boolean(response.account), type: response.account?.type, plan: response.account?.planType };
      } else {
        const session = client.session;
        if (!session) throw new Error('Chọn notebook trước.');
        if (method === 'connect') result = await service.connect(session, url => send(ws, { event: { key: session.key, type: 'colab/open', url } }), client);
        else if (method === 'send') {
          if (params.notebookKey && params.notebookKey !== session.key) throw new Error('Notebook đã thay đổi. Hãy gửi lại tin nhắn.');
          result = await service.send(session, params.text, params.model, params.attachments, params.effort);
        }
        else if (method === 'interrupt') result = await service.interrupt(session);
        else if (method === 'reset') result = await service.reset(session);
        else if (method === 'execution') { session.allowExecution = params.enabled === true; service.publish(session); result = { enabled: session.allowExecution }; }
        else if (method === 'status') { if (session.worker && !session.connecting && !session.busy) await service.listTools(session, { refresh: true }); result = service.snapshot(session); }
        else throw new Error(`Unknown method: ${method}`);
      }
      send(ws, { id, result });
    } catch (error) { send(ws, { id: message?.id, error: { message: error.message } }); }
  });
});

server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? 'Bridge is already running on port ' + config.port : error.message); service.close(); process.exit(1); });
server.listen(config.port, '127.0.0.1', () => console.log(`Colab Codex Sidebar ready: http://127.0.0.1:${config.port}/health\nLoad the extension/ folder in Chrome. Press Ctrl+C to stop.`));
let closing = false;
function shutdown() {
  if (closing) return; closing = true;
  for (const client of clients) client.ws.close(1001, 'Bridge stopped');
  service.close(); wss.close(); server.close();
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
if (process.connected) process.on('disconnect', shutdown);
