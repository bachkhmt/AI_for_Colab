import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { ColabWorker } from '../bridge/runtime.mjs';
import { colabConnectionUrl } from '../bridge/policy.mjs';

// Public blank notebook, no Google login or user files. No cells are executed.
const url = 'https://colab.research.google.com/notebooks/empty.ipynb';
const root = fileURLToPath(new URL('../', import.meta.url));
const worker = new ColabWorker(root);
let browser;
try {
  await worker.start();
  browser = await chromium.launch({ channel: 'chromium', headless: true });
  const page = await browser.newPage({ locale: 'en-US' });
  // Grant only Colab's loopback permission in this disposable test profile.
  const cdp = await browser.newBrowserCDPSession();
  const { browserContextIds } = await cdp.send('Target.getBrowserContexts');
  await cdp.send('Browser.setPermission', {
    permission: { name: 'loopback-network' }, setting: 'granted',
    origin: new URL(url).origin, browserContextId: browserContextIds[0],
  });
  page.on('websocket', socket => {
    if (new URL(socket.url()).hostname === 'localhost') {
      console.log('Colab attempted local WebSocket.');
      socket.on('socketerror', error => console.error('Local WebSocket failed:', error));
    }
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35_000 });
  const opening = once(worker, 'message');
  const connection = worker.request('tools/call', { name: 'open_colab_browser_connection', arguments: {} });
  connection.catch(() => {});
  const [open] = await opening;
  const target = colabConnectionUrl(url, open.params.url);
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 35_000 });
  const dialog = page.getByRole('heading', { name: 'Connect to a local Colab MCP server', exact: true }).first();
  const connect = page.getByRole('button', { name: 'Connect', exact: true }).filter({ visible: true }).last();
  if (await Promise.race([dialog.waitFor({ timeout: 10_000 }).then(() => true, () => false), connection.then(() => false)])) {
    if (await connect.isVisible()) await connect.click({ timeout: 5000 });
  }
  if (process.argv.includes('--debug')) {
    const state = await page.evaluate(() => ({ title: document.title, path: location.pathname, body: document.body?.innerText.slice(0, 350), hasProxyToken: !!sessionStorage.getItem('mcp_proxy_token') }));
    console.log(JSON.stringify(state));
    await mkdir(path.join(root, 'test-results'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'test-results/colab-public.png') });
  }
  const response = await connection;
  assert.equal(response.structuredContent?.result, true, 'Google Colab did not accept the MCP connection from a signed-out Chromium profile');
  const runtimeDisconnected = page.getByRole('button', { name: 'Connect Connect to a new runtime', exact: true });
  await runtimeDisconnected.waitFor({ timeout: 5000 });
  const { tools } = await worker.request('tools/list');
  assert.ok(tools.some(tool => tool.name === 'get_cells'));
  console.log(`PASS: Real Google Colab browser frontend connected. Tools: ${tools.filter(tool => tool.name !== 'open_colab_browser_connection').map(tool => tool.name).join(', ')}`);
  const timings = [];
  for (let read = 0; read < 3; read++) {
    const started = performance.now();
    const result = await worker.request('tools/call', { name: 'get_cells', arguments: { cellIndexStart: 0, cellIndexEnd: 0, includeOutputs: false } });
    assert.equal(result.isError, false, JSON.stringify(result.content));
    timings.push(Math.round(performance.now() - started));
  }
  console.log(`PASS: Three bounded reads from the public blank Colab notebook: ${timings.join(', ')} ms. No cell was run.`);
  const added = await worker.request('tools/call', {
    name: 'add_code_cell', arguments: { cellIndex: 1, language: 'python', code: '# MCP smoke test' },
  });
  assert.equal(added.isError, false, JSON.stringify(added.content));
  const cellId = added.structuredContent?.newCellId;
  assert.ok(cellId, 'The new cell must have an ID');
  const content = '# Edited through MCP with the runtime disconnected';
  const updated = await worker.request('tools/call', { name: 'update_cell', arguments: { cellId, content } });
  assert.equal(updated.isError, false, JSON.stringify(updated.content));
  const readBack = await worker.request('tools/call', {
    name: 'get_cells', arguments: { cellIndexStart: 1, cellIndexEnd: 1, includeOutputs: false },
  });
  assert.equal(readBack.isError, false, JSON.stringify(readBack.content));
  const cell = readBack.structuredContent?.cells?.[0];
  assert.equal(cell?.id, cellId);
  assert.deepEqual(cell.source, [content]);
  assert.equal(await runtimeDisconnected.isVisible(), true, 'Editing through MCP must leave the runtime disconnected');
  console.log('PASS: Added, edited, and read back a Colab cell with the runtime disconnected.');
} finally { await browser?.close(); worker.close(); }
