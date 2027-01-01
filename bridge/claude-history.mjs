import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { CHAT_LIMIT, MESSAGE_LIMIT, MESSAGE_TEXT_LIMIT, TEXT_LIMIT, TURN_LIMIT, clip, isInheritedText } from './project-chat.mjs';
import { previousClaudeProjectDirectory } from './claude-project-alias.mjs';

// Claude Code has no command that lists its saved sessions, so this reads its transcript files.
// The format is internal to the CLI: unknown lines are skipped, and nothing here ever writes.
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EDGE_BYTES = 128 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const HEAD_LIMIT = 16 * CHUNK_BYTES;
// Transcripts can exceed 100 MB; recent turns are at the end.
const READ_LIMIT = 32 * CHUNK_BYTES;
const FOLDER_NAME_LIMIT = 200;

export const claudeConfigDirectory = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
// The CLI records composed characters (NFC); macOS can return the same name decomposed (NFD).
const comparable = directory => process.platform === 'win32' ? directory.normalize('NFC').toLowerCase() : directory.normalize('NFC');
const sameDirectory = (left, right) => typeof left === 'string' && comparable(left) === comparable(right);

async function sessionFolders(directory, env) {
  const root = path.join(claudeConfigDirectory(env), 'projects'), name = directory.normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length <= FOLDER_NAME_LIMIT) {
    const folder = path.join(root, name);
    return (await lstat(folder).catch(() => null))?.isDirectory() ? [folder] : [];
  }
  // The CLI shortens long names and appends a hash of the full path.
  const prefix = name.slice(0, FOLDER_NAME_LIMIT) + '-';
  return (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix)).map(entry => path.join(root, entry.name));
}

// The CLI resumes a session by ID only from the directory where it started. Returns that directory as
// the CLI records it, which can be the real path behind a link, or null when the session is not there.
export async function findClaudeSession(directory, sessionId, { env = process.env } = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  for (const candidate of new Set([await realpath(directory).catch(() => directory), directory])) {
    for (const folder of await sessionFolders(candidate, env)) {
      const file = path.join(folder, sessionId + '.jsonl');
      try { if ((await lstat(file)).isFile()) return { directory: candidate, file }; }
      // An unreadable session is not a missing one: starting again elsewhere would lose its context.
      catch (error) { if (error.code !== 'ENOENT') throw new Error('Không đọc được phiên Claude trên máy. Kiểm tra quyền của thư mục ~/.claude rồi thử lại.'); }
    }
  }
  return null;
}

function parseLine(line) {
  if (!line.trim()) return null;
  try { const entry = JSON.parse(line); return entry && typeof entry === 'object' ? entry : null; }
  catch { return null; } // A line cut by the read window, or still being written.
}

async function readRange(handle, start, length) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, start + offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}

async function withSession(file, read) {
  let handle;
  try {
    if (!(await lstat(file))?.isFile()) return null;
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = await handle.stat();
    return info.isFile() ? await read(handle, info.size) : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code)) return null;
    throw error;
  } finally { await handle?.close(); }
}

const isScripted = entry => Boolean(entry?.entrypoint?.startsWith?.('sdk'));
const parseLines = buffer => buffer.toString('utf8').split('\n').map(parseLine).filter(Boolean);

// Reads both ends of a session file, or returns null when it belongs to another project. The
// folder name is not enough ("a-b" and "a/b" share one), so the directory where the
// session started, or the one it was moved to, has to match.
async function readEdges(handle, size, directory, { boundSession = false, aliasDirectory } = {}) {
  let length = EDGE_BYTES, head;
  // An image in the first prompt makes the first lines longer than the usual window.
  do { head = parseLines(await readRange(handle, 0, Math.min(size, length))); length *= 8; }
  while (!head.some(entry => entry.cwd) && length <= HEAD_LIMIT && length / 8 < size);
  const first = head.find(entry => entry.cwd);
  const tail = size > EDGE_BYTES ? parseLines(await readRange(handle, size - EDGE_BYTES, EDGE_BYTES)) : [];
  const entries = [...head, ...tail];
  // Scripted "claude -p" runs are left out, as in the CLI's own /resume list. The sidebar's chats look
  // the same but have a name, which the CLI writes again at the end of the file as the chat grows.
  if (isScripted(first) && !boundSession && !entries.some(entry => entry.type === 'custom-title')) return null;
  if (boundSession) return sameDirectory(first?.cwd, directory) || entries.some(entry => sameDirectory(entry.relocatedCwd, directory)) ? entries : null;
  // The encoded folder is still only a hint. A chat that started here stays listed after it
  // moves to a worktree, which can be deleted later. A chat from the associated old directory
  // must not have been moved elsewhere.
  const relocated = entries.findLast(entry => typeof entry.relocatedCwd === 'string')?.relocatedCwd;
  if (sameDirectory(first?.cwd, directory) || sameDirectory(relocated, directory)) return entries;
  return aliasDirectory && sameDirectory(first?.cwd, aliasDirectory) && (!relocated || sameDirectory(relocated, aliasDirectory)) ? entries : null;
}

function messageText(entry, content = entry.message?.content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
}

// Apps add context blocks around the words the user typed.
const withoutReminders = text => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

function promptText(text) {
  const command = text.match(/<command-name>([^<]*)<\/command-name>/);
  if (command && /^<command-/.test(text)) return `${command[1].trim()} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] || ''}`.trim();
  return /^<(?:local-command-|bash-)/.test(text) ? '' : text;
}

// Prompts that an app wrote, although they are stored like typed ones.
const isAppEvent = text => /^<(?:task-notification|[\w-]+-event)\b/.test(text);
const hasBlock = (entry, type) => Array.isArray(entry.message?.content) && entry.message.content.some(block => block?.type === type);

// 'prompt' starts a turn, 'event' starts one the user did not type, 'work' is a tool step,
// 'queued' is a message the user sent while the turn was running.
function describe(entry) {
  if (entry.type === 'assistant') {
    if (entry.isApiErrorMessage) return { kind: 'work' };
    if (hasBlock(entry, 'tool_use')) return { kind: 'work' };
    const text = messageText(entry);
    if (!text.trim()) return { kind: 'other' };
    // Text written before a tool call is progress commentary, not the answer.
    return entry.message.stop_reason === 'tool_use' ? { kind: 'work' } : { kind: 'answer', text };
  }
  if (entry.type === 'attachment') {
    const { type, commandMode, isMeta, origin, prompt } = entry.attachment || {};
    if (type !== 'queued_command' || commandMode !== 'prompt' || isMeta || (origin && origin.kind !== 'human')) return { kind: 'other' };
    const text = withoutReminders(messageText(entry, prompt));
    return isAppEvent(text) ? { kind: 'other' } : { kind: 'queued', text: promptText(text) };
  }
  if (entry.type !== 'user') return { kind: 'other' };
  if (hasBlock(entry, 'tool_result')) return { kind: 'work' };
  const blocks = entry.message?.content;
  const origin = entry.origin?.kind, content = withoutReminders(messageText(entry, Array.isArray(blocks)
    ? blocks.filter(block => typeof block?.text !== 'string' || !isInheritedText(block.text)) : blocks));
  if (origin && origin !== 'human') return { kind: 'event' };
  if (entry.isMeta || entry.isCompactSummary) return { kind: 'other' };
  if (/^\[Request interrupted by user/.test(content)) return { kind: 'work' };
  return isAppEvent(content) ? { kind: 'event' } : { kind: 'prompt', text: promptText(content) };
}

const oneLine = text => text.replace(/\s+/g, ' ').trim();

// Returns null for a session that holds no conversation, only settings the app saved.
function sessionTitle(entries, complete) {
  const kinds = entries.filter(entry => !entry.isSidechain).map(describe);
  if (complete && !kinds.some(item => item.kind === 'answer' || item.kind === 'work' || (item.kind === 'prompt' && item.text))) return null;
  const last = (type, field) => entries.findLast(entry => entry.type === type && typeof entry[field] === 'string' && entry[field].trim())?.[field];
  const title = last('custom-title', 'customTitle') || last('ai-title', 'aiTitle') || last('summary', 'summary') ||
    kinds.find(item => item.kind === 'prompt' && item.text)?.text || 'Chat Claude';
  return clip(oneLine(title), 120);
}

// Listing and importing use the same newest-first order, including when a
// session file is present under both the former name and the current name.
async function projectSessionFiles(directory, { env = process.env, desktopDir } = {}, sessionId) {
  const folders = new Map((await sessionFolders(directory, env)).map(folder => [folder, undefined]));
  const alias = await previousClaudeProjectDirectory(directory, { env, desktopDir });
  if (alias) for (const folder of await sessionFolders(alias, env)) folders.set(folder, alias);
  const files = [];
  for (const [folder, aliasDirectory] of folders) {
    for (const name of sessionId ? [sessionId + '.jsonl'] : await readdir(folder).catch(() => [])) {
      const id = name.slice(0, -6);
      if (!name.endsWith('.jsonl') || !SESSION_ID.test(id)) continue;
      const file = path.join(folder, name), info = await lstat(file).catch(() => null);
      if (info?.isFile()) files.push({ id, file, time: info.mtimeMs, aliasDirectory });
    }
  }
  return files.sort((a, b) => b.time - a.time);
}

export async function listClaudeChats(directory, options = {}) {
  const chats = [];
  for (const { id, file, aliasDirectory } of await projectSessionFiles(directory, options)) {
    if (chats.length === CHAT_LIMIT) break;
    if (chats.some(chat => chat.id === id)) continue;
    const chat = await withSession(file, async (handle, size) => {
      const entries = await readEdges(handle, size, directory, { aliasDirectory });
      if (!entries) return null;
      const title = sessionTitle(entries, size <= EDGE_BYTES);
      if (!title) return null;
      const fromAlias = aliasDirectory && sameDirectory(entries.find(entry => entry.cwd)?.cwd, aliasDirectory);
      return fromAlias ? { id, title: 'Thư mục cũ ' + path.basename(aliasDirectory) + ' · ' + title, renamedFrom: aliasDirectory } : { id, title };
    });
    if (chat) chats.push(chat);
  }
  return chats;
}

// Yields the entries of the file from last to first, one block of the file at a time.
async function* entriesBackwards(handle, size) {
  let end = size, rest = Buffer.alloc(0);
  const limit = Math.max(0, size - READ_LIMIT);
  while (end > limit) {
    const start = Math.max(limit, end - CHUNK_BYTES);
    const block = Buffer.concat([await readRange(handle, start, end - start), rest]);
    end = start;
    // The first line is complete only at the start of the file; otherwise it joins the next block.
    const cut = start === 0 ? 0 : block.indexOf(10) + 1;
    if (start > 0 && !cut) { rest = block; continue; }
    rest = block.subarray(0, cut);
    yield block.subarray(cut).toString('utf8').split('\n').reverse().map(parseLine).filter(Boolean);
  }
}

const hasEntry = (file, matches) => withSession(file, async (handle, size) => {
  for await (const block of entriesBackwards(handle, size)) if (block.some(matches)) return true;
  return false;
}).then(Boolean);

// Whether the user, or the bridge, has given this session a name.
export const isClaudeSessionNamed = file => hasEntry(file, entry => entry.type === 'custom-title');
// Whether the chat was also continued outside the sidebar, such as in Claude desktop.
export const isClaudeSessionShared = file => hasEntry(file, entry => typeof entry.entrypoint === 'string' && !isScripted(entry));

// Walks from the newest entry to its parents. A rewind leaves the abandoned branch in the file,
// and a parent can be stored after its child, so file order alone is not the conversation.
async function* conversationBackwards(handle, size, describeEntry = describe, onIncomplete) {
  const entries = new Map();
  let next;
  for await (const block of entriesBackwards(handle, size)) {
    for (const entry of block) {
      if (typeof entry.uuid !== 'string' || entry.isSidechain) continue;
      // A later copy of an entry is seen first and wins.
      if (!entries.has(entry.uuid)) entries.set(entry.uuid, { parent: entry.parentUuid || entry.logicalParentUuid, ...describeEntry(entry) });
    }
    if (!next && entries.size) {
      // The newest entry without a child; the last line can be a parent stored late.
      const parents = new Set([...entries.values()].map(entry => entry.parent));
      next = [...entries.keys()].find(id => !parents.has(id)) || entries.keys().next().value;
    }
    while (entries.has(next)) {
      const entry = entries.get(next);
      if (entry.visited) { onIncomplete?.(); return; }
      entries.set(next, { visited: true }); // Also ends a damaged, circular chain.
      yield entry;
      next = entry.parent;
      if (!next) return;
    }
  }
  if (next) onIncomplete?.();
}

// Unlike the project picker, a handoff already owns the exact local CLI session and
// needs its unfinished turn, tool calls and results as well as completed responses.
export async function readBoundClaudeHistory(directory, sessionId, describeEntry, { env = process.env } = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  for (const folder of await sessionFolders(directory, env)) {
    const history = await withSession(path.join(folder, sessionId + '.jsonl'), async (handle, size) => {
      if (!await readEdges(handle, size, directory, { boundSession: true })) return null;
      const records = [];
      let truncated = size > READ_LIMIT;
      for await (const entry of conversationBackwards(handle, size, describeEntry, () => { truncated = true; })) {
        if (entry.records?.length) records.push(...entry.records.toReversed());
      }
      return { records: records.reverse(), truncated };
    });
    if (history) return history;
  }
  return null;
}

export async function readClaudeTranscript(directory, sessionId, options = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('Chọn một cuộc chat Claude hợp lệ.');
  let found = false;
  for (const { file, aliasDirectory } of await projectSessionFiles(directory, options, sessionId)) {
    const selected = await withSession(file, async (handle, size) => {
      const entries = await readEdges(handle, size, directory, { aliasDirectory });
      if (!entries) return null;
      found = true;
      if (!sessionTitle(entries, size <= EDGE_BYTES)) return null;
      return { messages: await recentMessages(handle, size) };
    });
    if (selected) {
      // The newest usable transcript is the one shown in the picker, even if
      // its last turn has not finished. Never silently import an older copy.
      if (selected.messages.length) return selected.messages;
      break;
    }
  }
  throw new Error(found ? 'Chat này chưa có tin nhắn văn bản từ lượt đã hoàn tất.' : 'Không tìm thấy chat Claude này trong thư mục đã chọn.');
}

async function recentMessages(handle, size) {
  const messages = [];
  let remaining = TEXT_LIMIT, turns = 0, answer = [], queued = [], working = false;
  const add = (role, text) => {
    if (!text.trim() || !remaining || messages.length === MESSAGE_LIMIT) return;
    const excerpt = clip(text, Math.min(remaining, MESSAGE_TEXT_LIMIT));
    if (!excerpt) { remaining = 0; return; }
    messages.push({ id: randomUUID(), role, text: excerpt, imported: true });
    remaining -= excerpt.length;
  };
  for await (const { kind, text } of conversationBackwards(handle, size)) {
    if (kind === 'work') working = true;
    else if (kind === 'answer' && !working) answer.unshift(text);
    else if (kind === 'queued') queued.unshift(text);
    else if (kind === 'prompt' || kind === 'event') {
      // A turn without a final answer is still running or was stopped.
      if (answer.length) { add('assistant', answer.join('\n\n')); add('user', [text, ...queued].filter(Boolean).join('\n\n')); turns++; }
      answer = []; queued = []; working = false;
      if (turns === TURN_LIMIT || !remaining || messages.length === MESSAGE_LIMIT) break;
    }
  }
  return messages.reverse();
}
