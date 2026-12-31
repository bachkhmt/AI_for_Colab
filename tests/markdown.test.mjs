import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { notebookInstructions } from '../bridge/policy.mjs';

const types = { css: 'text/css', js: 'text/javascript', woff2: 'font/woff2' };

async function chat(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('http://chat.test/**', async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    // The same policy as the extension's own pages.
    if (!name) return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "script-src 'self'; object-src 'none'; img-src 'self' data:" },
      body: '<!doctype html><link rel="stylesheet" href="vendor/katex/katex.min.css"><link rel="stylesheet" href="sidepanel.css"><div id="body" class="message-body"></div><script src="vendor/katex/katex.min.js"></script>' });
    await route.fulfill({ contentType: types[name.split('.').at(-1)], body: await readFile(new URL('../extension/' + name, import.meta.url)) });
  });
  await page.goto('http://chat.test/');
  const render = (text, options) => page.evaluate(async ([text, options]) => {
    const { renderMarkdown } = await import('/render.js');
    const target = document.querySelector('#body');
    renderMarkdown(target, text, options);
    // What a reader sees: KaTeX adds a hidden MathML copy for screen readers.
    const visible = target.cloneNode(true);
    for (const copy of visible.querySelectorAll('.katex-mathml')) copy.remove();
    return { html: target.innerHTML, text: visible.textContent, formulas: [...target.querySelectorAll('annotation')].map(node => node.textContent),
      display: target.querySelectorAll('.katex-display').length };
  }, [text, options]);
  return { page, render, failures };
}

test('formulas in chat are typeset with the bundled fonts', async t => {
  const { page, render, failures } = await chat(t);
  const cases = [
    ['Phân phối $\\mathcal{N}(\\mu, \\sigma^2)$ (2 câu).', ['\\mathcal{N}(\\mu, \\sigma^2)'], 0],
    ['Với \\(x_i\\) và **đậm $y^2$**', ['x_i', 'y^2'], 0],
    ['$$\\sum_{i=1}^n x_i$$', ['\\sum_{i=1}^n x_i'], 1],
    ['Ta có:\n$$\n\\frac{a}{b}\n\n= c\n$$\nxong', ['\\frac{a}{b}\n\n= c'], 1],
    ['\\[ E = mc^2 \\]', ['E = mc^2'], 1],
    ['- mục $a_1$\n- mục $a_2$', ['a_1', 'a_2'], 0],
    ['| Ký hiệu |\n| --- |\n| $\\mu$ |', ['\\mu'], 0],
  ];
  for (const [text, formulas, display] of cases) {
    const result = await render(text);
    assert.deepEqual(result.formulas.map(formula => formula.trim()), formulas, text);
    assert.equal(result.display, display, text);
    assert.doesNotMatch(result.text, /\$|\\\(|\\\[/, text);
  }
  await render('$\\mathcal{N}(0, 1)$');
  const loaded = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter(font => font.status === 'loaded').map(font => font.family); });
  assert.ok(loaded.includes('KaTeX_Caligraphic'), 'script letters come from the extension, not from the computer');
  assert.deepEqual(failures, []);
});

test('text that only looks like a formula stays as written', async t => {
  const { render } = await chat(t);
  for (const text of ['Giá $5 đến $10', 'Từ $5-$10 mỗi giờ', 'Dùng $HOME/$USER', 'echo $PATH và $HOME', 'US$5 và US$6', 'Giá \\$5 và \\$6', 'công thức $\\frac{a}{b', 'lỗi $\\khongco{x}$', '$$\nchưa đóng', '$ x $']) {
    const result = await render(text);
    assert.deepEqual(result.formulas, [], text);
    assert.equal(result.text, text, text);
  }
  assert.match((await render('`$x$` là mã')).html, /<code>\$x\$<\/code>/);
});

test('formulas cannot load a page or run a script', async t => {
  const { page, render } = await chat(t);
  for (const text of ['$\\href{javascript:alert(1)}{x}$', '$\\url{https://evil.example}$', '$\\includegraphics{https://evil.example/a.png}$', '$\\htmlId{messages}{x}$', '$\\text{<img src=x onerror=alert(1)>}$', '$\\def\\a{\\a\\a}\\a$']) {
    await render(text);
    assert.equal(await page.locator('#body :is(a, img, script, [id], [onerror])').count(), 0, text);
  }
});

test('lists keep their order, nesting and numbering', async t => {
  const { page, render } = await chat(t);
  assert.match((await render('Đã tạo:\n\n- **Một**: `a`\n- Hai\n  tiếp theo\n\nHết')).html,
    /^<p>Đã tạo:<\/p><ul><li><strong>Một<\/strong>: <code>a<\/code><\/li><li>Hai\n {0,2}tiếp theo<\/li><\/ul><p>Hết<\/p>$/);
  assert.equal((await render('1. a\n   - b\n   - c\n2. d')).html, '<ol><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ol>');
  const fence = '`'.repeat(3);
  await render(`1. Chạy\n${fence}python\nx\n${fence}\n2. Xem`);
  assert.deepEqual(await page.locator('#body ol').evaluateAll(lists => lists.map(list => list.start)), [1, 2]);
  assert.equal((await render('- a\n1. b')).html, '<ul><li>a</li></ul><ol><li>b</li></ol>');
  for (const text of ['* * *', '-5 độ', '3.14 là pi']) assert.equal((await render(text)).html, `<p>${text}</p>`);
});

test('a formula appears once its end arrives while the answer is streaming', async t => {
  const { render } = await chat(t);
  const text = 'Mật độ $\\sigma^2$ và\n\n- mục $x$';
  for (let end = 1; end <= text.length; end++) await render(text.slice(0, end), { streaming: end < text.length });
  assert.deepEqual((await render(text)).formulas, ['\\sigma^2', 'x']);
});

test('a wide formula scrolls inside its message', async t => {
  const { page, render } = await chat(t);
  await render('$$' + Array.from({ length: 40 }, (_, index) => `x_{${index}}`).join(' + ') + '$$');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('the assistant avoids letters that Colab cannot show on macOS', () => {
  assert.match(notebookInstructions('https://colab.research.google.com/drive/a'), /\\mathscr instead of \\mathcal/);
});
