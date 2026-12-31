import { spawn } from 'node:child_process';
import { mkdir, access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { createOpencodeClient } from '@opencode-ai/sdk/v2/client';
import { dynamicTools } from './policy.mjs';
import { createOpenCodeV2Client } from './opencode-v2-client.mjs';
import { resolveMacExecutable, macosEnvironment } from './executables.mjs';
import { NotebookMcpRuntime, errorText } from './notebook-mcp.mjs';

const toolName = tool => 'notebook_' + tool.name;
const textOf = content => (content || []).filter(item => item.type === 'text').map(item => item.text).join('\n');

// Both API versions become { role, parts } or { role: 'outcome' }. Reasoning and text added by
// OpenCode or this bridge are left out.
function v2Message(message) {
  if (message.type === 'idle') return message.outcome === 'succeeded' ? [] : [{ role: 'outcome', status: message.outcome, error: message.error && errorText(message.error) }];
  if (message.type === 'user') return [{ role: 'user', parts: [{ type: 'text', text: message.text || '' }, ...(message.files || []).map(() => ({ type: 'file' }))] }];
  if (message.type !== 'assistant') return [];
  return [{ role: 'assistant', error: message.error && errorText(message.error), parts: (message.content || []).flatMap(part => part.type === 'text' ? [{ type: 'text', text: part.text }]
    : part.type === 'tool' ? [{ type: 'tool', name: part.name, arguments: part.state?.input, status: part.state?.status,
      result: textOf(part.state?.content) || (part.state?.error ? errorText(part.state.error) : '') }] : []) }];
}
function v1Message({ info, parts = [] }) {
  if (!['user', 'assistant'].includes(info?.role)) return [];
  return [{ role: info.role, error: info.error && errorText(info.error), parts: parts.flatMap(part => part.type === 'text' ? (part.synthetic || part.ignored ? [] : [{ type: 'text', text: part.text || '' }])
    : part.type === 'file' ? [{ type: 'file' }]
      : part.type === 'tool' ? [{ type: 'tool', name: part.tool, arguments: part.state?.input, status: part.state?.status, result: part.state?.output || part.state?.error || '' }] : []) }];
}

// Resolve npm installations without invoking a shell (.cmd on Windows).
export async function openCodeCommand({ platform = process.platform, env = process.env, home, resolvePackage = name => createRequire(import.meta.url).resolve(name) } = {}) {
  const childEnv = platform === 'darwin' ? macosEnvironment({ env, home }) : env;
  const identify = async command => {
    const { execFile } = await import('node:child_process');
    const version = await new Promise(resolve => execFile(command, ['--version'], { windowsHide: true, timeout: 5000, env: childEnv },
      (error, stdout) => resolve(error ? '' : stdout)));
    return { command, args: [], apiVersion: Number(version.match(/\bv?(\d+)\./)?.[1] || 1) >= 2 ? 2 : 1 };
  };
  if (env.OPENCODE_BINARY) return identify(env.OPENCODE_BINARY);
  if (platform === 'darwin') {
    const command = await resolveMacExecutable('opencode', { env, home });
    if (path.isAbsolute(command)) return identify(command);
  }
  if (platform === 'win32') {
    const { execFile } = await import('node:child_process');
    const paths = await new Promise(resolve => execFile('where.exe', ['opencode'], { windowsHide: true },
      (error, stdout) => resolve(error ? [] : stdout.trim().split(/\r?\n/))));
    const exe = paths.find(file => /\.exe$/i.test(file));
    if (exe) return identify(exe);
    if (process.env.APPDATA) {
      const installed = path.join(process.env.APPDATA, 'npm/node_modules/@opencode/cli/bin/opencode.exe');
      if (await access(installed).then(() => true, () => false)) return { command: installed, args: [], apiVersion: 2 };
    }
    for (const file of paths) {
      const v2 = path.join(path.dirname(file), 'node_modules/@opencode/cli/bin/opencode.exe');
      if (await access(v2).then(() => true, () => false)) return { command: v2, args: [], apiVersion: 2 };
      const script = path.join(path.dirname(file), 'node_modules/opencode-ai/bin/opencode');
      if (await access(script).then(() => true, () => false)) return { command: process.execPath, args: [script] };
    }
  }
  try {
    const entry = resolvePackage('@opencode/cli/package.json');
    // The package may call its Unix native binary opencode.exe too. Follow its
    // declared entry instead of inferring the executable's format from a suffix.
    const metadata = JSON.parse(await readFile(entry, 'utf8'));
    const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.opencode;
    if (!bin) throw new Error('OpenCode package has no CLI entry');
    const command = path.resolve(path.dirname(entry), bin);
    if (await access(command).then(() => true, () => false)) return identify(command);
  } catch { /* Older optional CLI package is still supported. */ }
  try {
    const entry = resolvePackage('opencode-ai/package.json');
    return { command: process.execPath, args: [path.join(path.dirname(entry), 'bin/opencode')] };
  } catch { return { command: 'opencode', args: [] }; }
}

export function openCodeConfig(url, token, tools = dynamicTools()) {
  const permissions = { '*': 'deny', ...Object.fromEntries(tools.map(tool => [toolName(tool), 'allow'])) };
  return {
    autoupdate: false, share: 'disabled', snapshot: false, lsp: false, formatter: false,
    permission: permissions,
    agent: { 'colab-sidebar': { description: 'Work only with the bound Colab notebook', mode: 'primary', permission: permissions } },
    ...(url ? { mcp: { notebook: { type: 'remote', url, headers: { Authorization: `Bearer ${token}` }, oauth: false, timeout: 290_000 } } } : {}),
  };
}

export function openCodeParts(input) {
  return input.map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'image' && part.url?.startsWith('data:')) {
      return { type: 'file', mime: part.url.slice(5, part.url.indexOf(';')), url: part.url };
    }
    throw new Error('Định dạng đính kèm này chưa được OpenCode hỗ trợ.');
  });
}

// One lazily started server per active OpenCode chat. Its MCP endpoint and token
// belong to that chat, so concurrent notebooks cannot share a tool connection.
// The adapter normalizes events at the boundary; the notebook policy stays in SidebarService.
export class OpenCodeRuntime extends NotebookMcpRuntime {
  constructor(cwd, { catalog = false, command = openCodeCommand, clientFactory = createOpencodeClient, startupTimeoutMs = 45_000, instructions, tools } = {}) {
    super(); Object.assign(this, { cwd, catalog, command, clientFactory, startupTimeoutMs, instructions, ...(tools ? { tools } : {}) });
  }

  async start() {
    if (this.closed) throw new Error('OpenCode đã đóng. Gửi lại tin nhắn để kết nối lại.');
    if (this.starting) return this.starting;
    if (this.client) return this;
    this.starting = this.boot();
    try { return await this.starting; }
    catch (error) { this.close(); throw error; }
    finally { this.starting = null; }
  }

  async boot() {
    await mkdir(this.cwd, { recursive: true });
    this.token = randomUUID();
    const mcpUrl = this.catalog ? null : await this.listenMcp();
    const executable = await this.command();
    const rules = [{ action: '*', resource: '*', effect: 'deny' }, ...this.tools.map(tool => ({ action: toolName(tool), resource: '*', effect: 'allow' }))];
    const config = executable.apiVersion === 2 ? {
      update: 'disable', share: 'disabled', snapshots: false, lsp: false, formatter: false, permissions: rules,
      agents: { 'colab-sidebar': { mode: 'primary', system: this.instructions || 'Use only the bound notebook MCP tools.', permissions: rules } },
      ...(mcpUrl ? { mcp: { servers: { notebook: { type: 'remote', url: mcpUrl, headers: { Authorization: `Bearer ${this.token}` }, oauth: false, codemode: false,
        timeout: { startup: 15_000, catalog: 15_000, execution: 290_000 } } } } } : {}),
    } : openCodeConfig(mcpUrl, this.token, this.tools);
    if (this.instructions && executable.apiVersion !== 2) config.agent['colab-sidebar'].prompt = this.instructions + '\nUse the notebook MCP tools even if their names are prefixed.';
    if (this.closed) throw new Error('Đã hủy khởi động OpenCode.');
    const env = { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_SERVER_PASSWORD: this.token,
      OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_DISABLE_PROJECT_CONFIG: 'true' };
    delete env.CODEX_THREAD_ID;
    this.child = spawn(executable.command, [...executable.args, 'serve', '--hostname=127.0.0.1', '--port=0'], {
      cwd: this.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const child = this.child;
    this.childExited = new Promise(resolve => { child.once('close', resolve); child.once('error', resolve); });
    child.on('exit', () => {
      this.client = null;
      if (!this.closed) { this.close(); this.emit('exit'); }
    });
    const url = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Khởi động OpenCode quá lâu. Kiểm tra opencode trong terminal rồi thử lại.')), this.startupTimeoutMs);
      const done = (error, value) => { clearTimeout(timer); error ? reject(error) : resolve(value); };
      this.child.stdout.on('data', chunk => {
        output = (output + chunk.toString()).slice(-16_000);
        const match = output.match(/(?:opencode )?server listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) { this.apiVersion = match[0].startsWith('opencode ') ? 1 : 2; done(null, match[1]); }
      });
      let stderr = '';
      this.child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
      this.child.once('error', error => done(new Error(error.code === 'ENOENT'
        ? 'Chưa tìm thấy OpenCode. Cài bằng npm install -g @opencode/cli, chạy opencode auth login rồi thử lại.' : error.message)));
      this.child.once('exit', code => done(new Error(`OpenCode đã thoát (${code}). ${stderr}`)));
    });
    if (this.closed) throw new Error('Đã hủy khởi động OpenCode.');
    const clientOptions = { baseUrl: url, directory: this.cwd, throwOnError: true,
      headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${this.token}`).toString('base64') } };
    this.client = this.apiVersion === 2 ? createOpenCodeV2Client(clientOptions, this) : this.clientFactory(clientOptions);
    return this;
  }

  async request(method, params = {}) {
    await this.start();
    const client = this.client;
    if (method === 'model/list' || method === 'account/read') {
      const { data } = await client.provider.list({}, { signal: AbortSignal.timeout(30_000) });
      const connected = new Set(data.connected);
      const providers = data.all.filter(provider => connected.has(provider.id));
      if (method === 'account/read') return { account: providers.length ? { type: 'opencode', providers: providers.map(p => p.name) } : null };
      const { data: config } = await client.config.get({}, { signal: AbortSignal.timeout(30_000) });
      const models = providers.flatMap(provider => Object.values(provider.models).filter(model => model.capabilities?.toolcall !== false)
        .map(model => ({ id: `${provider.id}/${model.id}`, model: `${provider.id}/${model.id}`, displayName: `${provider.name} · ${model.name}`,
          isDefault: `${provider.id}/${model.id}` === config.model,
          supportedReasoningEfforts: Object.keys(model.variants || {}).filter(value => /^[a-z][a-z0-9_-]{0,63}$/.test(value)).map(reasoningEffort => ({ reasoningEffort })) })));
      if (models.length && !models.some(model => model.isDefault)) models[0].isDefault = true;
      return { data: models };
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      const { data } = method === 'thread/start'
        ? await client.session.create({ title: 'Colab sidebar', permission: [
          { permission: '*', pattern: '*', action: 'deny' },
          ...this.tools.map(tool => ({ permission: toolName(tool), pattern: '*', action: 'allow' })),
        ] }, { signal: AbortSignal.timeout(30_000) })
        : await client.session.get({ sessionID: params.threadId }, { signal: AbortSignal.timeout(30_000) });
      // A session is only kept once it holds the text, so a resumed one never needs it again.
      if (params.importedContext && method === 'thread/start') {
        try { await this.addContext(data.id, params); }
        catch (error) {
          await client.session.delete({ sessionID: data.id }, { signal: AbortSignal.timeout(5000) }).catch(() => {});
          throw new Error(`Chưa nạp được ngữ cảnh vào chat OpenCode. ${errorText(error)}`);
        }
      }
      this.threadId = data.id; this.instructions = params.developerInstructions;
      return { thread: { id: data.id }, model: params.model };
    }
    if (method === 'thread/history') {
      const options = { signal: AbortSignal.timeout(20_000) }, sessionID = params.threadId;
      if (this.apiVersion === 2) {
        const { data, cursor } = await client.session.messages({ sessionID, limit: 100, cursor: params.cursor }, options);
        return { messages: data.flatMap(v2Message), cursor: data.length ? cursor?.next : null };
      }
      const { data } = await client.session.messages({ sessionID }, options);
      return { messages: data.toReversed().flatMap(v1Message), cursor: null };
    }
    if (method === 'turn/start') {
      if (this.turn) throw new Error('OpenCode đang trả lời.');
      const parts = openCodeParts(params.input);
      const turn = this.turn = { id: randomUUID(), texts: new Map(), roles: new Map(), interrupted: false, abort: new AbortController() };
      this.turnTask = this.runTurn(turn, params, parts);
      return { turn: { id: turn.id } };
    }
    if (method === 'turn/interrupt') {
      const turn = this.turn;
      if (!turn || turn.id !== params.turnId) return {};
      turn.interrupted = true;
      if (!turn.promptStarted) { turn.abort.abort(); return {}; }
      try { await client.session.abort({ sessionID: this.threadId }, { signal: AbortSignal.timeout(15_000) }); }
      catch (error) { turn.interrupted = false; throw error; }
      // Wait for the in-flight prompt to settle before allowing a second turn.
      return {};
    }
    throw new Error(`Unsupported OpenCode method: ${method}`);
  }

  // Adds text from another chat before the user's first message, without asking the model.
  async addContext(sessionID, { importedContext: text, model }) {
    const { session } = this.client, options = () => ({ signal: AbortSignal.timeout(30_000) });
    if (this.apiVersion === 2) {
      await session.addContext({ sessionID, id: 'msg_' + createHash('sha256').update(sessionID).digest('hex').slice(0, 26), text }, options());
      return;
    }
    const slash = model?.indexOf('/') ?? -1;
    await session.prompt({ sessionID, noReply: true, agent: 'colab-sidebar', parts: [{ type: 'text', text, synthetic: true }],
      ...(slash > 0 ? { model: { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) } } : {}) }, options());
    if (!(await session.messages({ sessionID, limit: 1 }, options())).data?.length) throw new Error('Bản OpenCode này chưa hỗ trợ nhận ngữ cảnh. Cập nhật OpenCode rồi thử lại.');
  }

  async runTurn(turn, params, parts) {
    let status = 'completed', failure;
    try {
      const readyTimer = setTimeout(() => { turn.streamError = new Error('Không kết nối được luồng trả lời OpenCode.'); turn.abort.abort(); }, 15_000);
      let iterator;
      try {
        const { stream } = await this.client.event.subscribe({}, { signal: turn.abort.signal, sseMaxRetryAttempts: 1,
          onSseError: error => { throw error; } });
        iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done) throw turn.streamError || new Error('Luồng trả lời OpenCode đã đóng.');
        this.onEvent(first.value, turn);
      } finally { clearTimeout(readyTimer); }
      const events = (async () => {
        for await (const event of { [Symbol.asyncIterator]: () => iterator }) {
          if (this.turn !== turn) break;
          this.onEvent(event, turn);
        }
        if (!turn.abort.signal.aborted && !turn.promptDone) throw new Error('Luồng trả lời OpenCode đã ngắt. Kiểm tra notebook trước khi gửi lại.');
      })();
      // Install a rejection handler immediately; no replay after an event-stream failure.
      events.catch(error => { if (!turn.abort.signal.aborted) { turn.streamError = error; turn.abort.abort(); } });
      if (turn.interrupted || this.closed) throw new Error('Đã dừng.');
      this.notify('turn/started', { turn: { id: turn.id } });
      let model;
      if (params.model) {
        const slash = params.model.indexOf('/');
        if (slash < 1 || slash === params.model.length - 1) throw new Error('Model OpenCode phải có dạng provider/model.');
        model = { providerID: params.model.slice(0, slash), modelID: params.model.slice(slash + 1) };
      }
      turn.promptStarted = true;
      const { data } = await this.client.session.prompt({ sessionID: this.threadId, model, variant: params.effort,
        agent: 'colab-sidebar', system: this.instructions + '\nThe notebook tools may have the notebook_ prefix. Use only those tools.', parts }, { signal: turn.abort.signal });
      turn.promptDone = true;
      if (data.info?.error) throw new Error(errorText(data.info.error));
      for (const part of data.parts || []) if (part.type === 'text') this.completeText(part, turn);
      if (turn.streamError) throw turn.streamError;
      if (turn.error) throw new Error(errorText(turn.error));
    } catch (error) {
      status = turn.interrupted || this.closed ? 'interrupted' : 'failed'; failure = { message: errorText(turn.streamError || error) };
      if (!this.closed && this.client) await this.client.session.abort({ sessionID: this.threadId }, { signal: AbortSignal.timeout(5000) }).catch(() => this.close());
    }
    finally {
      if (turn.interrupted) status = 'interrupted';
      turn.abort.abort();
      if (this.turn === turn) {
        this.notify('turn/completed', { turn: { id: turn.id, status, ...(failure ? { error: failure } : {}) } });
        this.turn = null;
      }
    }
  }

  completeText(part, turn) {
    const previous = turn.texts.get(part.id) || '';
    if (part.text?.startsWith(previous) && part.text.length > previous.length) {
      this.notify('item/agentMessage/delta', { itemId: part.id, delta: part.text.slice(previous.length) });
    }
    turn.texts.set(part.id, part.text || previous);
    this.notify('item/completed', { item: { id: part.id, type: 'agentMessage', text: part.text || previous } });
  }

  onEvent(event, turn) {
    if (this.apiVersion === 2) {
      const p = event.data || {};
      if (p.sessionID !== this.threadId) return;
      const id = `${p.assistantMessageID}:${p.ordinal}`;
      if (event.type === 'session.text.delta') {
        turn.texts.set(id, (turn.texts.get(id) || '') + p.delta);
        this.notify('item/agentMessage/delta', { itemId: id, delta: p.delta });
      } else if (event.type === 'session.text.ended') this.completeText({ id, text: p.text }, turn);
      else if (event.type.startsWith('session.execution.') && event.type !== 'session.execution.started') {
        if (event.type.endsWith('.failed')) turn.error = p.error;
        if (event.type.endsWith('.interrupted')) turn.interrupted = true;
        turn.completeV2?.();
      } else if (event.type === 'permission.asked' || event.type === 'form.created') {
        turn.error = { message: 'OpenCode cần thêm quyền hoặc thông tin. Hãy gửi thêm thông tin trong chat.' };
        this.client.session.abort({ sessionID: this.threadId }).catch(() => turn.abort.abort());
      }
      return;
    }
    const p = event.properties || {};
    if ((p.sessionID || p.part?.sessionID || p.info?.sessionID) !== this.threadId) return;
    if (event.type === 'message.updated') turn.roles.set(p.info.id, p.info.role);
    else if (event.type === 'message.part.delta' && p.field === 'text' && turn.roles.get(p.messageID) === 'assistant') {
      turn.texts.set(p.partID, (turn.texts.get(p.partID) || '') + p.delta);
      this.notify('item/agentMessage/delta', { itemId: p.partID, delta: p.delta });
    } else if (event.type === 'message.part.updated' && p.part.type === 'text' && turn.roles.get(p.part.messageID) === 'assistant') {
      this.completeText(p.part, turn);
    } else if (event.type === 'session.error') {
      turn.error = p.error;
    } else if (event.type === 'permission.asked' || event.type === 'question.asked' || event.type === 'permission.v2.asked' || event.type === 'question.v2.asked') {
      // Unexpected interactive requests must not leave the sidebar waiting forever.
      turn.error = { message: 'OpenCode yêu cầu quyền hoặc thông tin ngoài công cụ notebook. Hãy gửi thêm thông tin trong chat.' };
      this.client.session.abort({ sessionID: this.threadId }).catch(() => {});
    }
  }

  close() {
    this.closed = true;
    if (this.turn) { this.turn.interrupted = true; this.turn.abort.abort(); }
    this.closeMcp('OpenCode đã đóng.');
    const child = this.child;
    child?.kill(); this.client = null;
    if (child && this.childExited && child.exitCode === null) {
      let timer;
      this.closing = Promise.race([this.childExited, new Promise(resolve => { timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000); timer.unref(); })])
        .finally(() => clearTimeout(timer));
    }
  }
}
