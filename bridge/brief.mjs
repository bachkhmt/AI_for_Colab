import { clip } from './project-chat.mjs';

// The brief is all the next model sees of a chat at first, so what is left out is chosen by content:
// code keeps its signatures, prose keeps decisions, results and errors, and everything shortened says
// which history page has the full text. Plain code does this; no model is asked and nothing leaves the machine.
const BRIEF_LIMIT = 12_000;
const MESSAGE_LIMIT = 3_000;
const OUTLINE_LIMIT = 3_000;
const CODE_LIMIT = 900;
const LINE_LIMIT = 240;
const MESSAGE_START = '"text":"'; // How a message's text begins in the saved pages.

// Same length as its input, so positions in both match. "độ" finds "do" and the reverse.
const lower = text => { const all = text.toLowerCase(); return all.length === text.length ? all : text.replace(/[^]/g, char => { const one = char.toLowerCase(); return one.length === 1 ? one : char; }); };
export const fold = text => lower(text).replace(/[^\x00-\x7f]/g, char => char === 'đ' ? 'd' : char.normalize('NFD')[0]);

const SIGNATURE = /^\s*(?:(?:export|default|async|public|private|protected|static)\s+)*(?:def|class|function|interface|struct|fn|func)\s+\w|^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:function\b|\(.*=>|\w+\s*=>)|^\s*%%?writefile\b/;
const SETTING = /^\s*[A-Z][A-Z0-9_]{2,}\s*=|^\s*(?:self\.)?\w*(?:lr|learning_rate|batch_size|epochs?|seed|dropout|weight_decay|optimizer|criterion|scheduler)\w*\s*=/;
const ERROR = /\b(?:\w*error|\w*exception|traceback|that bai|failed|oom|nan)\b/;
const ERROR_VI = /(?:^|[^\p{L}])lỗi(?:$|[^\p{L}])/u; // Not folded: "lời" is a common word.
const DECISION = /\b(?:quyet dinh|ket luan|chot|thong nhat|chon|khong dung|khong duoc|thay vi|thay bang|bat buoc|luu y|quan trong|nguyen nhan|vi vay|nen dung|can lam|con lai|decid\w*|decision|conclu\w*|chose|choose|instead of|must|important|do not|never|root cause|because|todo|next step)\b/;
const METRIC = /\b(?:acc|accuracy|f1|auc|auroc|loss|precision|recall|sensitivity|specificity|dice|iou|mae|mse|rmse|kappa|qwk|r2|epochs?|lr|batch|seed)\b/;
const FILE = /[\w-]\.(?:py|ipynb|csv|tsv|json|ya?ml|pth?|ckpt|h5|npz|npy|parquet|xlsx|zip|m?js|md)\b/;

function importance(line, code) {
  const text = line.normalize('NFC'), plain = fold(text);
  if (text.startsWith('[Code shortened')) return 9;
  return (SIGNATURE.test(text) ? 4 : 0) + (code && SETTING.test(text) ? 3 : 0)
    + (ERROR.test(plain) || ERROR_VI.test(text.toLowerCase()) ? (code ? 1 : 3) : 0) + (!code && DECISION.test(plain) ? 3 : 0)
    + (/\d/.test(plain) && METRIC.test(plain) ? 3 : 0) + (FILE.test(plain) ? 2 : 0) + (!code && /\d[.,]\d|\d\s?%/.test(plain) ? 1 : 0);
}

// The most telling lines that fit, in their original order; "…" marks what was skipped.
function keyLines(text, space, { code = false, least = 1 } = {}) {
  const lines = text.split('\n').flatMap(line => !code && line.length > LINE_LIMIT ? line.split(/(?<=[.!?;])\s+/) : [line]);
  const ranked = [];
  lines.forEach((line, index) => {
    // A line is scored on what will be shown of it.
    const shown = clip(code ? line.trimEnd() : line.trim(), LINE_LIMIT), score = shown ? importance(shown, code) : 0;
    if (score >= least) ranked.push({ index, score, text: shown });
  });
  const kept = [];
  for (const line of ranked.sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (line.text.length + 3 > space) continue;
    kept.push(line); space -= line.text.length + 3;
  }
  kept.sort((a, b) => a.index - b.index);
  return kept.map((line, at) => (at && line.index > kept[at - 1].index + 1 ? '…\n' : '') + line.text).join('\n');
}

function splitCode(text) {
  const parts = [{ code: false, lines: [] }];
  for (const line of text.split('\n')) {
    const fence = /^\s*```/.test(line), last = parts.at(-1);
    if (fence && !last.code) parts.push({ code: true, lines: [line] });
    else { last.lines.push(line); if (fence) parts.push({ code: false, lines: [] }); }
  }
  return parts.filter(part => part.lines.length).map(part => ({ code: part.code, text: part.lines.join('\n') }));
}

function shorten(text, pageOf) {
  if (text.length <= MESSAGE_LIMIT) return text;
  const where = (part, start = '') => { const page = pageOf(part, start); return page ? 'history page ' + page : 'history pages'; };
  // Long code first: what surrounds it often fits then.
  const parts = splitCode(text);
  let length = text.length;
  for (const part of parts.filter(part => part.code).sort((a, b) => b.text.length - a.text.length)) {
    if (length <= MESSAGE_LIMIT || part.text.length <= CODE_LIMIT) break;
    const lines = part.text.split('\n'), language = clip(lines[0].trim().slice(3).trim(), 30);
    // Room that the rest of the message leaves free goes to more of the code.
    const space = Math.max(CODE_LIMIT, Math.min(CODE_LIMIT * 2, MESSAGE_LIMIT - length + part.text.length));
    const outline = `[Code shortened: ${language ? language + ', ' : ''}${lines.length} lines; full text in ${where(part.text)}]\n`
      + keyLines(lines.slice(1).join('\n'), space - 120, { code: true }) + '\n[end of code]';
    if (outline.length >= part.text.length) continue;
    length += outline.length - part.text.length; part.text = outline;
  }
  const result = parts.map(part => part.text).join('\n');
  if (result.length <= MESSAGE_LIMIT) return result;
  const note = `\n[… shortened; full text in ${where(text, MESSAGE_START)} …]\n`, tail = 900, room = MESSAGE_LIMIT - tail - note.length * 2;
  // The middle gets up to half of the room; what it does not need goes to the start.
  const found = keyLines(result.slice(room >> 1, -tail), room >> 1), space = !found ? 0 : Math.min(room >> 1, found.length + 3 * found.split('\n').length);
  const start = clip(result, room - space), middle = found && keyLines(result.slice(start.length, -tail), space);
  return start + note + (middle ? middle + '\n[…]\n' : '') + result.slice(-tail).replace(/^[\uDC00-\uDFFF]/, '');
}

function entryText(message, pageOf) {
  if (message.role === 'activity') {
    const entries = message.entries || [], shown = entries.slice(-12);
    const steps = shown.map(entry => [entry.label, entry.detail && '(' + entry.detail + ')', entry.status, entry.error && ': ' + clip(entry.error, 300)].filter(Boolean).join(' '));
    const omitted = entries.length - shown.length + (message.omittedCount || 0);
    return steps.length ? '[Steps] ' + (omitted ? omitted + ' earlier; ' : '') + steps.join('; ') : '';
  }
  const files = message.attachments?.length ? '\n[Attached: ' + message.attachments.map(file => file.name).join(', ') + ']' : '';
  const outcome = message.failed || (message.turnStatus && message.turnStatus !== 'completed')
    ? `\n[This request ${message.failed ? 'could not be sent' : 'was ' + message.turnStatus}${message.turnError ? ': ' + clip(message.turnError, 600) : ''}]` : '';
  return `[${message.role === 'user' ? 'User' : 'Assistant'}] ` + shorten(message.text || '', pageOf) + files + outcome;
}

// Finds the page a text starts on. Records are stored as JSON, so the text is looked up in that form.
function pageFinder(pages) {
  const all = pages.join(''), ends = [];
  for (const page of pages) ends.push((ends.at(-1) || 0) + page.length);
  const find = (needle, before) => all.lastIndexOf(needle, before), encoded = text => JSON.stringify(clip(text, 160)).slice(1, -1);
  const page = position => position < 0 ? 0 : ends.findIndex(end => position < end) + 1;
  let before = Infinity;
  return {
    pageOf: (text, start) => page(find(start + encoded(text), Infinity)),
    // For messages from the newest to the oldest: a repeated "ok" is then the right one.
    olderPageOf: text => {
      if (before < 0) return 0;
      const position = find(MESSAGE_START + encoded(text), before);
      before = position - 1;
      return page(position);
    },
  };
}

// One line for each older message worth finding again; "done yet?" is not. Requests get at most half of
// the space, the newest first. Conclusions are taken by weight, so that an early decision in a long
// chat is not pushed out by later progress reports.
function outline(messages, space, olderPageOf) {
  const users = [], answers = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const { role, text = '' } = messages[index];
    if (role === 'activity' || !text.trim()) continue;
    const page = olderPageOf(text), line = role === 'user' ? clip(text.replace(/\s+/g, ' ').trim(), 160) : keyLines(text, LINE_LIMIT + 10, { least: 3 }).replace(/\n/g, ' ');
    const score = importance(line, false);
    if (role === 'user' ? line.length < 40 && score < 3 : !line) continue;
    (role === 'user' ? users : answers).push({ index, score, text: `- ${page ? 'p.' + page + ' ' : ''}${role === 'user' ? 'User' : 'Assistant'}: ${line}` });
  }
  answers.sort((a, b) => b.score - a.score || b.index - a.index);
  const kept = [];
  const take = (list, limit) => {
    while (list.length && list[0].text.length + 1 <= Math.min(limit, space)) { const line = list.shift(); kept.push(line); space -= line.text.length + 1; limit -= line.text.length + 1; }
  };
  take(users, space >> 1); take(answers, Infinity); take(users, Infinity);
  return { text: kept.sort((a, b) => a.index - b.index).map(line => line.text).join('\n'), omitted: users.length + answers.length };
}

// Newest messages get the space first. The first request and the latest one, with its outcome, are
// always kept: one long turn can fill the space with steps, and the latest request is what to continue.
export function makeBrief(messages, notes, pages) {
  const { pageOf, olderPageOf } = pageFinder(pages);
  const first = messages.findIndex(message => message.role === 'user'), latest = messages.findLastIndex(message => message.role === 'user');
  const goal = first >= 0 && first !== latest ? '[First request] ' + clip(messages[first].text || '', 1_500) : '';
  const request = latest >= 0 ? entryText(messages[latest], pageOf) : '';
  const total = BRIEF_LIMIT - notes.join('\n\n').length - goal.length - request.length - 400;
  const fill = space => {
    const kept = [];
    let index = messages.length - 1;
    for (; index >= 0; index--) {
      if (index === latest) { kept.unshift(request); continue; }
      const text = entryText(messages[index], pageOf);
      if (text.length + 2 > space) break;
      if (text) { kept.unshift(text); space -= text.length + 2; }
    }
    return { kept, index };
  };
  let { kept, index } = fill(total);
  if (index >= 0) {
    // Not everything fits: part of the space goes to a list of what is left out.
    const room = Math.max(0, Math.min(OUTLINE_LIMIT, total));
    ({ kept, index } = fill(total - room));
    // Messages in the brief are passed too, so that the page search starts at the right place.
    for (let at = messages.length - 1; at > index; at--) if (messages[at].role !== 'activity' && messages[at].text) olderPageOf(messages[at].text);
    const older = outline(messages.slice(0, index + 1).filter((_, at) => at !== latest && !(goal && at === first)), room, olderPageOf);
    kept.unshift(...(goal && first <= index ? [goal] : []), '[Older messages are in the history pages.'
      + (older.text ? ' Key points, with their page:' + (older.omitted ? ` (${older.omitted} more are not listed; use handoff_search)` : '') + ']\n' + older.text : ']'),
      ...(index > latest && request ? [request, '[Earlier steps of this request are in the history pages.]'] : []));
  }
  return [...kept, ...notes].join('\n\n');
}
