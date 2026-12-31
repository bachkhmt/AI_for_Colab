// Render Markdown as DOM nodes and highlight only the literal text of code blocks.
// Code spans, formulas, links and bold. Whichever starts first wins, so code keeps its Markdown literal.
const inlinePattern = new RegExp([
  /(?<code>`[^`\n]+`)/,
  /(?<!\\)\$\$(?<display>[^$\n]+)\$\$/,
  // Prices and shell variables also use $. A formula touches both signs and is not part of a word.
  /(?<![\\$\w])\$(?=[^\s$])(?<formula>(?:\\.|[^\\$\n])+)(?<=\S)\$(?![\w$])/,
  /\\\((?<round>[^\n]{1,2000}?)\\\)/,
  /\\\[(?<square>[^\n]{1,2000}?)\\\]/,
  /\[(?<label>(?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((?<destination><[^<>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/,
  /\*\*(?=[^\s])(?<bold>(?:`[^`\n]+`|`(?![^`\n]*`)|[^`\n])+?)(?<=[^\s])\*\*/,
].map(pattern => pattern.source).join('|'), 'g');
const webPattern = /^https?:\/\/\S+$/i;
const localPathPattern = /^(?:file:\/\/|[a-z]:[\\/]|\/|~\/|\.{1,2}\/)|^[^:\n]+\.[a-z0-9]{1,8}(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/i;

function inline(parent, text) {
  let cursor = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const [source] = match, { code, label, destination, bold, display = match.groups.square, formula = match.groups.round } = match.groups;
    let node;
    if (code) {
      node = document.createElement('code');
      node.textContent = code.slice(1, -1);
    } else if (bold) {
      node = document.createElement('strong');
      inline(node, bold);
    } else {
      node = display || formula ? formulaNode(display || formula, Boolean(display)) : linkNode(label, destination.replace(/^<|>$/g, '').trim());
      if (!node) continue; // Not a formula or link target we understand: leave the text as written.
    }
    parent.append(document.createTextNode(text.slice(cursor, match.index)), node);
    cursor = match.index + source.length;
  }
  parent.append(document.createTextNode(text.slice(cursor)));
}

function formulaNode(source, displayMode) {
  const node = document.createElement('span');
  // An unfinished or unknown command throws. Without trust, KaTeX refuses links, images and HTML.
  try { globalThis.katex.render(source, node, { displayMode, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 1000 }); }
  catch { return null; }
  return node;
}

function linkNode(label, destination) {
  if (webPattern.test(destination)) {
    const link = document.createElement('a');
    link.href = destination;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    inline(link, label);
    return link;
  }
  if (!localPathPattern.test(destination)) return null;
  // The side panel cannot open files on disk, so show the name and keep the path in the tooltip.
  const file = document.createElement('span');
  file.className = 'file-ref';
  file.title = destination;
  inline(file, label);
  const line = destination.match(/(?::|#L)(\d+)(?::\d+|-L?\d+)?$/)?.[1];
  if (line && !label.includes(line)) file.append(` (line ${line})`);
  return file;
}

const renders = new WeakMap();
const fencePattern = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

// A formula on lines of its own, from $$ or \\[ to the matching end.
function readFormula(lines, start) {
  const opening = lines[start].match(/^ {0,3}(\$\$|\\\[)/)?.[1];
  if (!opening) return;
  const closing = opening === '$$' ? '$$' : '\\]', source = [];
  let rest = lines[start].trimStart().slice(2);
  for (let end = start; end < Math.min(lines.length, start + 100); rest = lines[++end]) {
    const position = rest.indexOf(closing);
    if (position < 0) { source.push(rest); continue; }
    if (rest.slice(position + 2).trim()) return; // More text follows on the line, so it belongs to a paragraph.
    source.push(rest.slice(0, position));
    return { type: 'formula', text: lines.slice(start, end + 1).join('\n'), source: source.join('\n').trim(), end: end + 1 };
  }
}

const itemPattern = /^( *)(?:[-*+]|(\d{1,9})[.)])[ \t]+(\S.*)$/;
const rulePattern = /^ *([-*_])(?: *\1){2,} *$/;

function readItem(line) {
  const [, spaces, number, text] = (rulePattern.test(line ?? '') ? null : line?.match(itemPattern)) || [];
  return text && { indent: spaces.length, ordered: number !== undefined, number: Number(number), text };
}

function readList(lines, start) {
  const first = readItem(lines[start]);
  if (!first || first.indent > 3) return;
  const items = [first];
  let end = start + 1;
  for (; end < lines.length; end++) {
    const line = lines[end], item = readItem(line);
    if (item) {
      if (item.indent < first.indent + 2 && item.ordered !== first.ordered) break;
      items.push(item);
    } else if (!line.trim()) {
      // A blank line stays inside the list only when the list goes on after it.
      const next = lines[end + 1], following = readItem(next);
      if (!following || (following.indent < first.indent + 2 && following.ordered !== first.ordered)) break;
    } else if (fencePattern.test(line) || /^ {0,3}(?:>|#{1,6}\s)/.test(line) || rulePattern.test(line) || readTable(lines, end) || readFormula(lines, end)) break;
    else items.at(-1).text += '\n' + line.trim();
  }
  return { type: 'list', text: lines.slice(start, end).join('\n'), items, end };
}

function listNode({ ordered, number }) {
  const list = document.createElement(ordered ? 'ol' : 'ul');
  if (ordered && number !== 1) list.start = number;
  return list;
}

function renderList({ items }) {
  const root = listNode(items[0]);
  const levels = [{ indent: items[0].indent, ordered: items[0].ordered, list: root }];
  for (const item of items) {
    while (levels.length > 1 && item.indent < levels.at(-1).indent) levels.pop();
    const level = levels.at(-1), parent = item.indent >= level.indent + 2 ? level.list.lastElementChild
      : levels.length > 1 && item.ordered !== level.ordered ? level.list.parentElement : null;
    if (parent) {
      if (item.indent < level.indent + 2) levels.pop();
      const list = listNode(item);
      parent.append(list);
      levels.push({ indent: item.indent, ordered: item.ordered, list });
    }
    const entry = document.createElement('li');
    inline(entry, item.text);
    levels.at(-1).list.append(entry);
  }
  return root;
}

function tableCells(line) {
  const text = line.trim();
  const cells = [];
  let start = 0;
  // An escaped pipe is content. Paired backslashes leave the following pipe unescaped.
  for (const match of text.matchAll(/\\[\\|]|\|/g)) {
    if (match[0] !== '|') continue;
    if (match.index > 0) cells.push(text.slice(start, match.index));
    start = match.index + 1;
  }
  if (!start) return null;
  if (start < text.length) cells.push(text.slice(start));
  return cells.map(cell => cell.trim().replace(/\\\|/g, '|'));
}

function readTable(lines, start) {
  const separator = lines[start + 1];
  if (!lines[start].includes('|') || !/^[ \t]*[|:-]/.test(separator || '')) return;
  const headers = tableCells(lines[start]);
  const delimiters = tableCells(separator) ?? [separator.trim()];
  if (!headers?.length || headers.length !== delimiters.length || !delimiters.every(cell => /^:?-+:?$/.test(cell))) return;

  const alignments = delimiters.map(cell => cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'left');
  const rows = [];
  let end = start + 2;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (fencePattern.test(line) || /^ {0,3}(?:>|#{1,6}\s|(?:[-+*]|\d{1,9}[.)])\s)/.test(line)) break;
    const cells = tableCells(line);
    if (!cells?.length) break;
    rows.push({ text: line, cells });
  }
  return { type: 'table', text: lines.slice(start, end).join('\n'), header: lines[start] + '\n' + separator,
    headers, alignments, rows, end };
}

function tableRow(cells, alignments, heading = false) {
  const row = document.createElement('tr');
  for (const [index, alignment] of alignments.entries()) {
    const cell = document.createElement(heading ? 'th' : 'td');
    if (heading) cell.scope = 'col';
    cell.style.textAlign = alignment;
    inline(cell, cells[index] ?? '');
    row.append(cell);
  }
  return row;
}

function renderTable(block, previous) {
  let wrapper = previous?.header === block.header ? previous.node : null;
  if (!wrapper) {
    previous = undefined;
    wrapper = document.createElement('div');
    wrapper.className = 'message-table';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', 'Bảng trong tin nhắn');
    const table = document.createElement('table');
    table.createTHead().append(tableRow(block.headers, block.alignments, true));
    table.createTBody();
    wrapper.append(table);
  }
  const body = wrapper.firstChild.tBodies[0];
  const previousRows = [...body.rows];
  for (const [index, row] of block.rows.entries()) {
    if (row.text === previous?.rows[index]?.text) continue;
    const next = tableRow(row.cells, block.alignments);
    if (previousRows[index]) previousRows[index].replaceWith(next);
    else body.append(next);
  }
  for (const row of previousRows.slice(block.rows.length)) row.remove();
  return wrapper;
}

export function renderMarkdown(target, text, { streaming = false } = {}) {
  const previous = renders.get(target);
  if (previous?.text === text && previous.streaming === streaming) return;
  const blocks = [];
  const addProse = value => {
    // The capture puts heading lines at odd positions, between the runs of ordinary text.
    for (const [position, part] of value.split(/^ {0,3}(#{1,6}[ \t]+[^\n]*)$/m).entries()) {
      if (position % 2) blocks.push({ type: 'heading', text: part.trimEnd() });
      else for (const paragraph of part.split(/\n\s*\n/)) {
        if (paragraph.trim()) blocks.push({ type: 'text', text: paragraph.trim() });
      }
    }
  };
  const lines = text.split(/\r?\n/);
  let prose = [];
  for (let index = 0; index < lines.length; index++) {
    const opening = lines[index].match(fencePattern);
    if (!opening || (opening[1][0] === '`' && opening[2].includes('`'))) {
      const block = readFormula(lines, index) || readTable(lines, index) || readList(lines, index);
      if (!block) prose.push(lines[index]);
      else {
        addProse(prose.join('\n'));
        prose = [];
        blocks.push(block);
        index = block.end - 1;
      }
      continue;
    }
    addProse(prose.join('\n'));
    prose = [];
    const [, fence, info] = opening;
    const codeLines = [];
    while (++index < lines.length) {
      const closing = lines[index].match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) break;
      codeLines.push(lines[index]);
    }
    const highlight = !streaming || index < lines.length;
    blocks.push({ type: 'code', text: codeLines.join('\n'), language: info.trim().split(/\s+/, 1)[0], highlight });
  }
  addProse(prose.join('\n'));
  let preceding = null;
  for (const [index, block] of blocks.entries()) {
    const old = previous?.blocks[index];
    if (old && old.type === block.type && old.text === block.text && old.language === block.language && old.highlight === block.highlight) {
      block.node = old.node;
    } else if (block.type === 'code') {
      const fragment = document.createDocumentFragment();
      appendCodeBlock(fragment, block.text, block.language, block.highlight);
      block.node = fragment.firstChild;
    } else if (block.type === 'table') {
      block.node = renderTable(block, old);
    } else if (block.type === 'list') {
      block.node = renderList(block);
    } else if (block.type === 'formula') {
      const formula = formulaNode(block.source, true);
      block.node = document.createElement('p');
      block.node.append(formula || block.text);
    } else if (block.type === 'heading') {
      const [, marks, title] = block.text.match(/^(#+)[ \t]+(.*?)(?:[ \t]+#+)?$/);
      block.node = document.createElement('h' + Math.min(marks.length + 1, 6));
      inline(block.node, title);
    } else {
      block.node = document.createElement('p');
      inline(block.node, block.text);
    }
    const expected = preceding ? preceding.nextSibling : target.firstChild;
    if (block.node !== expected) target.insertBefore(block.node, expected);
    preceding = block.node;
  }
  let excess = preceding ? preceding.nextSibling : target.firstChild;
  while (excess) { const next = excess.nextSibling; excess.remove(); excess = next; }
  renders.set(target, { text, blocks, streaming });
}

function appendCodeBlock(target, code, languageLabel, highlight) {
  const wrapper = document.createElement('div');
  wrapper.className = 'code-block';
  const header = document.createElement('div');
  header.className = 'code-header';
  const label = document.createElement('span');
  label.textContent = languageLabel || 'Code';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Sao chép';
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = 'Đã chép';
    } catch {
      button.textContent = 'Không thể chép';
    }
  });
  header.append(label, button);

  const pre = document.createElement('pre');
  const content = document.createElement('code');
  content.textContent = code;
  pre.append(content);
  wrapper.append(header, pre);
  target.append(wrapper);

  const language = languageLabel.toLowerCase().replace(/^c\+\+$/, 'cpp').replace(/^c#$/, 'csharp');
  const highlighter = globalThis.hljs;
  // Color streamed code once its fence closes or the final message arrives.
  if (highlight && code.length <= 20_000 && /^[a-z0-9_-]+$/.test(language) && highlighter?.getLanguage(language)) {
    content.classList.add('language-' + language);
    highlighter.highlightElement(content);
  }
}
