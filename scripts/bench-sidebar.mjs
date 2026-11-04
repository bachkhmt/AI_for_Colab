import { EventEmitter } from 'node:events';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { chromium } from 'playwright';
import { SidebarService } from '../bridge/runtime.mjs';

const label = process.argv[2] || 'current';
if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Use a simple benchmark label.');
let encodeWork;
try { ({ encodeWork } = await import('../bridge/work-stream.mjs')); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
const codex = new EventEmitter();
codex.close = () => {};
const service = new SidebarService('/unused', { codex });
const session = service.bind({ url: 'https://colab.research.google.com/drive/benchmark' });
session.threadId = 'benchmark';
let wireBytes = 0;
let workEvents = 0;
const stream = new Map();
service.on('event', event => {
  if (event.type !== 'work') return;
  wireBytes += Buffer.byteLength(JSON.stringify({ event: encodeWork ? encodeWork(event, stream) : event }));
  workEvents++;
});
await service.onCodex({ method: 'turn/started', params: { threadId: session.threadId, turn: { id: 'turn' } } });
for (let index = 0; index < 100; index++) {
  const item = { id: String(index), type: 'webSearch', query: 'Google Colab notebook documentation' };
  for (const method of ['item/started', 'item/completed']) {
    await service.onCodex({ method, params: { threadId: session.threadId, turnId: 'turn', item } });
  }
}
const group = structuredClone(session.messages[0]);
await service.close();
const browser = await chromium.launch({ channel: 'chromium' });
let rendering;
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 880 } });
  await page.route('http://benchmark.test/**', async route => {
    const filename = new URL(route.request().url()).pathname.slice(1);
    if (['work-log.js', 'render.js'].includes(filename)) {
      await route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../extension/' + filename, import.meta.url)) });
    } else {
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="work"></div><div id="code"></div>' });
    }
  });
  await page.goto('http://benchmark.test/');
  await page.addScriptTag({ content: await readFile(new URL('../extension/vendor/highlightjs/highlight.min.js', import.meta.url), 'utf8') });
  rendering = await page.evaluate(async message => {
    const { renderWorkLog } = await import('/work-log.js');
    const { renderMarkdown } = await import('/render.js');
    const percentile = (values, ratio) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * ratio)];
    const target = document.querySelector('#work');
    renderWorkLog(target, message);
    const nodes = [...target.querySelectorAll('.work-entry')];
    message.entries.at(-1).durationMs = 1234;
    renderWorkLog(target, message);
    const replacedRows = nodes.filter(node => !node.isConnected).length;
    target.querySelector('details').open = false;
    const closedNodes = [...target.querySelectorAll('.work-entry')];
    const workTimes = [];
    for (let index = 0; index < 200; index++) {
      message.entries.at(-1).durationMs = 1500 + index;
      const started = performance.now();
      renderWorkLog(target, message);
      workTimes.push(performance.now() - started);
    }
    const closedReplacedRows = closedNodes.filter(node => !node.isConnected).length;
    const original = hljs.highlightElement;
    let highlights = 0;
    hljs.highlightElement = function (...args) { highlights++; return original.apply(this, args); };
    const fence = String.fromCharCode(96).repeat(3);
    const block = fence + 'python\nimport pandas as pd\ndata = pd.read_csv("data.csv")\n' + fence;
    const codeTarget = document.querySelector('#code');
    renderMarkdown(codeTarget, block);
    const codeTimes = [];
    for (let index = 1; index <= 100; index++) {
      const started = performance.now();
      renderMarkdown(codeTarget, block + '\n\n' + 'More explanation. '.repeat(index));
      codeTimes.push(performance.now() - started);
    }
    return { replacedRows, closedReplacedRows, highlights,
      workP50Ms: percentile(workTimes, .5), workP95Ms: percentile(workTimes, .95),
      markdownP50Ms: percentile(codeTimes, .5), markdownP95Ms: percentile(codeTimes, .95) };
  }, group);
} finally { await browser.close(); }
const report = { label, date: new Date().toISOString(), node: process.version, cpu: os.cpus()[0]?.model,
  operations: 100, workEvents, wireBytes, rendering };
const directory = new URL('../test-results/', import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL('performance-' + label + '.json', directory), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
