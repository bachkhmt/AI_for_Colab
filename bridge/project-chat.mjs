import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

// Limits for listing and copying earlier chats, shared by every provider.
export const CHAT_LIMIT = 24;
export const TURN_LIMIT = 12;
export const TEXT_LIMIT = 48_000;
export const MESSAGE_LIMIT = 48;
export const MESSAGE_TEXT_LIMIT = 12_000;
const ENTRY_LIMIT = 200;
const FILE_LIMIT = 64 * 1024;
const HISTORY_REQUEST_TIMEOUT = 10_000;

// Half of an emoji at the cut would make the whole request invalid JSON text for the model API.
export const clip = (text, length) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
const sameDirectory = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  (process.platform === 'win32' ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase() : left === right);

export async function projectDirectory(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) throw new Error('Đường dẫn thư mục không hợp lệ.');
  const input = value.trim();
  const directory = /^~[\\/]/.test(input) ? path.resolve(homedir(), input.slice(2)) : input;
  if (!path.isAbsolute(directory)) throw new Error('Nhập đường dẫn tuyệt đối tới thư mục dự án.');
  let resolved;
  try {
    resolved = await realpath(directory);
    if (!(await stat(resolved)).isDirectory()) resolved = undefined;
  } catch { /* Report the same error for inaccessible and missing paths. */ }
  if (!resolved) throw new Error('Không mở được thư mục dự án. Kiểm tra đường dẫn và quyền truy cập.');
  // The filesystem root, home, or an ancestor of home would expose account credentials.
  const home = await realpath(homedir()).catch(() => path.resolve(homedir()));
  if (resolved === path.parse(resolved).root || inside(resolved, home)) {
    throw new Error('Thư mục này quá rộng. Chọn đúng thư mục của một dự án.');
  }
  return resolved;
}

export async function checkProjectDirectory(directory) {
  if (await projectDirectory(directory) !== directory) throw new Error('Đường dẫn dự án đã đổi. Tạo chat với thư mục mới để tiếp tục.');
}

export async function listProjectChats(codex, directory) {
  // Chats made with another Codex sign-in on this machine are listed too, but marked: opening
  // one copies its text into a chat that is sent with the current account.
  const query = { cwd: directory, limit: CHAT_LIMIT };
  const [all, own] = await Promise.all([query, { ...query, currentAccountOnly: true }]
    .map(params => codex.request('thread/list', params, HISTORY_REQUEST_TIMEOUT)));
  if (!Array.isArray(all.data) || !Array.isArray(own.data)) throw new Error('Codex không trả về danh sách chat.');
  const ownIds = new Set(own.data.map(thread => thread.id));
  return all.data.filter(thread => sameDirectory(thread.cwd, directory) && !thread.ephemeral && thread.id)
    .map(thread => ({ id: thread.id, title: (thread.name || thread.preview || 'Chat Codex').slice(0, 120),
      ...(ownIds.has(thread.id) ? {} : { otherAccount: true }) }));
}

export async function readProjectTranscript(codex, directory, threadId) {
  if (typeof threadId !== 'string' || !/^[\w-]{1,128}$/.test(threadId)) throw new Error('Chọn một cuộc chat Codex hợp lệ.');
  const { data: matches } = await codex.request('thread/list', { cwd: directory, includedThreadIds: [threadId], limit: 1 }, HISTORY_REQUEST_TIMEOUT);
  if (!matches?.some(thread => thread.id === threadId && sameDirectory(thread.cwd, directory) && !thread.ephemeral)) {
    throw new Error('Không tìm thấy chat Codex này trong thư mục đã chọn.');
  }
  const { thread } = await codex.request('thread/read', { threadId, includeTurns: false }, HISTORY_REQUEST_TIMEOUT);
  if (thread?.id !== threadId || !sameDirectory(thread.cwd, directory) || thread.ephemeral) {
    throw new Error('Chat Codex này không thuộc thư mục đã chọn.');
  }
  const { data: turns } = await codex.request('thread/turns/list', { threadId, sortDirection: 'desc', limit: TURN_LIMIT, itemsView: 'notLoaded' }, HISTORY_REQUEST_TIMEOUT);
  if (!Array.isArray(turns)) throw new Error('Không đọc được lịch sử chat Codex.');
  const messages = [];
  let remaining = TEXT_LIMIT;
  for (const turn of turns.slice(0, TURN_LIMIT)) {
    if (turn.status !== 'completed') continue;
    const { data } = await codex.request('thread/items/list', { threadId, turnId: turn.id, sortDirection: 'desc', limit: 32,
      deferOutput: { commandExecution: true, mcpToolCall: true } }, HISTORY_REQUEST_TIMEOUT);
    if (!Array.isArray(data)) throw new Error('Không đọc được tin nhắn trong chat Codex.');
    for (const entry of data.slice(0, 32)) {
      const item = entry.item ?? entry;
      const role = item.type === 'userMessage' ? 'user' : item.type === 'agentMessage' && item.phase !== 'commentary' ? 'assistant' : null;
      if (!role) continue;
      const text = role === 'user' ? (item.content || []).filter(content => content.type === 'text').map(content => content.text).join('\n') : item.text;
      if (!text?.trim()) continue;
      const excerpt = clip(text, Math.min(remaining, MESSAGE_TEXT_LIMIT));
      if (!excerpt) return messages.reverse();
      messages.push({ id: randomUUID(), role, text: excerpt, imported: true });
      remaining -= excerpt.length;
      if (!remaining || messages.length === MESSAGE_LIMIT) return messages.reverse();
    }
  }
  if (!messages.length) throw new Error('Chat này chưa có tin nhắn văn bản từ lượt đã hoàn tất.');
  return messages.reverse();
}

export function projectCodexConfig(directory) {
  // Prevent trusted ancestor settings from enabling MCP servers in the sidebar.
  const projects = Object.create(null);
  for (let current = directory; ; current = path.dirname(current)) {
    projects[current] = { trust_level: 'untrusted' };
    if (current === path.dirname(current)) break;
  }
  return { projects, features: { hooks: false, plugins: false, shell_tool: false, multi_agent: false, multi_agent_v2: false },
    agents: { enabled: false }, web_search: 'disabled' };
}

export const projectTools = [
  { type: 'function', name: 'project_list_files', description: 'List files in a directory inside the selected read-only project. Use . for the project root.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } },
  { type: 'function', name: 'project_read_file', description: 'Read a UTF-8 text file up to 64 KiB inside the selected read-only project. Paths are relative to its root.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } },
];

function inside(directory, target) {
  const relative = path.relative(directory, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

const SECRET_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.codex', '.kube', '.docker', '.azure', '.gcloud']);
const SECRET_PAIRS = new Set(['.config/gh', '.config/gcloud', '.config/op']);
const SECRET_FILES = ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass', '.envrc', '.htpasswd'];
function isSecretPath(relativeTarget) {
  const segments = relativeTarget.split(path.sep).map(segment => segment.toLowerCase());
  if (segments.some(segment => SECRET_SEGMENTS.has(segment))) return true;
  if (segments.some((segment, index) => SECRET_PAIRS.has(segment + '/' + segments[index + 1]))) return true;
  const name = segments.at(-1);
  if (/\.(example|sample|template)$/.test(name)) return false;
  if (SECRET_FILES.includes(name) || /^id_(rsa|dsa|ed25519|ecdsa)/.test(name) || /\.(pem|key|p12|pfx|jks|keystore|ppk|tfvars)$/.test(name)) return true;
  if (/(^|[._-])(secrets?|credentials?)\.(json|ya?ml|toml|ini|env|txt|xml|properties|conf)$/.test(name) || /^service[-_]?account.*\.json$/.test(name)) return true;
  return name === '.env' || name.startsWith('.env.') || name.endsWith('.env');
}

export async function readProjectTool(directory, tool, argumentsValue, privatePaths = []) {
  if (!['project_list_files', 'project_read_file'].includes(tool)) throw new Error('Công cụ dự án không được hỗ trợ.');
  if (!directory) throw new Error('Chat này chưa có thư mục dự án.');
  const { path: relative } = (typeof argumentsValue === 'string' ? JSON.parse(argumentsValue) : argumentsValue) || {};
  if (typeof relative !== 'string' || !relative || relative.length > 4096 || relative.includes('\0') || path.isAbsolute(relative) || path.parse(relative).root) {
    throw new Error('Nhập đường dẫn tương đối trong dự án.');
  }
  await checkProjectDirectory(directory);
  const requested = path.resolve(directory, relative);
  if (!inside(directory, requested)) throw new Error('Đường dẫn nằm ngoài dự án.');
  const target = await realpath(requested);
  if (!inside(directory, target)) throw new Error('Đường dẫn nằm ngoài dự án.');
  const protectedPaths = await Promise.all(privatePaths.map(file => realpath(file).catch(() => path.resolve(file))));
  const isPrivate = file => protectedPaths.some(protectedPath => inside(protectedPath, file));
  if (isPrivate(target)) throw new Error('Đường dẫn này thuộc dữ liệu riêng của bridge.');

  if (tool === 'project_list_files') {
    const before = await lstat(target);
    if (!before.isDirectory()) throw new Error('Đường dẫn không phải thư mục.');
    const handle = await opendir(target);
    const entries = [];
    let count = 0;
    for await (const entry of handle) {
      if (++count > ENTRY_LIMIT) break;
      if (isPrivate(path.join(target, entry.name))) continue;
      if (entry.isDirectory() || entry.isFile()) entries.push({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' });
    }
    const after = await lstat(target);
    if (!after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino || target !== await realpath(requested)) {
      throw new Error('Thư mục dự án đã thay đổi trong lúc đọc.');
    }
    return { path: relative, entries, truncated: count > ENTRY_LIMIT };
  }
  // Personal Claude settings can hold tokens, also when the project is the .claude folder itself.
  if (isSecretPath(path.relative(directory, target)) || /[\\/]\.claude[\\/]settings\.local\.json$/i.test(target)) throw new Error('File này có thể chứa bí mật nên không được đọc.');
  const before = await lstat(target);
  if (!before.isFile() || before.size > FILE_LIMIT) throw new Error('Chỉ đọc được file văn bản thông thường tối đa 64 KiB.');
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || target !== await realpath(requested)) {
      throw new Error('File dự án đã thay đổi trong lúc mở.');
    }
    const buffer = Buffer.alloc(FILE_LIMIT + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > FILE_LIMIT) throw new Error('File vượt giới hạn 64 KiB.');
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) throw new Error('File không phải văn bản UTF-8.');
    return { path: relative, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } finally { await handle.close(); }
}
