import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { SidebarService, PROVIDERS, PROJECT_PROVIDERS } from './runtime.mjs';
import { MAX_ATTACHMENT_PAYLOAD } from './attachments.mjs';
import { encodeWork, sendBounded } from './work-stream.mjs';
import { acquireProcessLock } from './process-lock.mjs';
import { IdleShutdown } from './idle-shutdown.mjs';
import { projectIdentity } from './bridge-control.mjs';
import { protectInstallation } from './private-files.mjs';
import { chooseFolder, folderDialogSupported } from './folder-dialog.mjs';
import { claudeDesktopSupported } from './claude-desktop.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stateDir = process.env.COLAB_CODEX_STATE_DIR || path.join(root, '.state');
const config = JSON.parse(await readFile(path.join(stateDir, 'config.json'), 'utf8').catch(() => { throw new Error('Run npm run setup first.'); }));
const serverLock = await acquireProcessLock(path.join(stateDir, 'bridge.lock'));
if (!serverLock) { console.log('Bridge is already running for this installation.'); process.exit(0); }
for (const error of await protectInstallation(root, stateDir)) console.error('[permissions]', error.message);
const instanceId = randomUUID();
const managed = process.env.COLAB_CODEX_AUTOSTART === '1';
const service = new SidebarService(root, { stateDir });
await service.load();
// Local time, so that a lost connection can be matched with what the user was doing.
const log = message => console.log(`${new Date().toLocaleString('sv-SE')} ${message}`);
service.on('notebook', ({ type, title, reason }) => log(`[notebook] ${type === 'connected' ? 'Đã kết nối' : 'Đã ngắt'} ${JSON.stringify(title)}${reason ? ': ' + reason : ''}`));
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
let closing = false, stopRequested = false;
const send = (ws, value) => sendBounded(ws, JSON.stringify(value));
const busy = () => [...service.sessions.values()].some(session => session.busy || session.pendingTools || session.pendingSend || session.connecting || session.loading || session.switching);
const sidebarCount = () => [...clients].filter(client => client.authenticated && client.origin && client.ws.readyState === WebSocket.OPEN).length;
const idleMs = Number(process.env.COLAB_CODEX_IDLE_MS) || 120_000;
const idle = managed ? new IdleShutdown({ idleMs, clients: sidebarCount,
  busy: () => busy() || Boolean(service.saving || service.dirty), stop: () => shutdown('idle') }) : null;
service.on('event', event => {
  const serialized = new Map();
  for (const client of clients) {
    if (client.session?.key !== event.key) continue;
    const update = event.type === 'work' && client.workDelta ? encodeWork(event, client.workStreams) : event;
    const variant = update.type + ':' + (update.baseRevision ?? 'full');
    if (!serialized.has(variant)) serialized.set(variant, JSON.stringify({ event: update }));
    sendBounded(client.ws, serialized.get(variant));
  }
});
wss.on('connection', (ws, request) => {
  const client = { ws, origin: request.headers.origin, authenticated: false, session: null, workStreams: new Map(), closed: new AbortController() };
  const timer = setTimeout(() => ws.close(1008, 'Authentication timeout'), 5000);
  clients.add(client);
  ws.on('error', () => {});
  ws.on('close', code => {
    clearTimeout(timer); clients.delete(client); client.closed.abort();
    // Chrome sends 1001 when the panel closes. Any other code is a dropped or replaced socket.
    if (code === 1001) service.release(client.session, client); else service.holdConnection(client.session, client);
    service.detach(client.session, client);
  });
  ws.on('message', async data => {
    let message;
    try {
      message = JSON.parse(data.toString());
      const { id, method, params = {} } = message;
      if (!client.authenticated) {
        if (method !== 'auth' || !validToken(params.token)) { ws.close(1008, 'Invalid pairing key'); return; }
        clearTimeout(timer); client.authenticated = true; client.workDelta = params.capabilities?.workDelta === true;
        client.chatTabs = params.capabilities?.chatTabs === true;
        client.panelId = /^[\w-]{16,64}$/.test(params.capabilities?.panelId) ? params.capabilities.panelId : null;
        send(ws, { id, result: { version: '0.1.0', attachments: true, workDelta: true, chatTabs: true, projectChats: 2, projectProviders: PROJECT_PROVIDERS, folderDialog: folderDialogSupported(), claudeDesktop: claudeDesktopSupported(), chatClose: true, providerHandoff: true, handoffProviders: Object.keys(PROVIDERS), compactChat: true, providers: true, providerList: Object.keys(PROVIDERS), bridgeControl: true, managed } }); return;
      }
      let result;
      if (method === 'bridge/status') {
        send(ws, { id, result: { instanceId, projectId: projectIdentity(root), managed, stopping: closing || stopRequested, busy: busy(), sidebars: sidebarCount() } }); return;
      }
      if (method === 'bridge/stop' || (method === 'shutdown' && !request.headers.origin)) {
        if (params.reason !== undefined && !['user', 'restart'].includes(params.reason)) throw new Error('Lý do dừng bridge không hợp lệ.');
        if (closing || stopRequested) { send(ws, { id, result: { stopped: true } }); return; }
        if (busy()) throw new Error('Có phiên đang xử lý. Dừng lượt chat hoặc chờ kết nối hoàn tất trước khi dừng bridge.');
        stopRequested = true;
        send(ws, { id, result: { stopped: true } }); setImmediate(() => shutdown(params.reason === 'restart' ? 'restart' : 'user')); return;
      }
      if (closing || stopRequested) throw new Error('Bridge đang dừng.');
      if (method === 'bind') {
        const next = service.bind(params);
        if (client.session !== next) { client.bindingId = (client.bindingId || 0) + 1; service.release(client.session, client, 'navigated'); service.detach(client.session, client); }
        client.session = next;
        service.adoptConnection(next, client);
        const generation = client.bindGeneration = (client.bindGeneration || 0) + 1;
        await service.open(params, client);
        if (generation !== client.bindGeneration || ws.readyState !== WebSocket.OPEN) throw new Error('Notebook đã thay đổi.');
        result = service.snapshot(next);
      }
      else if (method === 'unbind') {
        client.bindGeneration = (client.bindGeneration || 0) + 1; client.bindingId = (client.bindingId || 0) + 1;
        service.release(client.session, client, 'navigated'); service.detach(client.session, client); client.session = null; result = {};
      }
      else if (method === 'models') {
        const response = await service.models(params.provider);
        result = response.map(({ id, model, displayName, isDefault, defaultReasoningEffort, supportedReasoningEfforts }) =>
          ({ id, model, displayName, isDefault, defaultReasoningEffort, supportedReasoningEfforts }));
      } else if (method === 'account') {
        result = await service.account(params.provider);
      } else if (method === 'folder/choose') {
        result = { directory: await chooseFolder(params.directory, { signal: client.closed.signal }) };
      } else {
        const session = client.session;
        if (!session) throw new Error('Chọn notebook trước.');
        if (!session.messages || session.loading) throw new Error('Đang tải lịch sử notebook. Chờ một chút rồi thử lại.');
        service.checkChat(session, params);
        if (session.chatTabs.length > 1 && ['send', 'connect', 'interrupt', 'execution', 'reset', 'chat/new', 'chat/select', 'chat/close', 'project/open', 'provider/select', 'claude/desktop'].includes(method) &&
            (!client.chatTabs || params.chatId === undefined || params.chatGeneration === undefined)) {
          throw new Error('Tải lại tiện ích để thao tác đúng tab chat hiện tại.');
        }
        if (method.startsWith('chat/') && !client.chatTabs) throw new Error('Tải lại tiện ích để dùng nhiều tab chat.');
        if (method === 'connect') result = await service.connect(session, url => send(ws, { event: { key: session.key, type: 'colab/open', url } }), client);
        else if (method === 'send') {
          if (params.notebookKey && params.notebookKey !== session.key) throw new Error('Notebook đã thay đổi. Hãy gửi lại tin nhắn.');
          if (service.provider(session) !== 'codex' && params.provider === undefined) throw new Error('Tải lại tiện ích để gửi đúng nhà cung cấp hiện tại.');
          result = await service.send(session, params.text, params.model, params.attachments, params.effort, params.provider);
        }
        else if (method === 'interrupt') result = await service.interrupt(session);
        else if (method === 'reset') result = await service.reset(session);
        else if (method === 'chat/new') result = await service.createChat(session);
        else if (method === 'chat/select') result = await service.selectChat(session, params.targetChatId);
        else if (method === 'chat/close') result = await service.closeChat(session, params.targetChatId);
        else if (method === 'project/list' || method === 'project/open' || method === 'chat/handoff' || method === 'claude/desktop') {
          // Binding the same notebook again, for example after a title change, keeps the request valid.
          const binding = client.bindingId;
          const checkBinding = () => {
            if (!client.chatTabs || client.session !== session || client.bindingId !== binding || ws.readyState !== WebSocket.OPEN ||
                params.notebookKey !== session.key || params.chatId !== session.chatId || params.chatGeneration !== session.chatGeneration) {
              throw new Error('Notebook hoặc tab chat đã thay đổi. Thử lại từ tab hiện tại.');
            }
          };
          checkBinding();
          if (method === 'claude/desktop') result = await service.openClaudeDesktop(session, checkBinding);
          else if (method === 'chat/handoff') result = await service.handoffChat(session, params.provider, checkBinding);
          else result = method === 'project/list' ? await service.listProjectChats(session, params, checkBinding)
            : await service.openProjectChat(session, params, checkBinding);
        }
        else if (method === 'provider/select') {
          if (!client.chatTabs) throw new Error('Tải lại tiện ích để chuyển nhà cung cấp.');
          result = await service.selectProvider(session, params.provider);
        }
        else if (method === 'execution') { session.allowExecution = params.enabled === true; service.publish(session); result = { enabled: session.allowExecution }; }
        else if (method === 'status') result = await service.status(session);
        else if (method === 'history') result = service.history(session, params);
        else if (method === 'work/snapshot') {
          const message = session.messages.find(item => item.id === params.groupId && item.role === 'activity');
          if (!message) throw new Error('Nhóm hoạt động đã hết hạn trong lịch sử.');
          client.workStreams.delete(message.id);
          if (client.workDelta) encodeWork({ key: session.key, type: 'work', message }, client.workStreams);
          result = { key: session.key, chatId: session.chatId, chatGeneration: session.chatGeneration, threadId: session.threadId, message };
        }
        else throw new Error(`Unknown method: ${method}`);
      }
      send(ws, { id, result });
    } catch (error) { send(ws, { id: message?.id, error: { message: error.message } }); }
  });
});

server.on('error', async error => {
  console.error(error.code === 'EADDRINUSE' ? 'Bridge is already running on port ' + config.port : error.message);
  idle?.close(); await service.close(); await serverLock.release(); process.exit(1);
});
server.listen(config.port, '127.0.0.1', () => log(`Colab Codex Sidebar ready: http://127.0.0.1:${config.port}/health\nLoad the extension/ folder in Chrome. Press Ctrl+C to stop.`));
async function shutdown(reason = 'user') {
  if (closing) return; closing = true;
  log(`Bridge đang dừng (${reason})`);
  idle?.close();
  for (const client of clients) if (client.authenticated) send(client.ws, { event: { type: 'bridge/stopping', reason } });
  for (const client of clients) client.ws.close(1001, 'Bridge stopped');
  const deadline = setTimeout(() => process.exit(1), 10_000).unref();
  await service.close();
  await Promise.all([new Promise(resolve => wss.close(resolve)), new Promise(resolve => server.close(resolve))]);
  await serverLock.release();
  if (process.connected) process.disconnect();
  clearTimeout(deadline);
}
process.on('SIGINT', () => shutdown()); process.on('SIGTERM', () => shutdown());
if (process.connected) process.on('disconnect', () => shutdown());
