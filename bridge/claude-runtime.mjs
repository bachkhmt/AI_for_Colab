import { spawn } from 'node:child_process';
import { mkdir, access, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { JsonProcess } from './protocol.mjs';
import { NotebookMcpRuntime, errorText } from './notebook-mcp.mjs';
import { checkProjectDirectory } from './project-chat.mjs';
import { findClaudeSession, isClaudeSessionShared } from './claude-history.mjs';
import { resolveMacExecutable, macosEnvironment } from './executables.mjs';

const MISSING = 'Chưa tìm thấy Claude Code. Cài theo https://code.claude.com/docs/en/setup, chạy claude auth login rồi thử lại.';
const LOGIN = 'Claude Code chưa đăng nhập hoặc phiên đăng nhập đã hết hạn. Chạy claude auth login trong Terminal rồi gửi lại.';
const DISCONNECTED = 'Claude đã ngắt kết nối. Kiểm tra notebook trước khi gửi lại tin nhắn.';
const CONTEXT_LOST = 'Claude Code không còn lưu phiên của chat này. Lượt này bắt đầu ngữ cảnh mới; các tin nhắn cũ vẫn hiển thị nhưng Claude không đọc được.';
const COPY_ONLY = 'Claude Code không còn lưu phiên của chat này. Claude chỉ còn đọc được phần đã chép từ chat dự án, không đọc được các tin nhắn sau đó.';
// Claude desktop continues the same session without the notebook tools and adds its own guidance. Claude
// then goes on saying that the notebook is out of reach, even when these tools are back.
const backInSidebar = tools => `<system-reminder>
This conversation is back in the Colab sidebar. Guidance and tool lists that another app, such as Claude desktop, added earlier no longer apply.
The notebook tools are available in this session: ${tools.join(', ')}. Earlier statements that they are missing or were removed are out of date. Call mcp__notebook__colab_list_tools before saying that the notebook cannot be reached.
</system-reminder>`;
// The CLI writes larger results to a file, which this agent has no tool to read.
export const MAX_RESULT_CHARS = 500_000;

// A stopped CLI still writes its last transcript lines. The next process for the same chat
// directory waits for it, even when a tab switch has replaced the runtime object.
const exiting = new Map();

// Variables that describe a parent Claude Code session, or override choices made in the sidebar.
// Sign-in and routing variables (ANTHROPIC_*, Bedrock, Vertex, Foundry, CLAUDE_CONFIG_DIR) are kept.
const PARENT_SESSION = ['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_AGENT_SDK_MCP_NO_PREFIX',
  ...['SESSION_ID', 'CHILD_SESSION', 'ENTRYPOINT', 'EXECPATH', 'MESSAGING_SOCKET', 'MESSAGING_TOKEN', 'HOST_SESSION_ID', 'CHILD_NOTES_DIR',
    'SDK_HAS_HOST_AUTH_REFRESH', 'SIMPLE', 'SAFE_MODE', 'EFFORT_LEVEL'].map(name => 'CLAUDE_CODE_' + name)];

export function claudeEnvironment({ platform = process.platform, env = process.env, home } = {}) {
  const result = { ...(platform === 'darwin' ? macosEnvironment({ env, home }) : env) };
  for (const key of PARENT_SESSION) delete result[key];
  return Object.assign(result, {
    // Notebook tools have their own deadlines; the CLI default for HTTP servers is 60 seconds.
    MCP_TOOL_TIMEOUT: '600000', CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0', MAX_MCP_OUTPUT_TOKENS: '200000', ENABLE_TOOL_SEARCH: 'false',
    // The CLI keeps updating itself as usual, so new models appear without extra steps.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  });
}

export async function claudeCommand({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (env.CLAUDE_BINARY) return { command: env.CLAUDE_BINARY, args: [] };
  if (platform === 'darwin') return { command: await resolveMacExecutable('claude', { env, home }), args: [] };
  if (platform === 'win32') {
    const { execFile } = await import('node:child_process');
    const found = await new Promise(resolve => execFile('where.exe', ['claude'], { windowsHide: true },
      (error, stdout) => resolve(error ? [] : stdout.trim().split(/\r?\n/))));
    const packaged = 'node_modules/@anthropic-ai/claude-code/bin/claude.exe';
    const candidates = [...found.filter(file => /\.exe$/i.test(file)), path.join(home, '.local/bin/claude.exe'),
      ...found.map(file => path.join(path.dirname(file), packaged)), ...(env.APPDATA ? [path.join(env.APPDATA, 'npm', packaged)] : [])];
    for (const file of candidates) if (await access(file).then(() => true, () => false)) return { command: file, args: [] };
    const npmCli = 'node_modules/@anthropic-ai/claude-code/cli.js';
    const scripts = [...found.map(file => path.join(path.dirname(file), npmCli)), ...(env.APPDATA ? [path.join(env.APPDATA, 'npm', npmCli)] : [])];
    for (const script of scripts) if (await access(script).then(() => true, () => false)) return { command: process.execPath, args: [script] };
    // Windows would look for a bare name in the project folder first and could run a file from it.
    throw new Error(MISSING);
  }
  return { command: 'claude', args: [] };
}

export function claudeContent(input) {
  return input.map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    const image = part.type === 'image' && part.url?.match(/^data:([^;,]+);base64,(.+)$/s);
    if (image) return { type: 'image', source: { type: 'base64', media_type: image[1], data: image[2] } };
    throw new Error('Định dạng đính kèm này chưa được Claude hỗ trợ.');
  });
}

export function claudeModels(models = []) {
  // "Opus 5.5 · Best for everyday tasks" names the version; displayName is only "Opus".
  const versioned = model => {
    const name = model.description?.split(' · ')[0] || '';
    return name.length <= 40 && name.startsWith(model.displayName?.split(' ')[0]) ? name : model.displayName || model.value;
  };
  return models.filter(model => model?.value).map(model => {
    const isDefault = model.value === 'default';
    const target = isDefault && models.find(other => other !== model && other.resolvedModel && other.resolvedModel === model.resolvedModel);
    const efforts = model.supportsEffort === false ? [] : model.supportedEffortLevels || [];
    return { id: model.value, model: model.value, isDefault,
      displayName: isDefault ? 'Mặc định' + (target ? ` (${versioned(target)})` : '') : versioned(model),
      supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })) };
  });
}

// An older CLI may omit account details; then the first request decides.
export function claudeAccount(account) {
  if (!account) return { type: 'claude' };
  const present = value => Boolean(value && value !== 'none');
  if (account.subscriptionType) return { type: 'claude', planType: account.subscriptionType.replace(/^claude\s+/i, '') };
  if (present(account.apiKeySource)) return { type: 'claude', planType: 'API key' };
  if (present(account.apiProvider) && account.apiProvider !== 'firstParty') return { type: 'claude', planType: account.apiProvider };
  return account.email || present(account.tokenSource) ? { type: 'claude' } : null;
}

// Runs the user's own Claude Code CLI in headless mode, one process per active chat.
// The CLI owns sign-in; the bridge never reads its credentials. Built-in tools, user settings
// and other MCP servers stay off, so the notebook endpoint is the only thing it can reach.
export class ClaudeRuntime extends NotebookMcpRuntime {
  // cwd holds the bridge's own files; a project chat runs the CLI in the project instead.
  constructor(cwd, { catalog = false, command = claudeCommand, instructions, tools, startupTimeoutMs = 45_000, interruptTimeoutMs = 5000, idleTimeoutMs = 300_000 } = {}) {
    super(); Object.assign(this, { cwd, directory: cwd, catalog, command, instructions, startupTimeoutMs, interruptTimeoutMs, idleTimeoutMs, ...(tools ? { tools } : {}) });
  }

  mcpTools() { return super.mcpTools().map(tool => ({ ...tool, _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS } })); }
  checkToolResult(result) {
    const length = result.contentItems.reduce((total, item) => total + (item.text?.length || 0), 0);
    if (length > MAX_RESULT_CHARS) throw new Error(`The result has ${length} characters; the limit is ${MAX_RESULT_CHARS}. The tool call itself finished, so do not repeat an edit or execution. Read a smaller cell range, or one cell at a time.`);
  }

  async request(method, params = {}) {
    if (this.closed) throw new Error('Claude đã đóng. Gửi lại tin nhắn để kết nối lại.');
    if (method === 'model/list') return { data: claudeModels((await this.metadata()).models) };
    if (method === 'account/read') return { account: claudeAccount((await this.metadata()).account) };
    if (method === 'thread/start' || method === 'thread/resume') {
      // A live process still holds the previous conversation, for example after a chat reset.
      await this.stopProcess();
      this.resumable = method === 'thread/resume';
      this.threadId = this.resumable ? params.threadId : randomUUID();
      this.directory = params.cwd || this.cwd; this.project = params.project === true; this.title = params.title;
      // A session from another directory continues as a copy that the CLI makes here with the next message.
      this.fork = this.resumable ? params.fork : undefined;
      this.instructions = params.developerInstructions;
      // Text copied from another chat; a new CLI session does not know it yet.
      this.importedContext = params.importedContext;
      this.hasAnswers = params.hasAnswers;
      return { thread: { id: this.threadId }, model: params.model };
    }
    if (method === 'turn/start') {
      if (this.turn) throw new Error('Claude đang trả lời.');
      const content = claudeContent(params.input);
      if (params.model && !/^[a-z0-9][\w.:/@[\]-]*$/i.test(params.model)) throw new Error('Tên model Claude không hợp lệ.');
      const turn = this.turn = { id: randomUUID(), interrupted: false };
      const finished = new Promise(resolve => { turn.settle = resolve; });
      this.turnTask = this.runTurn(turn, params, content).then(() => finished);
      return { turn: { id: turn.id } };
    }
    if (method === 'turn/interrupt') {
      const turn = this.turn;
      if (!turn || turn.id !== params.turnId || turn.interrupted) return {};
      turn.interrupted = true;
      // Before the prompt is sent, runTurn notices the flag after its current step.
      if (!turn.sent) { this.process?.stop(); this.process?.child.kill(); return {}; }
      const active = this.process;
      turn.timer = setTimeout(() => active.child.kill('SIGKILL'), this.interruptTimeoutMs);
      this.control(active, { subtype: 'interrupt' }, this.interruptTimeoutMs).catch(() => active.child.kill('SIGKILL'));
      return {};
    }
    throw new Error(`Unsupported Claude method: ${method}`);
  }

  // The sidebar asks for the account and models together; one short-lived process answers both.
  metadata() {
    this.metadataTask ??= (async () => {
      const active = this.metadataProcess = await this.spawnProcess([]);
      try { return await this.initialize(active); }
      finally { this.metadataProcess = null; active.stop(); }
    })().finally(() => { this.metadataTask = null; });
    return this.metadataTask;
  }

  async spawnProcess(args, directory = this.cwd) {
    await mkdir(this.cwd, { recursive: true });
    const { command, args: prefix } = await this.command();
    if (this.closed) throw new Error('Đã hủy khởi động Claude.');
    const child = spawn(command, [...prefix, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--permission-mode', 'dontAsk', '--disable-slash-commands', '--no-chrome', ...args],
    { cwd: directory, env: claudeEnvironment(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const active = new JsonProcess(child);
    active.controls = new Map();
    active.exited = new Promise(resolve => {
      const finish = error => {
        active.failure ??= error?.code === 'ENOENT' ? new Error(MISSING) : error || new Error(DISCONNECTED);
        for (const reject of active.controls.values()) reject(null, active.failure);
        active.controls.clear(); resolve();
      };
      child.once('error', finish);
      // close, unlike exit, follows the last stdout line, which can explain the failure.
      child.once('close', () => finish());
    });
    active.stop = () => {
      active.close();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000); timer.unref();
      return active.exited.finally(() => clearTimeout(timer));
    };
    active.on('message', message => {
      if (message.type === 'control_response') {
        const response = message.response || {}, settle = active.controls.get(response.request_id);
        active.controls.delete(response.request_id);
        settle?.(response.response, response.subtype === 'success' ? null : new Error(response.error || 'Claude từ chối yêu cầu.'));
      } else if (message.type === 'control_request') {
        // Nothing here may grant the CLI more than its allowed tools.
        try { active.write({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'Not permitted in the Colab sidebar.' } }); } catch { /* The process is exiting. */ }
      } else {
        if (message.startup_failure_reason === 'resume_target_not_found' || message.errors?.some(text => /no conversation found/i.test(text))) active.missingSession = true;
        if (active === this.process) this.onEvent(message);
      }
    });
    return active;
  }

  control(active, request, timeoutMs = this.startupTimeoutMs) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        active.controls.delete(id);
        reject(new Error('Claude Code phản hồi quá lâu. Chạy claude trong Terminal để kiểm tra rồi thử lại.'));
      }, timeoutMs);
      const settle = (value, error) => { clearTimeout(timer); error ? reject(error) : resolve(value); };
      active.controls.set(id, settle);
      try { active.write({ type: 'control_request', request_id: id, request }); }
      catch (error) { active.controls.delete(id); settle(null, active.failure || error); }
    });
  }

  async initialize(active) {
    try { return await this.control(active, { subtype: 'initialize' }) || {}; }
    catch (error) {
      if (active.missingSession) throw Object.assign(new Error('Không tìm thấy phiên Claude.'), { missingSession: true });
      if (error.message !== DISCONNECTED) throw error;
      throw new Error(`Claude Code đã thoát khi khởi động. ${active.stderr.trim().slice(-600)}`.trim());
    }
  }

  async launch(params, check) {
    // The project may have been moved or replaced by a link since the last process.
    if (this.project) await checkProjectDirectory(this.directory);
    const tools = this.tools.map(tool => 'mcp__notebook__' + tool.name);
    const source = !this.resumable ? null : this.fork?.file ?? (await findClaudeSession(this.directory, this.threadId).catch(() => null))?.file;
    const shared = Boolean(source) && await isClaudeSessionShared(source).catch(() => false);
    const url = await this.listenMcp();
    // A new token per process: a stopped process can never call tools for a later turn.
    this.token = randomUUID();
    const config = path.join(this.cwd, `mcp-${randomUUID()}.json`);
    await mkdir(this.cwd, { recursive: true });
    try {
      // Command lines are visible to other local processes, so the token goes through a private file.
      await writeFile(config, JSON.stringify({ mcpServers: { notebook: { type: 'http', url, timeout: 600_000,
        headers: { Authorization: `Bearer ${this.token}` } } } }), { mode: 0o600 });
      check();
      const fork = this.resumable ? this.fork : undefined, forkId = fork && randomUUID();
      const active = this.process = await this.spawnProcess([
        '--mcp-config', config, '--allowedTools', tools.join(','),
        '--system-prompt', `${this.instructions || 'Use only the bound notebook MCP tools.'}\nThe notebook tools have the mcp__notebook__ prefix. Use only those tools.`,
        ...(params.model && params.model !== 'default' ? ['--model', params.model] : []),
        ...(params.effort ? ['--effort', params.effort] : []),
        ...(fork ? ['--resume', fork.file, '--fork-session', '--session-id', forkId] : [this.resumable ? '--resume' : '--session-id', this.threadId]),
      ], this.directory);
      active.key = JSON.stringify([params.model, params.effort]);
      active.context = this.resumable ? shared && backInSidebar(tools) : this.importedContext;
      active.forkId = forkId;
      active.title = !this.resumable || (fork && !fork.named) ? this.title : null;
      active.exited.then(() => this.onExit(active));
      check();
      const { account } = await this.initialize(active);
      check();
      if (!claudeAccount(account)) throw new Error(LOGIN);
    } finally { await rm(config, { force: true }); }
  }

  async ensureProcess(params, check) {
    clearTimeout(this.idleTimer);
    if (this.process && !this.process.closed && this.process.key === JSON.stringify([params.model, params.effort])) return;
    await this.stopProcess();
    check();
    try { await this.launch(params, check); }
    catch (error) {
      await this.stopProcess();
      check();
      if (!error.missingSession || !this.resumable) throw error;
      // The CLI removes old transcripts. Keep the thread ID, and say that the context is gone.
      this.resumable = false; this.fork = undefined;
      // Nothing is lost when a copied chat has not been answered yet: its text is sent again.
      if (!this.importedContext) this.notify('error', { message: CONTEXT_LOST });
      else if (this.hasAnswers) this.notify('error', { message: COPY_ONLY });
      await this.launch(params, check);
    }
  }

  async stopProcess() {
    clearTimeout(this.idleTimer);
    const active = this.process;
    this.process = null;
    if (active) {
      const stopped = active.stop().then(() => { if (exiting.get(this.cwd) === stopped) exiting.delete(this.cwd); });
      exiting.set(this.cwd, stopped);
    }
    await exiting.get(this.cwd);
  }

  async runTurn(turn, params, content) {
    const check = () => { if (this.closed || turn.interrupted) throw new Error('Đã dừng.'); };
    try {
      // Let the caller record the turn ID before any event for it.
      await new Promise(resolve => setImmediate(resolve));
      check();
      this.notify('turn/started', { turn: { id: turn.id } });
      await this.ensureProcess(params, check);
      check();
      turn.sent = true; this.resumable = true;
      if (this.process.context) content = [{ type: 'text', text: this.process.context }, ...content];
      this.process.context = null;
      this.process.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: this.threadId });
      // Sent after the prompt, so that a session never exists without one, and not as an argument,
      // which other local processes could read. A CLI without this request just keeps its own title.
      if (this.process.title) this.control(this.process, { subtype: 'rename_session', title: this.process.title }).catch(() => {});
      this.process.title = null;
    } catch (error) {
      await this.stopProcess();
      this.finishTurn(turn, 'failed', error);
    }
  }

  finishTurn(turn, status, error) {
    if (this.turn !== turn) return;
    clearTimeout(turn.timer);
    if (turn.interrupted || this.closed) status = 'interrupted';
    if (status === 'completed') this.hasAnswers = true;
    this.notify('turn/completed', { turn: { id: turn.id, status, ...(status === 'failed' ? { error: { message: errorText(error) } } : {}) } });
    this.turn = null;
    turn.settle();
    // An idle process holds memory; the next message resumes the same session.
    if (!this.closed) { this.idleTimer = setTimeout(() => this.stopProcess(), this.idleTimeoutMs); this.idleTimer.unref(); }
  }

  onExit(active) {
    if (this.process !== active) return;
    this.process = null;
    if (this.turn?.sent) this.finishTurn(this.turn, 'failed', active.failure);
  }

  failTurn(turn, message) {
    // The CLI would keep retrying a request that cannot succeed.
    this.finishTurn(turn, 'failed', new Error(message));
    this.stopProcess();
  }

  onEvent(message) {
    const turn = this.turn;
    if (!turn?.sent || message.parent_tool_use_id) return;
    if (message.type === 'stream_event') {
      const event = message.event || {};
      if (event.type === 'message_start') {
        turn.messageId = event.message?.id;
        // The copy exists once the model answers it. Until then the original stays the chat's session.
        if (this.process.forkId) {
          const movedTo = this.process.forkId;
          this.process.forkId = null; this.fork = undefined;
          this.notify('thread/moved', { movedTo }); this.threadId = movedTo;
        }
      }
      else if (event.type === 'content_block_start') {
        // A retried response reuses the item of the text it replaces.
        if (event.content_block?.type === 'text') turn.block = { id: turn.block?.id || `${turn.messageId}:${event.index}`, text: '' };
      } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && turn.block && !turn.interrupted) {
        turn.block.text += event.delta.text;
        this.notify('item/agentMessage/delta', { itemId: turn.block.id, delta: event.delta.text });
      }
    } else if (message.type === 'assistant') {
      // Errors arrive as synthetic assistant text and again in the result.
      if (message.error) { turn.error = message.error; return; }
      for (const block of message.message?.content || []) {
        if (block.type !== 'text' || !block.text) continue;
        const id = turn.block?.id || `${message.message.id}:${message.uuid}`;
        turn.block = null;
        this.notify('item/completed', { item: { id, type: 'agentMessage', text: block.text } });
      }
    } else if (message.type === 'system') this.onSystem(message, turn);
    else if (message.type === 'result') {
      if (!message.is_error && message.subtype === 'success') this.finishTurn(turn, 'completed');
      else if (turn.error === 'authentication_failed') this.failTurn(turn, LOGIN);
      else this.finishTurn(turn, 'failed', new Error(message.result || message.errors?.join('\n') || 'Claude báo lỗi. Thử gửi lại tin nhắn.'));
    }
  }

  onSystem(message, turn) {
    if (message.subtype === 'init' && message.mcp_servers?.some(server => server.name === 'notebook' && server.status === 'failed')) {
      this.failTurn(turn, 'Claude không kết nối được công cụ notebook. Gửi lại tin nhắn để thử lại.');
    } else if (message.subtype === 'api_retry') {
      // The first retries leave time for the CLI to refresh an expired sign-in.
      if (message.error === 'authentication_failed' && message.attempt >= 3) this.failTurn(turn, LOGIN);
      else this.notify('notice', { message: `Claude chưa phản hồi · Thử lại ${message.attempt}/${message.max_retries}` });
    } else if (message.subtype === 'status' && message.status === 'compacting') {
      turn.compaction = randomUUID();
      this.notify('item/started', { item: { id: turn.compaction, type: 'contextCompaction' } });
    } else if (message.subtype === 'compact_boundary') {
      this.notify('item/completed', { item: { id: turn.compaction || randomUUID(), type: 'contextCompaction' } });
      turn.compaction = null;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const active = this.process, busy = this.turn?.sent;
    if (busy) this.finishTurn(this.turn, 'interrupted');
    this.closeMcp('Claude đã đóng.');
    const stopped = this.stopProcess();
    const metadataStopped = this.metadataProcess?.stop(); this.metadataProcess?.child.kill();
    // Closing stdin lets an idle CLI exit by itself; a running turn must be ended.
    if (this.turn || busy) active?.child.kill();
    this.closing = Promise.allSettled([stopped, metadataStopped].filter(Boolean));
  }
}
