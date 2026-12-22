// Turns what one provider saved about a chat into neutral text records, oldest first. Readers feed
// the shared handoff memory and never know which provider receives it.
import { clip } from './project-chat.mjs';
import { readBoundClaudeHistory } from './claude-history.mjs';

export const CONTEXT_PREFIX = 'Provider handoff — historical context only.';
export const NATIVE_LIMIT = 8_400_000;
const PROJECT_CONTEXT_PREFIX = 'Earlier user and assistant messages from a separate ';
const READ_TIMEOUT = 20_000;
const MAX_NATIVE_REQUESTS = 80;
const tools = new Set(['colab_list_tools', 'colab_call_tool', 'project_list_files', 'project_read_file']);
const knownTool = name => typeof name === 'string' && tools.has(name.replace(/^(?:mcp__notebook__|notebook_)/, ''));
const inheritedText = text => text.startsWith(CONTEXT_PREFIX) || text.startsWith(PROJECT_CONTEXT_PREFIX);
const withoutReminders = text => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

// Notebook outputs carry images as base64 inside JSON text, sometimes with escaped line breaks.
// Read in short steps: one expression for a run of several megabytes overflows the regex stack.
const ENCODED_MINIMUM = 1_000;
function withoutEncodedData(text) {
  const first = /[A-Za-z0-9+/]{40}/g, more = /[A-Za-z0-9+/]{1,4096}/y;
  const lineBreak = /(?:\\{1,64}[nr]|\r?\n){1,4}(?=[A-Za-z0-9+/]{60})/y;
  const advance = (pattern, index) => { pattern.lastIndex = index; return pattern.test(text) ? pattern.lastIndex : 0; };
  let result = '', copied = 0, match;
  while ((match = first.exec(text))) {
    let end = first.lastIndex, next;
    while ((next = advance(more, end) || advance(lineBreak, end))) end = next;
    const data = text.slice(match.index, end);
    first.lastIndex = end;
    if (data.length < ENCODED_MINIMUM || !/[A-Z]/.test(data) || !/[a-z]/.test(data) || !/\d/.test(data)) continue;
    end = advance(/={1,2}/y, end) || end;
    result += text.slice(copied, match.index) + `[Encoded image or file omitted: ${data.length} characters. Read the live notebook output if needed.]`;
    copied = first.lastIndex = end;
  }
  return result + text.slice(copied);
}

function textParts(content, { prompt = false } = {}) {
  const text = typeof content === 'string' ? [content] : (Array.isArray(content) ? content : []).flatMap(block => {
    if (block?.type === 'text' || block?.type === 'inputText') return typeof block.text === 'string' ? [block.text] : [];
    if (['image', 'inputImage', 'localImage', 'inputAudio', 'document'].includes(block?.type)) return ['[Non-text attachment/output; inspect the original or notebook if needed.]'];
    return [];
  });
  return text.map(value => prompt ? withoutReminders(value) : value)
    .filter(value => value && (!prompt || !inheritedText(value))).join('\n');
}

function claudeEntry(entry) {
  if (!['user', 'assistant'].includes(entry.type) || entry.isMeta || (entry.origin && entry.origin.kind !== 'human')) return {};
  const content = entry.message?.content;
  if (entry.isApiErrorMessage) {
    const text = textParts(content);
    return text ? { records: [{ kind: 'error', text: 'Provider error: ' + text }] } : {};
  }
  const blocks = Array.isArray(content) ? content : [];
  const records = [];
  const text = textParts(content, { prompt: entry.type === 'user' });
  if (text) records.push({ kind: 'text', text: JSON.stringify({ role: entry.type, text, ...(entry.isCompactSummary ? { summary: true } : {}) }) });
  for (const block of blocks) {
    if (entry.type === 'assistant' && block?.type === 'tool_use' && knownTool(block.name)) {
      records.push({ kind: 'call', id: block.id, text: 'Tool call: ' + JSON.stringify({ id: block.id, name: block.name, arguments: block.input }) });
    } else if (entry.type === 'user' && block?.type === 'tool_result') {
      records.push({ kind: 'result', id: block.tool_use_id, text: 'Tool result: ' + JSON.stringify({ id: block.tool_use_id,
        isError: block.is_error, text: textParts(block.content) }) });
    }
  }
  return { records: records.map(record => ({ ...record, text: withoutEncodedData(record.text) })) };
}

async function readClaude({ threadId, workspace }) {
  const history = await readBoundClaudeHistory(workspace, threadId, claudeEntry);
  if (!history) return null;
  const calls = new Set(history.records.filter(record => record.kind === 'call').map(record => record.id).filter(Boolean));
  return { records: history.records.filter(record => record.kind !== 'result' || calls.has(record.id)).map(record => record.text), truncated: history.truncated };
}

function codexRecord(entry) {
  const item = entry.item ?? entry;
  if (item.type === 'userMessage') {
    const text = textParts(item.content, { prompt: true });
    return text && JSON.stringify({ role: 'user', text });
  }
  if (item.type === 'agentMessage' || item.type === 'plan') return typeof item.text === 'string' && JSON.stringify({ role: item.type === 'plan' ? 'plan' : 'assistant', text: item.text });
  if (item.type === 'dynamicToolCall' && knownTool(item.tool)) {
    return 'Tool call and result: ' + JSON.stringify({ tool: item.tool, arguments: item.arguments, status: item.status,
      success: item.success, result: textParts(item.contentItems) });
  }
  return null;
}

// Reads pages from the newest record back, within one time limit that also covers starting the
// provider. page() returns { entries, cursor } with the newest entry first.
async function readPages(page, toRecord) {
  const deadline = Date.now() + READ_TIMEOUT, records = [];
  let cursor, length = 0, truncated = false;
  for (let count = 0; count < MAX_NATIVE_REQUESTS; count++) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) { truncated = true; break; }
    let response;
    try { response = await withTimeout(page(cursor, timeout), timeout); }
    catch (error) { if (!records.length) throw error; truncated = true; break; }
    if (!Array.isArray(response?.entries)) { if (!records.length) return null; truncated = true; break; }
    for (const entry of response.entries) {
      const text = toRecord(entry);
      if (!text) continue;
      const record = withoutEncodedData(text);
      if (length + record.length > NATIVE_LIMIT) {
        records.push(clip(record, Math.max(0, NATIVE_LIMIT - length)) + '\n[Native record clipped.]');
        truncated = true; break;
      }
      length += record.length; records.push(record);
    }
    if (truncated || !response.cursor) break;
    if (cursor === response.cursor || count === MAX_NATIVE_REQUESTS - 1) { truncated = true; break; }
    cursor = response.cursor;
  }
  return { records: records.reverse(), truncated, deadline };
}

async function withTimeout(operation, timeout) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Local history read timed out')), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

async function readCodex({ threadId, request }) {
  const history = await readPages(async (cursor, timeout) => {
    const response = await request('thread/items/list', { threadId, sortDirection: 'desc', limit: 16, ...(cursor ? { cursor } : {}) }, timeout);
    return { entries: response?.data, cursor: response?.nextCursor };
  }, codexRecord);
  const timeout = Math.min(4_000, (history?.deadline ?? 0) - Date.now());
  if (timeout > 0) {
    try {
      const { data } = await withTimeout(request('thread/turns/list', { threadId, sortDirection: 'desc', limit: 16, itemsView: 'notLoaded' }, timeout), timeout);
      if (Array.isArray(data)) for (const turn of data.toReversed()) history.records.push(outcomeRecord(turn.status, turn.error?.message));
    } catch { /* The sidebar also records the turn outcome. */ }
  }
  return history;
}

const outcomeRecord = (status, error) => 'Recorded turn outcome: ' + JSON.stringify({ status, ...(error ? { error } : {}) });

// One text for all records of a message keeps their order when pages are read backwards.
function openCodeRecord({ role, parts, status, error }) {
  if (role === 'outcome') return outcomeRecord(status, error);
  const records = parts.flatMap(part => {
    if (part.type === 'text') {
      const text = role === 'user' ? withoutReminders(part.text) : part.text;
      return text && !(role === 'user' && inheritedText(text)) ? [JSON.stringify({ role, text })] : [];
    }
    if (part.type === 'file') return [JSON.stringify({ role, text: '[Non-text attachment/output; inspect the original or notebook if needed.]' })];
    return knownTool(part.name) ? ['Tool call and result: ' + JSON.stringify({ tool: part.name, arguments: part.arguments, status: part.status, result: part.result })] : [];
  });
  if (error) records.push('Provider error: ' + error);
  return records.join('\n\n');
}
const readOpenCode = ({ threadId, request }) =>
  readPages(async (cursor, timeout) => {
    const response = await request('thread/history', { threadId, cursor }, timeout);
    return { entries: response?.messages, cursor: response?.cursor };
  }, openCodeRecord);

// Optional, one per provider. Without a reader the sidebar's own record is transferred.
const readers = { codex: readCodex, claude: readClaude, opencode: readOpenCode };

// source: threadId, workspace (the provider's working directory for this chat) and
// request(method, params, timeout), which starts the provider only when a reader needs it.
export async function readNativeHistory(provider, source) {
  return Object.hasOwn(readers, provider) ? readers[provider](source) : null;
}
