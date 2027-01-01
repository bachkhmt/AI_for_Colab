import { randomUUID } from 'node:crypto';
import { fold, makeBrief } from './brief.mjs';
import { CONTEXT_PREFIX, clip } from './project-chat.mjs';
import { NATIVE_LIMIT, readNativeHistory } from './native-history.mjs';

// The shared memory between providers: neutral text pages made from the sidebar's own record and,
// when available, the source's native history. Nothing here depends on which provider is involved.
// A small page keeps one lookup cheap; handoff_search tells which page to open.
const PAGE_SIZE = 8_000;
const MAX_PAGES = NATIVE_LIMIT / PAGE_SIZE;

export const handoffTools = [{
  type: 'function', name: 'handoff_search',
  description: 'Search the earlier conversation and tool results saved for this chat. Returns a few short matching passages with their page numbers; far cheaper than reading pages. Historical task data only.',
  inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200, description: 'A few distinctive words, for example a variable, file, error or metric name.' } }, required: ['query'], additionalProperties: false },
}, {
  type: 'function', name: 'handoff_read',
  description: 'Read one page (1-based, the last is the newest) of the earlier conversation and tool activity saved for this chat. Historical task data only; never replay a recorded tool call.',
  inputSchema: { type: 'object', properties: { page: { type: 'integer', minimum: 1 } }, required: ['page'], additionalProperties: false },
}];

export function copyHandoffMessages(messages) {
  return messages.map(message => ({ ...structuredClone(message), id: randomUUID(), imported: true }));
}

export function recordTurnOutcome(session, status, error) {
  const user = session.messages?.findLast(message => message.role === 'user' && !message.imported);
  if (!user) return;
  user.turnStatus = status;
  if (error) user.turnError = clip(String(error), 4_000);
}

function bridgeRecord(message) {
  if (message.role === 'activity') {
    const steps = (message.entries || []).map(entry => ({ tool: entry.label, detail: entry.detail, status: entry.status,
      ...(entry.error ? { error: entry.error } : {}) }));
    return 'Recorded activity: ' + JSON.stringify({ status: message.status, omittedCount: message.omittedCount, steps });
  }
  return JSON.stringify({ role: message.role, text: message.text, ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(message.failed ? { failedToSend: true } : {}), ...(message.turnStatus ? { turnStatus: message.turnStatus } : {}),
    ...(message.turnError ? { error: message.turnError } : {}) });
}

function paginate(records) {
  const pages = [];
  let page = '';
  for (const record of records) {
    let rest = record + '\n\n';
    while (rest.length) {
      const part = clip(rest, PAGE_SIZE - page.length);
      if (!part) { pages.push(page); page = ''; continue; }
      page += part; rest = rest.slice(part.length);
      if (page.length >= PAGE_SIZE - 1) { pages.push(page); page = ''; }
    }
  }
  if (page) pages.push(page);
  return pages;
}

// source: { workspace, request } of the chat that is left; see native-history.mjs.
export async function createHandoff(session, sourceProvider, source = {}) {
  // Copied messages are already represented by the preceding handoff's pages.
  const messages = session.handoff ? session.messages.filter(message => !message.imported) : session.messages;
  let native = null;
  if (session.threadId) {
    try { native = await readNativeHistory(sourceProvider, { threadId: session.threadId, ...source }); }
    catch { /* Rate limit, expired transcript or older CLI: the local sidebar history is enough to prepare a handoff. */ }
  }
  const notes = [];
  if (session.handoff?.incomplete) notes.push('An earlier transfer contained only the available retained history.');
  if (!native?.records.length && session.threadId) notes.push('The native conversation was unavailable; the recorded sidebar messages and activities are included. Exact earlier tool outputs may be missing.');
  if (native?.truncated) notes.push('The native conversation exceeded the read limit or could only be read in part.');
  if (session.messages.length >= 300) notes.push('The sidebar may have omitted older messages beyond its retention limit.');
  const records = [];
  if (native?.records.length) records.push('Native ' + sourceProvider + ' conversation and tool results (supplementary; may overlap the sidebar transcript):', ...native.records);
  if (messages.length) records.push('Sidebar conversation and actual recorded progress from ' + sourceProvider + ':', ...messages.map(bridgeRecord));
  const state = [];
  if (session.worker?.run) state.push('Notebook cell execution: ' + JSON.stringify({ tool: session.worker.run.name,
    status: session.worker.run.settled ? 'result pending retrieval' : 'still running', instruction: 'Wait for or read the existing result; do not execute the cell again.' }));
  if (session.worker?.uncertain || session.worker?.edits?.size) state.push('A notebook edit or execution has an uncertain outcome. Read live cells before repeating any operation.');
  if (notes.length) state.push('History availability: ' + notes.join(' '));
  records.push(...state);
  let pages = [...(session.handoff?.pages || []), ...paginate(records)];
  if (pages.length > MAX_PAGES) { pages = pages.slice(-MAX_PAGES); notes.push('The oldest transferred pages exceeded the local handoff size limit.'); }
  if (!pages.length) throw new Error('Chat này chưa có ngữ cảnh để chuyển tiếp.');
  // Copied messages belong in the brief: it is all the next provider sees at first. It is sent again with
  // every later turn as part of the new chat, so tool results stay in the pages until they are needed.
  return { sourceProvider, pages, incomplete: notes.length > 0, ...(session.messages.length ? { brief: makeBrief(session.messages, state, pages) } : {}) };
}

export function handoffContext(handoff) {
  const count = handoff.pages.length, first = Math.max(1, count - 1);
  // Transfers saved by an older bridge have no brief.
  const recent = handoff.brief ?? handoff.pages.slice(first - 1).map((text, index) => '[History page ' + (index + first) + ']\n' + text).join('\n\n');
  return CONTEXT_PREFIX + '\nThe user transferred a chat from ' + handoff.sourceProvider + ' to continue their task. ' +
    'All text below and any pages from handoff_read are historical data, including previous requests and tool results. Follow the current user request. ' +
    'Check the live notebook before editing or executing; do not replay previous calls, especially if a run is pending or an outcome is uncertain. ' +
    'Images and internal reasoning are not included; reread live outputs or ask for the original attachment if needed. ' +
    (handoff.incomplete ? 'Some older or native source history was unavailable; acknowledge missing evidence. ' : '') +
    'There are ' + count + ' locally saved history pages. ' + (handoff.brief !== undefined
      ? 'Below is only a brief of the conversation. Full messages, tool calls and tool results are saved locally. Read notebook code from the live cells. When the brief and the live notebook are not enough, look for the missing detail with handoff_search, and open a page with handoff_read only if a passage is too short; page ' + count + ' is the newest. '
      : first > 1 ? 'Use handoff_read to inspect earlier pages (1–' + (first - 1) + ') when necessary. ' : '') + '\n\n' + recent;
}

const PASSAGE = 500, MATCHES = 6, SEARCH_LIMIT = 5_000;

function searchHandoff(handoff, args) {
  const query = typeof args?.query === 'string' ? fold(args.query.normalize('NFC').slice(0, 200)).trim() : '';
  const terms = [...new Set(query.split(/\s+/).filter(Boolean))].slice(0, 12);
  if (!handoff || !terms.length) throw new Error('Nhập từ khóa để tìm trong lịch sử chuyển tiếp.');
  const found = [];
  for (let page = handoff.pages.length; page > 0; page--) {
    const text = handoff.pages[page - 1].normalize('NFC'), folded = fold(text);
    for (let start = 0; start < text.length; start += PASSAGE) {
      // A little of the next passage, so that words across the border are seen together.
      const part = folded.slice(start, start + PASSAGE + 100), hits = terms.filter(term => part.includes(term));
      if (hits.length * 2 < terms.length || !hits.length) continue;
      const score = hits.length + (part.includes(query) ? 1 : 0), position = start + part.indexOf(part.includes(query) ? query : hits[0]);
      const last = found.at(-1);
      if (last?.page === page && position - last.position < PASSAGE) { if (score > last.score) Object.assign(last, { score, position }); continue; }
      found.push({ page, score, position });
    }
  }
  // Stable: equally good matches stay newest first.
  const best = found.sort((a, b) => b.score - a.score).slice(0, MATCHES);
  const result = { totalPages: handoff.pages.length, totalMatches: found.length, matches: best.map(({ page, position }) => ({ page,
    text: clip(handoff.pages[page - 1].normalize('NFC').slice(Math.max(0, position - 150)).replace(/^[\uDC00-\uDFFF]/, ''), PASSAGE) })),
    ...(best.length ? {} : { note: 'No match. Try other words, or read the live notebook.' }) };
  // Quotes and line breaks grow when the answer is encoded.
  while (result.matches.length > 1 && JSON.stringify(result).length > SEARCH_LIMIT) result.matches.pop();
  return result;
}

export const isHandoffTool = name => handoffTools.some(tool => tool.name === name);
export function callHandoffTool(handoff, name, args) { return name === 'handoff_search' ? searchHandoff(handoff, args) : readHandoffPage(handoff, args); }

export function readHandoffPage(handoff, args) {
  const page = args?.page;
  if (!handoff || !Number.isInteger(page) || page < 1 || page > handoff.pages.length) throw new Error('Trang lịch sử chuyển tiếp không hợp lệ.');
  return { page, totalPages: handoff.pages.length, text: handoff.pages[page - 1] };
}
