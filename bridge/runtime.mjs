import { spawn } from 'node:child_process';
import { readFile, mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { JsonProcess } from './protocol.mjs';
import { decodeAttachments } from './attachments.mjs';
import { AttachmentProcessor } from './attachment-processor.mjs';
import { colabConnectionUrl, notebookIdentity, notebookInstructions, dynamicTools, requiresExecution, colabAccessError } from './policy.mjs';
import { CONNECTION_TIMEOUT_MS } from '../extension/connection-policy.js';
import { imageTypes } from '../extension/attachment-formats.js';
import { describeTool, describeItem, startWork, finishWork, finishTurnWork } from './activity.mjs';
import { SessionStore } from './session-store.mjs';
import { OpenCodeRuntime } from './opencode-runtime.mjs';
import { ClaudeRuntime } from './claude-runtime.mjs';
import { createHash } from 'node:crypto';
import { resolveMacExecutable } from './executables.mjs';
import { checkProjectDirectory, listProjectChats, projectCodexConfig, projectDirectory, projectTools, readProjectTool, readProjectTranscript } from './project-chat.mjs';

export const COLAB_PACKAGE = 'git+https://github.com/googlecolab/colab-mcp@b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1';
// These native wheels failed to load on macOS arm64 with Python 3.14.
const COLAB_MAC_ARM_DEPENDENCIES = [
  '--with', 'pydantic-core!=2.50.5',
  '--with', 'charset-normalizer!=3.5.3',
  '--with', 'pyyaml!=6.0.4',
  '--with', 'cffi!=2.1.1',
];
// Gatekeeper re-checks native libraries in every new uv environment launched under Chrome.
// A fixed resolution keeps reusing the approved environment instead of rebuilding on each release.
const COLAB_MAC_EXCLUDE_NEWER = '2026-12-18T00:00:00Z';
export function colabWorkerArguments(root, { platform = process.platform, arch = process.arch } = {}) {
  const pinned = platform === 'darwin' ? ['--exclude-newer', COLAB_MAC_EXCLUDE_NEWER, ...(arch === 'arm64' ? COLAB_MAC_ARM_DEPENDENCIES : [])] : [];
  return ['--from', COLAB_PACKAGE, ...pinned, 'python', path.join(root, 'bridge/colab_worker.py')];
}
const RECONNECT_MESSAGE = 'Kết nối notebook đã ngắt hoặc hết thời gian chờ. Bấm "Kết nối notebook" trong sidebar. Không tự thử lại công cụ. Nếu vừa sửa hoặc chạy cell, thao tác có thể đã hoàn tất; hãy kiểm tra trạng thái trước khi lặp lại.';
const isColabDisconnect = error => ['COLAB_TIMEOUT', 'RPC_TIMEOUT', 'COLAB_DISCONNECTED', 'COLAB_OUTPUT_TOO_LARGE'].includes(error?.code);
const HISTORY_LIMIT = 300;
const HISTORY_PAGE_SIZE = 50;

function getCellsContent(result) {
  const { content, structuredContent } = result;
  if (result.isError || !Array.isArray(structuredContent?.cells) || !structuredContent.cells.some(cell => cell?.outputs?.length)) return content;
  // Colab returns the same notebook JSON as both structured data and text.
  const json = JSON.stringify(structuredContent);
  const textIndex = content?.findIndex(item => item.type === 'text' && item.text === json);
  if (textIndex === undefined || textIndex < 0) return content;
  const images = [];
  const cells = structuredContent.cells.map(cell => {
    if (!Array.isArray(cell?.outputs)) return cell;
    const outputs = cell.outputs.map(output => {
      const mimeType = Object.values(imageTypes).find(type => typeof output?.data?.[type] === 'string');
      if (!mimeType) return output;
      const base64 = output.data[mimeType].replace(/\s/g, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) return output;
      const data = { ...output.data };
      delete data[mimeType];
      images.push({ type: 'image', mimeType, data: Buffer.from(base64, 'base64').toString('base64') });
      return { ...output, data, attachedImage: images.length };
    });
    return { ...cell, outputs };
  });
  if (!images.length) return content;
  const text = JSON.stringify({ ...structuredContent, cells });
  return [...content.slice(0, textIndex), { type: 'text', text }, ...images, ...content.slice(textIndex + 1)];
}

export async function findExecutable(name) {
  if (name === 'codex' && process.env.CODEX_BINARY) return process.env.CODEX_BINARY;
  if (name === 'uvx' && process.env.UVX_BINARY) return process.env.UVX_BINARY;
  if (process.platform === 'darwin') return resolveMacExecutable(name);
  if (process.platform === 'win32') {
    const { execFile } = await import('node:child_process');
    const candidates = await new Promise(resolve => execFile('where.exe', [name], { windowsHide: true }, (error, stdout) => resolve(error ? [] : stdout.trim().split(/\r?\n/))));
    const executable = candidates.find(item => /\.exe$/i.test(item));
    if (executable) return executable;
    const local = process.env.LOCALAPPDATA || path.join(homedir(), 'AppData/Local');
    const parent = name === 'codex' ? path.join(local, 'OpenAI/Codex/bin') : path.join(local, 'Programs/Python');
    const subdirectories = await readdir(parent, { withFileTypes: true }).catch(() => []);
    const paths = subdirectories.filter(item => item.isDirectory()).map(item =>
      name === 'codex' ? path.join(parent, item.name, 'codex.exe') : path.join(parent, item.name, 'Scripts/uvx.exe'));
    if (name === 'uvx') paths.push(path.join(homedir(), '.local/bin/uvx.exe'));
    const found = (await Promise.all(paths.map(async file => ({ file, time: (await stat(file).catch(() => null))?.mtimeMs })))).filter(item => item.time);
    if (found.length) return found.sort((a, b) => b.time - a.time)[0].file;
  }
  return name;
}

async function isolatedOverrides() {
  const configPath = path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'config.toml');
  let config = '';
  try { config = await readFile(configPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const overrides = ['notify=[]', 'features.shell_tool=false', 'features.multi_agent=false'];
  // Disable unrelated integrations in this child only. Never modify global config.
  for (const match of config.matchAll(/^\[mcp_servers\.([^\].]+)\]\s*$/gm)) overrides.push(`mcp_servers.${match[1]}.enabled=false`);
  for (const match of config.matchAll(/^\[plugins\.([^\]]+)\]\s*$/gm)) {
    if (!match[1].includes('.mcp_servers.')) overrides.push(`plugins.${match[1]}.enabled=false`);
  }
  return overrides.flatMap(value => ['-c', value]);
}

export const PROVIDERS = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude' };

export class CodexRuntime extends EventEmitter {
  async start() {
    if (this.starting) return this.starting;
    if (this.initialized && this.rpc && !this.rpc.closed) return this;
    this.starting = (async () => {
      const command = await findExecutable('codex');
      const env = { ...process.env };
      // This is its own client, not a child agent of the desktop conversation.
      delete env.CODEX_THREAD_ID;
      delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
      const child = spawn(command, ['app-server', '--listen', 'stdio://', ...await isolatedOverrides()], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
      this.rpc = new JsonProcess(child);
      this.rpc.on('message', message => this.emit('message', message));
      this.rpc.on('exit', code => { this.initialized = false; this.emit('exit', code); });
      await this.rpc.request('initialize', { clientInfo: { name: 'colab_codex_sidebar', title: 'Colab Codex Sidebar', version: '0.1.0' }, capabilities: { experimentalApi: true } });
      this.rpc.notify('initialized');
      this.initialized = true;
      return this;
    })();
    try { return await this.starting; }
    catch (error) { this.rpc?.close(); throw error; }
    finally { this.starting = null; }
  }
  async request(method, params, timeout) { await this.start(); return this.rpc.request(method, params, timeout); }
  close() { this.rpc?.close(); }
}

export class ColabWorker extends EventEmitter {
  constructor(root, { stateDir = path.join(root, '.state'), timeouts = {} } = {}) {
    super(); this.root = root;
    // Start with a clean cache on macOS because older caches can contain rejected native libraries.
    this.uvCacheDir = path.join(stateDir, process.platform === 'darwin' ? 'uv-cache-macos' : 'uv-cache');
    this.timeouts = { discovery: 8000, read: 20_000, getCells: 90_000, execution: 120_000, connection: 75_000, fallback: 2000, ...timeouts };
    this.requestChain = Promise.resolve();
  }
  async start() {
    if (this.closed) throw new Error(RECONNECT_MESSAGE);
    if (this.starting) return this.starting;
    if (this.rpc && !this.rpc.closed) return this;
    this.starting = (async () => {
      const uvx = await findExecutable('uvx');
      if (this.closed) throw new Error(RECONNECT_MESSAGE);
      const child = spawn(uvx, colabWorkerArguments(this.root), {
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        env: {
          ...process.env,
          UV_CACHE_DIR: process.env.UV_CACHE_DIR || this.uvCacheDir,
          PYTHONUTF8: '1',
          PYTHONUNBUFFERED: '1',
        },
      });
      this.rpc = new JsonProcess(child);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error('Colab MCP startup timed out. Check uvx / Python installation.')); this.rpc.close(); }, 120_000);
        this.rpc.on('message', message => {
          if (message.method === 'ready') { clearTimeout(timer); resolve(); }
          else this.emit('message', message);
        });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', () => { clearTimeout(timer); reject(new Error(this.rpc.stderr.slice(-1800) || 'Colab worker exited')); this.emit('exit'); });
      });
      return this;
    })();
    try { return await this.starting; } finally { this.starting = null; }
  }
  async request(method, params = {}, { beforeDispatch } = {}) {
    await this.start();
    const rpc = this.rpc;
    const operation = this.requestChain.then(async () => {
      if (this.closed || rpc.closed || this.rpc !== rpc) throw new Error(RECONNECT_MESSAGE);
      beforeDispatch?.();
      const timeoutMs = method === 'tools/list' ? this.timeouts.discovery
        : params.name === 'open_colab_browser_connection' ? this.timeouts.connection
        : params.name === 'get_cells' ? this.timeouts.getCells
        : requiresExecution({ name: params.name || '' }) ? this.timeouts.execution : this.timeouts.read;
      try {
        const result = await rpc.request(method, { ...params, timeoutMs }, timeoutMs + this.timeouts.fallback);
        const blocked = colabAccessError(result);
        if (blocked) throw blocked;
        return result;
      } catch (error) {
        const blocked = colabAccessError(error);
        if (blocked) { this.close(); throw blocked; }
        if (!isColabDisconnect(error)) throw error;
        this.close();
        if (error.code === 'COLAB_OUTPUT_TOO_LARGE') {
          throw Object.assign(new Error('Output vượt giới hạn 8 MiB của kết nối MCP. Bấm "Kết nối notebook", rồi thử đọc một ảnh nhỏ hơn hoặc đính kèm ảnh trong chat.'), { code: error.code });
        }
        if (error.code === 'COLAB_DISCONNECTED') {
          throw Object.assign(new Error('Tab Colab đã đóng kết nối MCP. Bấm "Kết nối notebook" trong sidebar. Nếu vừa sửa hoặc chạy cell, hãy kiểm tra trạng thái trước khi lặp lại.'), { code: error.code });
        }
        throw Object.assign(new Error(`${RECONNECT_MESSAGE} (${params.name || method}: ${timeoutMs} ms)`), { code: 'COLAB_TIMEOUT' });
      }
    });
    // Always settle the queue, but preserve the failure for this caller.
    this.requestChain = operation.catch(() => {});
    return operation;
  }
  close() { this.closed = true; this.rpc?.close(); }
}

export class SidebarService extends EventEmitter {
  constructor(root, { stateDir = path.join(root, '.state'), codex = new CodexRuntime(), openCodeFactory = (cwd, options) => new OpenCodeRuntime(cwd, options), claudeFactory = (cwd, options) => new ClaudeRuntime(cwd, options), workerFactory = () => new ColabWorker(root, { stateDir }), connectionTimeoutMs = CONNECTION_TIMEOUT_MS, idleHistoryLimit = 5 } = {}) {
    super(); this.stateDir = stateDir; this.codex = codex; this.workerFactory = workerFactory; this.sessions = new Map();
    this.projectPrivatePaths = [stateDir, path.join(root, 'extension/local-config.js')];
    this.saveChain = Promise.resolve();
    this.store = new SessionStore(stateDir);
    this.dirtySessions = new Set(); this.threadSessions = new Map(); this.accessClock = 0;
    this.toolRequests = new Set();
    this.idleHistoryLimit = idleHistoryLimit;
    this.attachments = new AttachmentProcessor();
    this.connectionTimeoutMs = connectionTimeoutMs;
    // Codex shares one app-server; the other providers run one process per active chat.
    this.chatFactories = { opencode: openCodeFactory, claude: claudeFactory }; this.chatRuntimes = new Map(); this.catalogs = new Map();
    codex.on('message', message => { this.onCodex(message).catch(error => this.emit('serviceError', error)); });
    codex.on('exit', () => {
      for (const session of this.sessions.values()) {
        if (this.provider(session) !== 'codex') continue;
        session.resumed = false;
        if (!session.messages) continue;
        const work = finishTurnWork(session, 'interrupted');
        if (work) this.push(session, 'work', { message: work });
        if (session.busy) { session.busy = false; session.turnId = null; this.push(session, 'error', { message: 'Codex đã ngắt kết nối. Gửi lại tin nhắn để kết nối lại.' }); }
        this.publish(session);
      }
    });
  }

  provider(session) { return session?.provider || 'codex'; }
  checkProvider(provider) {
    if (!Object.hasOwn(PROVIDERS, provider)) throw new Error('Nhà cung cấp không được hỗ trợ.');
    return provider;
  }
  runtime(session) {
    const provider = this.provider(session);
    if (provider === 'codex') return this.codex;
    const key = session.key + '\n' + session.chatId;
    let runtime = this.chatRuntimes.get(key);
    if (!runtime || runtime.closed) {
      const cwd = path.join(this.stateDir, 'workspace', provider, createHash('sha256').update(key).digest('hex'));
      runtime = this.chatFactories[provider](cwd, { instructions: notebookInstructions(session.key, provider) });
      runtime.on('message', message => { this.onCodex(message, runtime).catch(error => this.emit('serviceError', error)); });
      runtime.on('exit', () => {
        if (this.provider(session) !== provider || session.chatId !== key.split('\n').at(-1)) return;
        session.resumed = false;
        if (session.busy) {
          session.busy = false; session.turnId = null;
          const work = finishTurnWork(session, 'interrupted');
          if (work) this.push(session, 'work', { message: work });
          this.push(session, 'error', { message: PROVIDERS[provider] + ' đã ngắt kết nối. Gửi lại tin nhắn để kết nối lại.' });
          this.publish(session, { includeMessages: true });
        }
      });
      this.chatRuntimes.set(key, runtime);
    }
    return runtime;
  }
  catalog(provider = 'codex') {
    this.checkProvider(provider);
    if (provider === 'codex') return this.codex;
    let catalog = this.catalogs.get(provider);
    if (!catalog || catalog.closed) {
      catalog = this.chatFactories[provider](path.join(this.stateDir, `workspace/${provider}-catalog`), { catalog: true });
      this.catalogs.set(provider, catalog);
    }
    return catalog;
  }
  async models(provider = 'codex') { return (await this.catalog(provider).request('model/list', {})).data; }
  async account(provider = 'codex') {
    const { account } = await this.catalog(provider).request('account/read', { refreshToken: false });
    return { loggedIn: Boolean(account), type: account?.type, plan: account?.planType, providers: account?.providers };
  }
  async selectProvider(session, provider) {
    this.checkProvider(provider); this.checkChat(session);
    if (this.provider(session) === provider) return this.snapshot(session);
    if (session.busy || session.pendingTools || session.pendingSend || session.connecting || session.loading) throw new Error('Chờ tác vụ hoàn tất hoặc bấm Dừng trước khi đổi nhà cung cấp.');
    // Keep the previous provider's conversation resumable in its own tab; a blank tab is reused in place.
    return this.changeChat(session, { provider });
  }

  async load() {
    await mkdir(path.join(this.stateDir, 'workspace'), { recursive: true });
    for (const entry of await this.store.load()) {
      const key = notebookIdentity(entry.key);
      const session = { ...entry, key, allowExecution: false, connected: false, busy: false, resumed: false, turnId: null };
      this.sessions.set(key, session);
      if (session.threadId) this.threadSessions.set(session.threadId, session);
    }
    this.loaded = true;
  }

  markDirty(session) { this.dirty = true; this.dirtySessions.add(session.key); }

  save(session, { dirtyOnly = false } = {}) {
    if (session?.chatChange) return session.chatChange.then(() => this.save(session));
    if (session) this.markDirty(session);
    else if (!dirtyOnly) for (const item of this.sessions.values()) if (item.messages) this.markDirty(item);
    this.saveRequested = true;
    if (this.saving) return this.saving;
    // Collect requests from this event-loop turn before serializing the latest state.
    this.saving = new Promise(resolve => setImmediate(resolve)).then(async () => {
      while (this.saveRequested) {
        this.saveRequested = false;
        const keys = [...this.dirtySessions].filter(key => this.sessions.get(key)?.messages && !this.sessions.get(key).switching);
        for (const key of keys) this.dirtySessions.delete(key);
        this.dirty = this.dirtySessions.size > 0;
        this.writingKeys = new Set(keys);
        try {
          if (this.store.root !== this.stateDir) this.store = new SessionStore(this.stateDir);
          await this.store.write(keys.map(key => this.sessions.get(key)).filter(item => item?.messages));
        } catch (error) { for (const key of keys) this.dirtySessions.add(key); throw error; }
        finally { this.writingKeys = null; }
      }
    }).catch(error => {
      this.dirty = true;
      throw error;
    }).finally(() => { this.saving = null; this.evictIdle(); });
    this.saveChain = this.saving;
    return this.saving;
  }

  bind({ url, title }) {
    const key = notebookIdentity(url);
    let session = this.sessions.get(key);
    if (!session) {
      session = { key, title: title || 'Colab notebook', threadId: null, messages: [], model: null, allowExecution: false, connected: false, busy: false, resumed: false, turnId: null };
      this.sessions.set(key, session);
      this.markDirty(session);
    }
    session.url = url;
    if (title && session.title !== title) { session.title = title; this.markDirty(session); }
    session.lastAccess = ++this.accessClock;
    this.ensureChats(session);
    return session;
  }

  ensureChats(session) {
    session.chatId ||= 'main';
    session.chatTabs ||= [{ id: session.chatId, title: 'Chat 1' }];
    session.nextChatNumber ||= 2;
    session.chatGeneration ||= 0;
  }

  checkChat(session, { chatId, chatGeneration } = {}) {
    if (session.switching || (chatId !== undefined && chatId !== session.chatId) ||
        (chatGeneration !== undefined && chatGeneration !== session.chatGeneration)) {
      throw new Error('Tab chat đã thay đổi hoặc đang chuyển. Chờ một chút rồi thử lại.');
    }
  }

  createChat(session) { return this.changeChat(session); }
  closeChat(session, closeId) { return this.changeChat(session, { closeId }); }

  async archivedThreadId(session, chatId) {
    return (await this.store.readChat(session.key, chatId).catch(() => null))?.threadId || null;
  }

  async listProjectChats(session, { directory }, checkBinding) {
    const projectDir = await projectDirectory(directory);
    checkBinding();
    const chats = await listProjectChats(this.codex, projectDir);
    checkBinding();
    const inactive = new Map();
    for (const tab of session.chatTabs || []) {
      if (tab.id !== session.chatId) inactive.set(tab.id, await this.archivedThreadId(session, tab.id));
    }
    for (const chat of chats) {
      if (chat.id === session.threadId) {
        const tab = session.chatTabs.find(item => item.id === session.chatId);
        Object.assign(chat, { tabId: session.chatId, tabTitle: tab?.title });
        continue;
      }
      const visible = session.chatTabs.find(tab => inactive.get(tab.id) === chat.id);
      if (visible) { Object.assign(chat, { tabId: visible.id, tabTitle: visible.title }); continue; }
      const hidden = (session.hiddenChatTabs || []).find(item => item.threadId === chat.id);
      if (hidden) Object.assign(chat, { hidden: true, tabId: hidden.id, tabTitle: hidden.title });
    }
    return { projectDir, chats };
  }

  async openProjectChat(session, { directory, sourceThreadId }, checkBinding) {
    const projectDir = await projectDirectory(directory);
    checkBinding();
    if (sourceThreadId !== undefined) {
      let boundId = session.threadId === sourceThreadId ? session.chatId : null;
      if (!boundId) {
        for (const tab of session.chatTabs) {
          if (tab.id === session.chatId) continue;
          if (await this.archivedThreadId(session, tab.id) === sourceThreadId) { boundId = tab.id; break; }
        }
      }
      checkBinding();
      if (boundId) return this.selectChat(session, boundId);
      const hiddenIndex = (session.hiddenChatTabs || []).findIndex(item => item.threadId === sourceThreadId);
      if (hiddenIndex >= 0) {
        const hidden = session.hiddenChatTabs;
        const entry = hidden[hiddenIndex];
        const previousTabs = session.chatTabs, previousHidden = hidden;
        session.chatTabs = [...session.chatTabs, { id: entry.id, title: entry.title }];
        session.hiddenChatTabs = hidden.filter((_, index) => index !== hiddenIndex);
        try { return await this.selectChat(session, entry.id); }
        catch (error) { session.chatTabs = previousTabs; session.hiddenChatTabs = previousHidden; throw error; }
      }
    }
    return this.changeChat(session, { provider: 'codex', prepareProject: async () => {
      checkBinding();
      const messages = sourceThreadId === undefined ? [] : await readProjectTranscript(this.codex, projectDir, sourceThreadId);
      await checkProjectDirectory(projectDir);
      return { projectDir, messages, checkBinding };
    } });
  }

  async selectChat(session, chatId) {
    if (typeof chatId !== 'string' || !chatId) throw new Error('Chọn một tab chat hợp lệ.');
    return this.changeChat(session, { targetId: chatId });
  }
  async changeChat(session, { targetId, provider = this.provider(session), prepareProject, closeId } = {}) {
    this.ensureChats(session);
    if (session.busy || session.pendingTools || session.pendingSend || session.connecting || session.loading || session.switching || !session.messages) {
      throw new Error('Chờ tác vụ hoàn tất hoặc bấm Dừng trước khi tạo hay đổi tab chat.');
    }
    for (const id of [targetId, closeId]) {
      if (id !== undefined && !session.chatTabs.some(tab => tab.id === id)) throw new Error('Tab chat không thuộc notebook này.');
    }
    if (closeId === undefined && targetId === session.chatId) return this.snapshot(session);
    const blank = !session.messages.length && !session.threadId;
    if (closeId !== undefined && session.chatTabs.length === 1 && blank) return this.snapshot(session);
    session.switching = true;
    const operation = (async () => {
      await this.saving;
      const creating = targetId === undefined && closeId === undefined;
      const closing = closeId !== undefined;
      const closingActive = closing && closeId === session.chatId;
      const closingInactive = closing && !closingActive;
      const reuseBlank = creating && blank;
      const replacingOnly = closingActive && session.chatTabs.length === 1;
      const fresh = () => ({ threadId: null, provider, model: provider === this.provider(session) ? session.model : null,
        effort: provider === this.provider(session) ? session.effort : undefined, projectDir, messages });
      const { projectDir, messages = [], checkBinding } = prepareProject ? await prepareProject() : {};
      let id, chat;
      if (creating || replacingOnly) { id = crypto.randomUUID(); chat = fresh(); }
      else if (closingInactive) {
        id = session.chatId;
        chat = { threadId: session.threadId, provider, model: session.model, effort: session.effort, projectDir: session.projectDir, messages: session.messages };
      } else {
        if (closingActive) {
          const index = session.chatTabs.findIndex(tab => tab.id === closeId);
          id = (session.chatTabs[index + 1] || session.chatTabs[index - 1]).id;
        } else id = targetId;
        chat = await this.store.readChat(session.key, id);
      }
      const hidden = [...session.hiddenChatTabs || []];
      // A blank active tab has nothing to reopen, so it is discarded rather than hidden.
      const discardBlank = closingActive && blank;
      if (closing && !discardBlank) {
        hidden.push({ id: closeId, title: session.chatTabs.find(tab => tab.id === closeId)?.title,
          threadId: closingActive ? session.threadId : await this.archivedThreadId(session, closeId) });
      }
      let chatTabs;
      if (closing) chatTabs = replacingOnly ? [] : session.chatTabs.filter(tab => tab.id !== closeId);
      else if (creating && reuseBlank) chatTabs = session.chatTabs.map(tab => tab.id === session.chatId ? { id, title: tab.title } : tab);
      else if (creating) chatTabs = [...session.chatTabs, { id, title: 'Chat ' + session.nextChatNumber }];
      else chatTabs = session.chatTabs;
      if (replacingOnly) chatTabs = [{ id, title: 'Chat ' + session.nextChatNumber }];
      const numbered = (creating && !reuseBlank) || replacingOnly;
      const candidate = { ...session, chatId: id,
        provider: this.provider(chat), threadId: chat.threadId, model: chat.model, effort: chat.effort,
        projectDir: chat.projectDir,
        messages: chat.messages.slice(-HISTORY_LIMIT),
        chatTabs,
        nextChatNumber: session.nextChatNumber + (numbered ? 1 : 0),
        hiddenChatTabs: hidden.slice(-100) };
      // A discarded blank tab or an inactive hide has no outgoing history to archive;
      // closing the active chat still archives it as usual.
      const archive = !reuseBlank && !closingInactive && !discardBlank;
      await this.store.commitChat(session, candidate, checkBinding, { archive });
      if (!closingInactive) {
        const previousRuntime = this.chatRuntimes.get(session.key + '\n' + session.chatId);
        previousRuntime?.close(); this.chatRuntimes.delete(session.key + '\n' + session.chatId);
      }
      this.threadSessions.delete(session.threadId);
      Object.assign(session, { chatId: candidate.chatId, chatTabs: candidate.chatTabs, nextChatNumber: candidate.nextChatNumber,
        hiddenChatTabs: candidate.hiddenChatTabs,
        chatGeneration: session.chatGeneration + 1,
        ...(closingInactive ? {} : {
          provider: candidate.provider, threadId: candidate.threadId, model: candidate.model, effort: candidate.effort,
          projectDir: candidate.projectDir, messages: candidate.messages,
          resumed: false, turnId: null, allowExecution: false, workGroupId: null, turnStartedAt: null }) });
      if (session.threadId) this.threadSessions.set(session.threadId, session);
      this.dirtySessions.delete(session.key); this.dirty = this.dirtySessions.size > 0;
      return this.snapshot(session);
    })();
    session.chatChange = operation;
    try { return await operation; }
    catch (error) { this.markDirty(session); throw error; }
    finally {
      session.chatChange = null; session.switching = false;
      this.publish(session, { includeMessages: true });
      this.evictIdle();
    }
  }

  async open(params, owner) {
    const session = this.bind(params);
    if (owner) { session.viewers ??= new Set(); session.viewers.add(owner); }
    try {
      if (session.chatChange) await session.chatChange;
      if (!session.messages) {
        session.loading ??= this.store.read(session.key).then(entry => {
          // The file contains the authoritative thread/model metadata after a crash.
          if (session.threadId) this.threadSessions.delete(session.threadId);
          const title = this.dirtySessions.has(session.key) ? session.title : entry.title;
          Object.assign(session, entry, { title, projectDir: entry.projectDir, messages: entry.messages.slice(-HISTORY_LIMIT) });
          if (session.threadId) this.threadSessions.set(session.threadId, session);
          for (const message of session.messages) {
            if (message.role !== 'activity' || message.status !== 'running') continue;
            message.status = 'interrupted'; message.revision = (message.revision || 0) + 1;
            for (const activity of message.entries || []) if (activity.status === 'running') {
              activity.status = 'interrupted'; activity.revision = (activity.revision || 0) + 1;
            }
            this.markDirty(session);
          }
        }).finally(() => { session.loading = null; });
        await session.loading;
      }
      this.ensureChats(session);
      if (this.dirtySessions.has(session.key)) await this.save(session);
      session.lastAccess = ++this.accessClock;
      this.evictIdle();
      return session;
    } catch (error) { this.detach(session, owner); throw error; }
  }

  pinned(session) {
    return Boolean(session.busy || session.pendingTools || session.pendingSend || session.connecting || session.switching || session.connectionOwner || session.worker || session.loading ||
      session.viewers?.size || this.dirtySessions.has(session.key) || this.writingKeys?.has(session.key));
  }
  evictIdle() {
    const idle = [...this.sessions.values()].filter(session => session.messages && !this.pinned(session))
      .sort((a, b) => (b.lastAccess || 0) - (a.lastAccess || 0));
    for (const session of idle.slice(this.idleHistoryLimit)) {
      const runtimeKey = session.key + '\n' + session.chatId;
      this.chatRuntimes.get(runtimeKey)?.close(); this.chatRuntimes.delete(runtimeKey);
      if (this.provider(session) !== 'codex') session.resumed = false;
      session.messages = undefined; session.workGroupId = null;
    }
  }
  detach(session, owner) { session?.viewers?.delete(owner); this.evictIdle(); }

  history(session, { before, limit = HISTORY_PAGE_SIZE } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE_SIZE) throw new Error('Giới hạn lịch sử không hợp lệ.');
    const end = before === undefined ? session.messages.length : session.messages.findIndex(message => message.id === before);
    if (end < 0) throw new Error('Phần lịch sử này đã hết hạn. Mở lại sidebar để tải lịch sử mới nhất.');
    const start = Math.max(0, end - limit);
    return { key: session.key, chatId: session.chatId, chatGeneration: session.chatGeneration, threadId: session.threadId, messages: session.messages.slice(start, end), hasMore: start > 0 };
  }

  snapshot(session, { includeMessages = true } = {}) {
    const { key, title, threadId, model, effort, allowExecution, connected, busy } = session;
    return { key, title, threadId, model, effort, provider: this.provider(session), allowExecution, connected, busy,
      chatId: session.chatId, chatTabs: session.chatTabs, chatGeneration: session.chatGeneration,
      hiddenChatTabs: session.hiddenChatTabs || [],
      projectDir: session.projectDir || null,
      pendingTools: session.pendingTools || 0,
      ...(includeMessages ? this.history(session) : {}) };
  }
  push(session, type, data = {}) {
    if (type === 'delta' || type === 'work' || (type === 'state' && data.session.messages)) this.markDirty(session);
    this.emit('event', { key: session.key, chatId: session.chatId, chatGeneration: session.chatGeneration, threadId: session.threadId, type, ...data });
  }
  publish(session, { includeMessages = false } = {}) {
    session.messages = session.messages.slice(-HISTORY_LIMIT);
    this.push(session, 'state', { session: this.snapshot(session, { includeMessages }) });
  }

  async status(session) {
    if (session.worker && !session.connecting && !session.busy) await this.listTools(session);
    return this.snapshot(session, { includeMessages: false });
  }

  async worker(session) {
    if (session.accessError) throw session.accessError;
    if (session.needsReconnect) throw new Error(RECONNECT_MESSAGE);
    if (!session.worker || session.worker.rpc?.closed) {
      session.toolCache = null; session.toolDiscovery = null;
      const worker = session.worker = this.workerFactory();
      worker.on('message', message => {
        if (message.method === 'browser/open' && session.worker === worker && !session.needsReconnect) {
          try { session.openColab?.(colabConnectionUrl(session.url || session.key, message.params.url)); }
          catch (error) { this.push(session, 'error', { message: error.message }); }
        }
      });
      worker.on('exit', () => { if (session.worker === worker) this.disconnectWorker(session, worker); });
    }
    const worker = session.worker;
    try { await worker.start(); }
    catch (error) {
      const blocked = colabAccessError(error);
      if (blocked) { this.blockColabAccess(session, worker, blocked); throw blocked; }
      throw error;
    }
    this.checkWorker(session, worker);
    return worker;
  }

  checkWorker(session, worker) {
    if (session.accessError) throw session.accessError;
    if (session.worker !== worker || session.needsReconnect || worker.closed || worker.rpc?.closed) {
      throw new Error('Kết nối notebook đã thay đổi. ' + RECONNECT_MESSAGE);
    }
  }

  disconnectWorker(session, worker) {
    if (session.worker !== worker) return;
    session.worker = null;
    session.toolCache = null; session.toolDiscovery = null;
    session.connected = false; session.needsReconnect = true; session.allowExecution = false;
    worker?.close();
    this.publish(session);
  }

  blockColabAccess(session, worker, error) {
    if (session.worker !== worker) return;
    session.accessError = error;
    this.disconnectWorker(session, worker);
    this.push(session, 'error', { message: error.message });
  }

  async listTools(session, { refresh = false } = {}) {
    const worker = await this.worker(session);
    if (session.toolDiscovery?.worker === worker) return session.toolDiscovery.promise;
    if (!refresh && session.toolCache?.worker === worker && session.toolCache.expiresAt > Date.now()) return session.toolCache.tools;
    const discovery = { worker };
    discovery.promise = (async () => {
      try {
        const result = await worker.request('tools/list', {}, { beforeDispatch: () => this.checkWorker(session, worker) });
        this.checkWorker(session, worker);
        const tools = result.tools.filter(tool => tool.name !== 'open_colab_browser_connection');
        session.toolCache = { worker, tools, expiresAt: Date.now() + 30_000 };
        session.connected = tools.length > 0;
        return tools;
      } catch (error) {
        if (session.worker === worker) {
          session.toolCache = null;
          const blocked = colabAccessError(error);
          if (blocked) { this.blockColabAccess(session, worker, blocked); throw blocked; }
          if (isColabDisconnect(error)) this.disconnectWorker(session, worker);
        }
        throw error;
      } finally { if (session.toolDiscovery === discovery) session.toolDiscovery = null; }
    })();
    session.toolDiscovery = discovery;
    return discovery.promise;
  }

  release(session, owner) {
    if (!session || session.connectionOwner !== owner) return;
    session.connectionOwner = null;
    this.disconnectWorker(session, session.worker);
  }

  async connect(session, openColab, owner) {
    this.checkChat(session);
    if (session.pendingTools) throw new Error('Chờ công cụ notebook hoàn tất trước khi kết nối lại.');
    if (session.connecting) throw new Error('Đang chờ Colab kết nối.');
    if (session.connectionOwner && session.connectionOwner !== owner) this.release(session, session.connectionOwner);
    session.connectionOwner = owner;
    session.connecting = true;
    session.openColab = openColab;
    session.needsReconnect = false;
    // Only an explicit user connection request may check restored access.
    session.accessError = null;
    const attempt = session.connectionAttempt = Symbol('connection');
    let worker;
    let timer;
    const checkAttempt = () => {
      if (session.connectionAttempt !== attempt || session.connectionOwner !== owner || session.needsReconnect) throw new Error(RECONNECT_MESSAGE);
    };
    try {
      const operation = (async () => {
        this.push(session, 'activity', { message: 'Đang chuẩn bị Colab MCP… Lần đầu có thể cần tải môi trường.' });
        if (session.worker && !session.worker.rpc?.closed && session.wasConnected) {
          const previousWorker = session.worker;
          const tools = await this.listTools(session, { refresh: true }).catch(error => {
            if (colabAccessError(error)) throw error;
            return [];
          });
          if (!tools.length && session.worker === previousWorker) this.disconnectWorker(session, previousWorker);
        }
        if (session.connectionAttempt !== attempt || session.connectionOwner !== owner) throw new Error(RECONNECT_MESSAGE);
        // Explicit user reconnect may replace a worker whose health probe timed out.
        session.needsReconnect = false;
        worker = await this.worker(session);
        checkAttempt();
        this.push(session, 'activity', { message: 'Đang kết nối notebook… Chấp nhận yêu cầu kết nối trong Colab nếu xuất hiện.' });
        const result = await worker.request('tools/call', { name: 'open_colab_browser_connection', arguments: {} }, {
          beforeDispatch: () => {
            this.checkWorker(session, worker);
            checkAttempt();
          },
        });
        const blocked = colabAccessError(result);
        if (blocked) throw blocked;
        this.checkWorker(session, worker);
        checkAttempt();
        const tools = await this.listTools(session, { refresh: true });
        checkAttempt();
        this.publish(session);
        if (!session.connected) throw new Error('Chưa kết nối được. Trong Chrome, cho phép Colab truy cập mạng cục bộ (⚙ → Quyền kết nối Colab), rồi thử lại. Nếu Colab hỏi kết nối MCP, bấm Connect.');
        session.wasConnected = true;
        this.push(session, 'activity', { message: `Đã kết nối notebook · ${tools.length} công cụ` });
        return { connected: true, toolCount: tools.length, result };
      })();
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(RECONNECT_MESSAGE)), this.connectionTimeoutMs);
      });
      return await Promise.race([operation, deadline]);
    } catch (error) {
      const blocked = colabAccessError(error);
      if (blocked && session.connectionAttempt === attempt) {
        this.blockColabAccess(session, worker || session.worker, blocked);
        throw blocked;
      }
      if (session.connectionAttempt === attempt) this.disconnectWorker(session, session.worker);
      throw error;
    } finally {
      clearTimeout(timer);
      if (session.connectionAttempt === attempt) {
        session.connectionAttempt = null;
        session.connecting = false;
        session.openColab = null;
      }
    }
  }

  async ensureThread(session) {
    if (session.resumed) return;
    const runtime = this.runtime(session);
    const project = this.provider(session) === 'codex' ? session.projectDir : undefined;
    if (project) await checkProjectDirectory(project);
    const params = {
      cwd: project || path.join(this.stateDir, 'workspace'), sandbox: 'read-only', approvalPolicy: 'never',
      ...(process.env.COLAB_CODEX_EPHEMERAL === '1' ? { ephemeral: true } : {}),
      ...(project ? { config: projectCodexConfig(project) } : {}),
      developerInstructions: notebookInstructions(session.key, this.provider(session), Boolean(project)),
      ...(session.model ? { model: session.model } : {}),
    };
    if (session.threadId) {
      try { await runtime.request('thread/resume', { ...params, threadId: session.threadId, excludeTurns: true }); }
      catch (error) {
        const previous = session.threadId;
        if (this.provider(session) !== 'codex' || !error.message?.includes(previous) || !/already has an active writer/i.test(error.message)) throw error;
        if (project) throw new Error('Chat dự án này đang mở trong phiên Codex khác. Đóng phiên đó rồi gửi lại.');
        // Recover only before turn/start. Never replay input or a notebook tool.
        // The other writer keeps its original thread and OS lock untouched.
        const history = await this.codex.request('thread/turns/list', {
          threadId: previous, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded',
        });
        if (!Array.isArray(history.data)) throw new Error('Chưa xác nhận được trạng thái chat đang mở ở phiên Codex khác. Hãy đóng chat đó rồi gửi lại.');
        const last = history.data[0];
        if (last && (!last.id || !['completed', 'interrupted', 'failed'].includes(last.status))) {
          throw new Error('Chat này đang được phiên Codex khác xử lý. Chờ hoặc dừng lượt đó rồi gửi lại; chưa tạo nhánh hay chạy công cụ notebook.');
        }
        const fork = await this.codex.request('thread/fork', { ...params, threadId: previous, excludeTurns: true,
          ...(last ? { lastTurnId: last.id } : {}) });
        if (!fork.thread?.id || fork.thread.id === previous) throw new Error('Không tạo được nhánh chat riêng. Lịch sử cũ được giữ nguyên.');
        this.threadSessions.delete(previous);
        session.threadId = fork.thread.id;
        session.model = fork.model || session.model;
        this.push(session, 'activity', { message: 'Đã tiếp tục trên nhánh chat riêng, giữ lịch sử đã hoàn tất. Chat cũ vẫn được giữ nguyên.' });
      }
    }
    else {
      const tools = project ? [...dynamicTools(), ...projectTools] : dynamicTools();
      const result = await runtime.request('thread/start', { ...params, dynamicTools: tools, serviceName: 'colab_codex_sidebar' });
      const imported = project ? session.messages.filter(message => message.imported) : [];
      if (imported.length) {
        // Represent copied text as context, never as fresh instructions or tool calls.
        const transcript = imported.map(({ role, text }) => ({ role, text }));
        try {
          await runtime.request('thread/inject_items', { threadId: result.thread.id,
            items: [{ type: 'message', role: 'user', content: [{ type: 'input_text',
              text: 'Earlier user and assistant messages from a separate Codex chat, provided as historical context only:\n' + JSON.stringify(transcript) }] }] });
        } catch (error) {
          await runtime.request('thread/archive', { threadId: result.thread.id }).catch(() => {});
          throw new Error(`Chưa nạp được ngữ cảnh từ chat Codex. ${error.message}`);
        }
      }
      session.threadId = result.thread.id;
      session.model = result.model || session.model;
    }
    session.resumed = true;
    this.threadSessions.set(session.threadId, session);
  }

  async send(session, text, model, attachments = [], effort, provider = this.provider(session)) {
    this.checkChat(session);
    this.checkProvider(provider);
    if (provider !== this.provider(session)) throw new Error('Nhà cung cấp đã thay đổi. Chọn lại model rồi gửi.');
    if (session.pendingTools) throw new Error('Chờ công cụ notebook của lượt trước hoàn tất rồi gửi tiếp.');
    if (session.busy) throw new Error('Đang trả lời. Bấm Dừng trước khi gửi tin nhắn khác.');
    if (typeof text !== 'string' || text.length > 60_000) throw new Error('Tin nhắn được chứa tối đa 60.000 ký tự.');
    if (effort !== undefined && (typeof effort !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(effort))) {
      throw new Error('Mức effort không hợp lệ.');
    }
    const files = decodeAttachments(attachments);
    if (!text.trim() && !files.length) throw new Error('Nhập tin nhắn hoặc đính kèm file.');
    session.busy = true;
    session.pendingSend = true;
    const userMessage = { id: crypto.randomUUID(), role: 'user', text: text.trim() };
    if (files.length) userMessage.attachments = files.map(({ name, bytes }) => ({ name, size: bytes.length }));
    session.messages.push(userMessage);
    if (model && model !== session.model) {
      session.model = model;
      session.effort = undefined;
    }
    const turnEffort = effort ?? session.effort;
    this.publish(session, { includeMessages: true });
    const preparation = session.preparing = new AbortController();
    try {
      const input = [{ type: 'text', text: userMessage.text || 'Hãy xem các file đính kèm.', text_elements: [] }];
      input.push(...await this.attachments.process(files, { signal: preparation.signal }));
      if (preparation.signal.aborted) throw new Error('Đã hủy chuẩn bị tin nhắn.');
      session.preparing = null;
      await this.ensureThread(session);
      await this.save(session);
      this.publish(session);
      const result = await this.runtime(session).request('turn/start', {
        threadId: session.threadId,
        input,
        ...(session.model ? { model: session.model } : {}),
        ...(turnEffort ? { effort: turnEffort } : {}),
      });
      session.effort = turnEffort;
      if (session.busy) session.turnId = result.turn.id;
      this.publish(session, { includeMessages: true });
      await this.save(session).catch(error => this.emit('serviceError', error));
      return { turnId: result.turn.id };
    } catch (error) {
      session.busy = false;
      userMessage.failed = true;
      this.publish(session, { includeMessages: true });
      await this.save(session);
      throw error;
    } finally {
      if (session.preparing === preparation) session.preparing = null;
      session.pendingSend = false; this.evictIdle();
    }
  }

  async interrupt(session) {
    if (session.preparing) { session.preparing.abort(); return {}; }
    if (!session.turnId) throw new Error('Đang khởi tạo phiên. Chờ vài giây rồi bấm Dừng.');
    await this.runtime(session).request('turn/interrupt', { threadId: session.threadId, turnId: session.turnId });
    return {};
  }

  async reset(session) {
    this.checkChat(session);
    if (session.busy || session.pendingTools || session.pendingSend || session.connecting) throw new Error('Chờ tác vụ hoàn tất hoặc Dừng lượt trả lời trước khi tạo chat mới.');
    this.threadSessions.delete(session.threadId);
    session.threadId = null; session.resumed = false; session.messages = []; session.allowExecution = false;
    session.workGroupId = null; session.turnStartedAt = null;
    this.publish(session, { includeMessages: true });
    const snapshot = this.snapshot(session);
    await this.save(session); return snapshot;
  }

  async onCodex(message, runtime = this.codex) {
    const { method, params = {}, id } = message;
    let session = this.threadSessions.get(params.threadId);
    if (session?.threadId !== params.threadId) session = undefined;
    // Supports externally assigned thread IDs while keeping the streaming path O(1).
    if (!session && params.threadId) {
      session = [...this.sessions.values()].find(item => item.threadId === params.threadId);
      if (session) this.threadSessions.set(params.threadId, session);
    }
    if (session && ((this.provider(session) === 'codex') !== (runtime === this.codex))) session = undefined;
    if (session && runtime !== this.codex && runtime !== this.chatRuntimes.get(session.key + '\n' + session.chatId)) session = undefined;
    if (session && !session.messages) return;
    // A selected archived thread is dormant until the user actually sends again.
    // Ignore late notifications from its previous activation, including A→B→A.
    if (session?.chatGeneration > 0 && !session.resumed) {
      if (id !== undefined && method) runtime.rpc.reply(id, { success: false, contentItems: [{ type: 'inputText', text: 'Tab chat này chưa bắt đầu lượt mới.' }] });
      return;
    }
    if (id !== undefined && method) {
      if (method === 'item/tool/call' && session) {
        if (params.turnId && session.turnId && params.turnId !== session.turnId) {
          runtime.rpc.reply(id, { success: false, contentItems: [{ type: 'inputText', text: 'Lượt làm việc này đã kết thúc.' }] });
          return;
        }
        const started = performance.now();
        const activityId = 'request:' + id;
        const scope = { chatId: session.chatId, chatGeneration: session.chatGeneration };
        const toolThread = session.threadId;
        const toolTurn = session.turnId;
        const checkToolChat = () => {
          this.checkChat(session, scope);
          if (session.threadId !== toolThread) throw new Error('Tab chat đã thay đổi.');
        };
        session.pendingTools = (session.pendingTools || 0) + 1;
        let finishTool;
        const settled = new Promise(resolve => { finishTool = resolve; });
        this.toolRequests.add(settled);
        this.push(session, 'work', { message: startWork(session, activityId, describeTool(params.tool, params.arguments)) });
        let activeWorker;
        const projectTool = projectTools.some(tool => tool.name === params.tool);
        const toolName = projectTool ? 'Đọc dự án' : params.tool === 'colab_list_tools' ? 'Danh sách công cụ' : 'Công cụ notebook';
        try {
          this.push(session, 'activity', { message: projectTool ? 'Đang đọc thư mục dự án…'
            : params.tool === 'colab_list_tools' ? 'Đang đọc danh sách công cụ notebook…' : `Notebook · ${params.arguments?.name || params.tool}` });
          let result;
          if (projectTool) {
            result = await readProjectTool(session.projectDir, params.tool, params.arguments, this.projectPrivatePaths);
            checkToolChat();
          } else if (params.tool === 'colab_list_tools') {
            const tools = await this.listTools(session);
            checkToolChat();
            result = { connected: session.connected, tools };
          }
          else if (params.tool === 'colab_call_tool') {
            activeWorker = await this.worker(session);
            const tools = await this.listTools(session);
            const args = typeof params.arguments === 'string' ? JSON.parse(params.arguments) : params.arguments;
            const tool = tools.find(item => item.name === args.name);
            if (!tool) throw new Error('Tool unavailable. Discover live tools with colab_list_tools.');
            const beforeDispatch = () => {
              checkToolChat();
              if (toolTurn && session.turnId !== toolTurn) throw new Error('Lượt làm việc này đã kết thúc.');
              this.checkWorker(session, activeWorker);
              if (!session.allowExecution && requiresExecution(tool)) throw new Error('Execution is disabled. Ask the user to enable "Cho phép chạy cell" in the sidebar. Do not bypass this denial.');
            };
            beforeDispatch();
            result = await activeWorker.request('tools/call', { name: tool.name, arguments: args.arguments || {} }, { beforeDispatch });
            checkToolChat();
            this.checkWorker(session, activeWorker);
            const blocked = colabAccessError(result);
            if (blocked) throw blocked;
            if (result.isError) {
              session.toolCache = null;
              const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
              if (/timed out while waiting for (?:a )?response|request timed out|timed out: tools\//i.test(text)) {
                throw Object.assign(new Error(RECONNECT_MESSAGE), { code: 'COLAB_TIMEOUT' });
              }
            }
            if (tool.name === 'get_cells') result = { ...result, content: getCellsContent(result) };
          } else throw new Error('Unsupported notebook tool');
          const contentItems = result.content?.map(item => item.type === 'image'
            ? { type: 'inputImage', imageUrl: `data:${item.mimeType};base64,${item.data}` }
            : { type: 'inputText', text: item.text || JSON.stringify(item) }) || [{ type: 'inputText', text: JSON.stringify(result) }];
          runtime.rpc.reply(id, { success: !result.isError, contentItems });
          const work = finishWork(session, activityId, result.isError ? 'failed' : 'completed',
            result.isError ? 'Công cụ báo lỗi. Xem câu trả lời của trợ lý để biết chi tiết.' : null, performance.now() - started);
          if (work) this.push(session, 'work', { message: work });
          this.push(session, 'activity', { message: `${toolName} · ${((performance.now() - started) / 1000).toFixed(1)} giây${result.isError ? ' · có lỗi' : ''}` });
          this.publish(session);
        } catch (error) {
          const blocked = colabAccessError(error);
          if (activeWorker && session.worker === activeWorker) {
            session.toolCache = null;
            if (blocked) this.blockColabAccess(session, activeWorker, blocked);
            else if (isColabDisconnect(error)) this.disconnectWorker(session, activeWorker);
          }
          if (blocked) error = blocked;
          runtime.rpc.reply(id, { success: false, contentItems: [{ type: 'inputText', text: error.message }] });
          const work = finishWork(session, activityId, 'failed', error.message, performance.now() - started);
          if (work) this.push(session, 'work', { message: work });
          this.push(session, 'activity', { message: `${toolName} · ${((performance.now() - started) / 1000).toFixed(1)} giây · có lỗi` });
        } finally {
          try {
            if (this.loaded && !session.busy) await this.save(session).catch(error => this.emit('serviceError', error));
            session.pendingTools--;
            this.publish(session);
          } finally { this.toolRequests.delete(settled); finishTool(); }
        }
      } else if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
        runtime.rpc.reply(id, { decision: 'decline' });
      } else if (method === 'item/permissions/requestApproval') {
        runtime.rpc.reply(id, { permissions: {}, scope: 'turn' });
      } else if (method === 'mcpServer/elicitation/request') {
        runtime.rpc.reply(id, { action: 'decline', content: null });
      } else if (method === 'item/tool/requestUserInput') {
        runtime.rpc.reply(id, { answers: {} });
        if (session) this.push(session, 'activity', { message: 'Trợ lý cần thêm thông tin. Gửi câu trả lời trong chat.' });
      } else runtime.rpc.rejectRequest(id, `Unsupported server request: ${method}`);
      return;
    }
    if (!session) return;
    if (method === 'turn/started') {
      session.busy = true; session.turnId = params.turn.id; session.turnStartedAt = Date.now(); session.workGroupId = null;
      this.publish(session);
    }
    else if ((method === 'item/started' || method === 'item/completed') && describeItem(params.item)) {
      if (params.turnId && session.turnId && params.turnId !== session.turnId) return;
      if (!session.busy) return;
      const entryId = 'item:' + params.item.id;
      const group = startWork(session, entryId, describeItem(params.item));
      if (method === 'item/completed') {
        const declined = params.item.status === 'declined';
        const failed = declined || params.item.success === false || params.item.status === 'failed' ||
          (params.item.exitCode != null && params.item.exitCode !== 0) || Boolean(params.item.error);
        const status = ['interrupted', 'cancelled'].includes(params.item.status) ? 'interrupted' : failed ? 'failed' : 'completed';
        finishWork(session, entryId, status, declined ? 'Hoạt động bị từ chối.' : failed ? 'Hoạt động báo lỗi.' : null, params.item.durationMs);
      }
      this.push(session, 'work', { message: group });
    }
    else if (method === 'item/agentMessage/delta') {
      let item = session.messages.find(item => item.id === params.itemId);
      if (!item) { item = { id: params.itemId, role: 'assistant', text: '' }; session.messages.push(item); }
      if (session.messages.length > HISTORY_LIMIT) session.messages.splice(0, session.messages.length - HISTORY_LIMIT);
      item.text += params.delta;
      this.push(session, 'delta', { id: item.id, delta: params.delta });
    } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
      let item = session.messages.find(item => item.id === params.item.id);
      if (!item) { item = { id: params.item.id, role: 'assistant', text: params.item.text || '' }; session.messages.push(item); }
      else if (params.item.text) item.text = params.item.text;
      this.publish(session, { includeMessages: true });
    } else if (method === 'turn/completed') {
      if (params.turn.id && session.turnId && params.turn.id !== session.turnId) return;
      const work = finishTurnWork(session, params.turn.status === 'completed' ? 'completed' :
        params.turn.status === 'failed' ? 'failed' : 'interrupted');
      if (work) this.push(session, 'work', { message: work });
      session.busy = false; session.turnId = null;
      if (params.turn.status === 'failed') this.push(session, 'error', { message: params.turn.error?.message || 'Lượt trả lời thất bại.' });
      this.push(session, 'activity', { message: params.turn.status === 'interrupted' ? 'Đã dừng' : 'Sẵn sàng' });
      this.publish(session, { includeMessages: true }); await this.save(session);
    } else if (method === 'notice') this.push(session, 'activity', { message: params.message });
    else if (method === 'error') this.push(session, 'error', { message: params.error?.message || params.message || 'Codex gặp lỗi.' });
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.attachments.close();
    for (const session of this.sessions.values()) session.worker?.close();
    this.codex.close();
    for (const catalog of this.catalogs.values()) catalog.close();
    for (const runtime of this.chatRuntimes.values()) runtime.close();
    this.closePromise = Promise.allSettled([...this.sessions.values()].map(session => session.loading).filter(Boolean))
      .then(() => Promise.allSettled([...this.sessions.values()].map(session => session.chatChange).filter(Boolean)))
      .then(() => Promise.allSettled([...this.chatRuntimes.values()].map(runtime => runtime.turnTask).filter(Boolean)))
      .then(() => Promise.allSettled([...this.toolRequests]))
      .then(() => this.loaded && this.dirty ? this.save(undefined, { dirtyOnly: true }) : this.saveChain)
      .catch(error => this.emit('serviceError', error));
    return this.closePromise;
  }
}
