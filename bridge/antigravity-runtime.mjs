import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { NotebookMcpRuntime, errorText } from './notebook-mcp.mjs';
import { ANTIGRAVITY_PACKAGE, ensureAntigravityPythonEnv } from './python-env.mjs';

export { ANTIGRAVITY_PACKAGE };
export const ANTIGRAVITY_DEFAULT_MODEL = 'gemini-4-hydrogen';
const WORKER = fileURLToPath(new URL('./antigravity_worker.py', import.meta.url));
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'];

// Credentials are the ones the Antigravity SDK itself reads: a Gemini API key or Vertex AI.
export function antigravityCredentials(env = process.env) {
  if (env.GOOGLE_GENAI_USE_VERTEXAI || env.GOOGLE_GENAI_USE_ENTERPRISE) return 'Vertex AI';
  if (env.GEMINI_API_KEY || env.ANTIGRAVITY_API_KEY) return 'Gemini API';
  return null;
}

export function antigravityModels(env = process.env) {
  const ids = [ANTIGRAVITY_DEFAULT_MODEL, ...(env.ANTIGRAVITY_MODELS || '').split(',').map(item => item.trim()).filter(Boolean)];
  return [...new Set(ids)].map((id, index) => ({ id, model: id, displayName: `Antigravity · ${id}`, isDefault: index === 0,
    supportedReasoningEfforts: EFFORTS.map(reasoningEffort => ({ reasoningEffort })) }));
}

export function antigravityParts(input) {
  return input.map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'image' && part.url?.startsWith('data:')) return { type: 'image', url: part.url };
    throw new Error('Định dạng đính kèm này chưa được Antigravity hỗ trợ.');
  });
}

// Runs the SDK directly from the persistent local virtualenv instead of spawning long-lived uvx.
export function antigravityCommand(pythonPath) {
  return { command: pythonPath, args: [WORKER] };
}

export async function resolveAntigravityCommand(stateDir, { env = process.env } = {}) {
  if (env.ANTIGRAVITY_PYTHON_BINARY) return antigravityCommand(env.ANTIGRAVITY_PYTHON_BINARY);
  const { pythonPath } = await ensureAntigravityPythonEnv(stateDir, { env });
  return antigravityCommand(pythonPath);
}

// One lazily started Antigravity SDK worker per chat. Its notebook MCP endpoint and token belong
// to that chat. Notebook policy stays in SidebarService; the worker only streams text.
export class AntigravityRuntime extends NotebookMcpRuntime {
  constructor(cwd, { catalog = false, command, instructions, tools, env = process.env, startupTimeoutMs = 180_000, interruptGraceMs = 15_000 } = {}) {
    super(); Object.assign(this, { cwd, catalog, command, instructions, env, startupTimeoutMs, interruptGraceMs, ...(tools ? { tools } : {}) });
  }

  async start() {
    if (this.closed) throw new Error('Antigravity đã đóng. Gửi lại tin nhắn để kết nối lại.');
    if (this.catalog || this.mcp) return this;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      await mkdir(this.cwd, { recursive: true });
      this.token = randomUUID();
      await this.listenMcp();
      return this;
    })();
    try { return await this.starting; }
    catch (error) { this.close(); throw error; }
    finally { this.starting = null; }
  }

  // The SDK fixes model and thinking level when a session starts, so a change restarts the worker.
  // The same conversation id resumes the saved session, preserving the chat.
  async ensureWorker(model, effort) {
    if (this.child && this.workerConfig?.model === model && this.workerConfig?.effort === effort && this.workerConfig?.threadId === this.threadId) return;
    this.stopWorker();
    const executable = await this.command();
    if (this.closed) throw new Error('Đã hủy khởi động Antigravity.');
    const env = { ...this.env, PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' };
    if (!env.GEMINI_API_KEY && env.ANTIGRAVITY_API_KEY) env.GEMINI_API_KEY = env.ANTIGRAVITY_API_KEY;
    delete env.CODEX_THREAD_ID;
    const child = spawn(executable.command, executable.args, { cwd: this.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child; this.workerConfig = { model, effort, threadId: this.threadId };
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      let message; try { message = JSON.parse(line); } catch { return; }
      if (this.child === child) this.onWorker(message);
    });
    child.on('exit', code => {
      if (this.child !== child) return;
      this.child = null;
      const failure = new Error(`Antigravity worker đã thoát (${code}). ${stderr}`.trim());
      this.waiter?.reject(failure); this.waiter = null;
      if (!this.closed) { this.emit('exit'); }
    });
    child.once('error', error => { this.waiter?.reject(new Error(error.code === 'ENOENT'
      ? 'Chưa tìm thấy Python để chạy Antigravity. Cài uv (https://docs.astral.sh/uv/) rồi chạy lại.' : error.message)); this.waiter = null; });
    const ready = this.wait(this.startupTimeoutMs, 'Khởi động Antigravity quá lâu. Kiểm tra môi trường Python/uv và kết nối mạng rồi thử lại.');
    this.send({ op: 'start', config: { model, effort, instructions: this.instructions || 'Use only the bound notebook MCP tools.',
      cwd: this.cwd, conversationId: this.threadId, mcpUrl: `http://127.0.0.1:${this.mcp.address().port}/mcp`, token: this.token } });
    await ready;
  }

  send(message) { this.child?.stdin.write(JSON.stringify(message) + '\n'); }
  wait(ms, timeoutMessage) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new Error(timeoutMessage)); }, ms);
      this.waiter = { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } };
    });
  }

  onWorker(message) {
    const turn = this.turn;
    if (message.event === 'ready') { const waiter = this.waiter; this.waiter = null; waiter?.resolve(message); }
    else if (message.event === 'fatal') { const waiter = this.waiter; this.waiter = null; waiter?.reject(new Error(message.message)); }
    else if (message.event === 'delta' && turn?.id === message.turnId) {
      turn.text += message.text;
      this.notify('item/agentMessage/delta', { itemId: turn.itemId, delta: message.text });
    } else if ((message.event === 'done' || message.event === 'error') && turn?.id === message.turnId) {
      if (message.event === 'error') turn.error = new Error(message.message);
      if (message.interrupted) turn.interrupted = true;
      turn.finish?.();
    } else if (message.event === 'error') {
      const waiter = this.waiter; this.waiter = null; waiter?.reject(new Error(message.message));
    }
  }

  stopWorker() {
    const child = this.child; this.child = null; this.workerConfig = null;
    if (!child) return this.stopping || Promise.resolve();
    const exited = child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('close', resolve));
    try { child.stdin.end(JSON.stringify({ op: 'close' }) + '\n'); } catch { /* already closed */ }
    const timer = setTimeout(() => child.kill(), 1500); timer.unref();
    const stopping = exited.finally(() => { clearTimeout(timer); if (this.stopping === stopping) this.stopping = null; });
    this.stopping = stopping;
    return stopping;
  }
  stopProcess() { return this.stopWorker(); }

  async request(method, params = {}) {
    if (method === 'model/list') return { data: antigravityModels(this.env) };
    if (method === 'account/read') {
      const source = antigravityCredentials(this.env);
      return { account: source ? { type: 'antigravity', providers: [source] } : null };
    }
    await this.start();
    if (method === 'thread/start' || method === 'thread/resume') {
      if (method === 'thread/start') this.stopWorker();
      this.threadId = method === 'thread/start' ? randomUUID() : params.threadId;
      this.instructions = params.developerInstructions;
      this.importedContext = method === 'thread/start' ? params.importedContext : undefined;
      return { thread: { id: this.threadId }, model: params.model };
    }
    if (method === 'turn/start') {
      if (this.turn) throw new Error('Antigravity đang trả lời.');
      const parts = antigravityParts(params.input);
      if (!antigravityCredentials(this.env)) throw new Error('Chưa có thông tin xác thực Antigravity. Đặt GEMINI_API_KEY (hoặc GOOGLE_GENAI_USE_VERTEXAI) rồi khởi động lại bridge (trên macOS: chạy npm start từ Terminal đã đặt biến này).');
      if (params.effort !== undefined && !EFFORTS.includes(params.effort)) throw new Error('Mức effort Antigravity không hợp lệ.');
      const id = randomUUID();
      const turn = this.turn = { id, itemId: `${id}:message`, text: '', interrupted: false };
      this.turnTask = this.runTurn(turn, params, parts);
      return { turn: { id } };
    }
    if (method === 'turn/interrupt') {
      const turn = this.turn;
      if (!turn || turn.id !== params.turnId) return {};
      turn.interrupted = true;
      if (turn.started) {
        this.send({ op: 'interrupt' });
        // If the worker cannot settle the turn, drop it rather than leave the sidebar waiting.
        turn.interruptTimer = setTimeout(() => { this.stopWorker(); turn.finish?.(); }, this.interruptGraceMs);
        turn.interruptTimer.unref?.();
      } else turn.finish?.();
      return {};
    }
    throw new Error(`Unsupported Antigravity method: ${method}`);
  }

  async runTurn(turn, params, parts) {
    let status = 'completed', failure;
    const finished = new Promise(resolve => { turn.finish = resolve; });
    try {
      const setup = this.ensureWorker(params.model || undefined, params.effort);
      setup.catch(() => {}); // A setup that loses the race to an interrupt must not become unhandled.
      await Promise.race([setup, finished]);
      if (turn.interrupted || this.closed) throw new Error('Đã dừng.');
      this.notify('turn/started', { turn: { id: turn.id } });
      turn.started = true;
      if (this.importedContext) {
        parts = [{ type: 'text', text: this.importedContext }, ...parts];
        this.importedContext = undefined;
      }
      this.send({ op: 'chat', turnId: turn.id, parts });
      await finished;
      if (turn.error && !turn.interrupted) throw turn.error;
      if (turn.text) this.notify('item/completed', { item: { id: turn.itemId, type: 'agentMessage', text: turn.text } });
    } catch (error) {
      status = turn.interrupted || this.closed ? 'interrupted' : 'failed'; failure = { message: errorText(turn.error || error) };
      if (status === 'failed') this.stopWorker();
    } finally {
      clearTimeout(turn.interruptTimer);
      if (turn.interrupted) status = 'interrupted';
      if (this.turn === turn) {
        this.notify('turn/completed', { turn: { id: turn.id, status, ...(failure && status === 'failed' ? { error: failure } : {}) } });
        this.turn = null;
      }
    }
  }

  close() {
    this.closed = true;
    if (this.turn) { this.turn.interrupted = true; this.turn.finish?.(); }
    this.waiter?.reject(new Error('Antigravity đã đóng.')); this.waiter = null;
    this.closeMcp('Antigravity đã đóng.');
    this.closing = this.stopWorker();
  }
}
