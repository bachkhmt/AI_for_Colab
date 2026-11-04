// Render Markdown as DOM nodes and highlight only the literal text of code blocks.
function inline(parent, text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    parent.append(document.createTextNode(text.slice(cursor, match.index)));
    const node = document.createElement(match[0].startsWith('`') ? 'code' : 'strong');
    node.textContent = match[0].startsWith('`') ? match[0].slice(1, -1) : match[0].slice(2, -2);
    parent.append(node); cursor = match.index + match[0].length;
  }
  parent.append(document.createTextNode(text.slice(cursor)));
}

const renders = new WeakMap();

export function renderMarkdown(target, text) {
  const previous = renders.get(target);
  if (previous?.text === text) return;
  const blocks = [];
  const addProse = value => {
    for (const paragraph of value.split(/\n\s*\n/)) {
      if (paragraph.trim()) blocks.push({ type: 'text', text: paragraph.trim().replace(/^#{1,6}\s+/gm, '') });
    }
  };
  const lines = text.split(/\r?\n/);
  let prose = [];
  for (let index = 0; index < lines.length; index++) {
    const opening = lines[index].match(/^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/);
    if (!opening || (opening[1][0] === '`' && opening[2].includes('`'))) {
      prose.push(lines[index]);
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
    blocks.push({ type: 'code', text: codeLines.join('\n'), language: info.trim().split(/\s+/, 1)[0] });
  }
  addProse(prose.join('\n'));
  let preceding = null;
  for (const [index, block] of blocks.entries()) {
    const old = previous?.blocks[index];
    if (old && old.type === block.type && old.text === block.text && old.language === block.language) {
      block.node = old.node;
    } else if (block.type === 'code') {
      const fragment = document.createDocumentFragment();
      appendCodeBlock(fragment, block.text, block.language);
      block.node = fragment.firstChild;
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
  renders.set(target, { text, blocks });
}

function appendCodeBlock(target, code, languageLabel) {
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
  // The response is rendered on every streamed update. Keep very long blocks fast.
  if (code.length <= 20_000 && /^[a-z0-9_-]+$/.test(language) && highlighter?.getLanguage(language)) {
    content.classList.add('language-' + language);
    highlighter.highlightElement(content);
  }
}
