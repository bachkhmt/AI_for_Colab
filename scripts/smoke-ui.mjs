import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, copyFile, mkdir, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { fakeColab } from '../tests/fake-colab.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(), 'colab-sidebar-ui-'));
const extension = path.join(root, 'extension');
const realColab = process.argv.includes('--colab');
const appUrl = realColab ? 'https://colab.research.google.com/notebooks/empty.ipynb' : 'https://colab.research.google.com/drive/sidebar-smoke-test';
await copyFile(path.join(root, '.state/config.json'), path.join(temp, 'config.json'));
const bridge = spawn(process.execPath, ['bridge/server.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  env: { ...process.env, COLAB_CODEX_STATE_DIR: temp, COLAB_CODEX_EPHEMERAL: '1' } });
let context, frontend;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Bridge did not start')), 12_000);
    bridge.stdout.on('data', data => { if (data.toString().includes('ready:')) { clearTimeout(timer); resolve(); } });
    bridge.stderr.on('data', data => process.stderr.write(data));
    bridge.once('exit', code => { clearTimeout(timer); reject(new Error(`Bridge exited ${code}`)); });
  });
  const untrusted = new WebSocket('ws://127.0.0.1:8766/bridge', { origin: 'https://colab.research.google.com' });
  const [failure] = await once(untrusted, 'error');
  assert.match(failure.message, /403/);
  const badKey = new WebSocket('ws://127.0.0.1:8766/bridge');
  await once(badKey, 'open');
  badKey.send(JSON.stringify({ id: 1, method: 'auth', params: { token: 'invalid' } }));
  assert.equal((await once(badKey, 'close'))[0], 1008);

  context = await chromium.launchPersistentContext(path.join(temp, 'profile'), { channel: 'chromium', headless: true, viewport: { width: 390, height: 860 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  if (!realColab) await context.route(`${appUrl}**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Demo Notebook - Colab</title><h1>Demo notebook</h1>' }));
  const notebook = context.pages()[0] || await context.newPage();
  if (realColab) {
    const cdp = await context.newCDPSession(notebook);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    await cdp.send('Browser.setPermission', { permission: { name: 'loopback-network' }, setting: 'granted', origin: new URL(appUrl).origin, browserContextId: targetInfo.browserContextId });
    notebook.on('websocket', socket => {
      if (new URL(socket.url()).hostname === 'localhost') {
        console.log('Colab attempted local WebSocket.');
        socket.on('socketerror', error => console.error('Local WebSocket failed:', error));
      }
    });
  }
  await notebook.goto(appUrl, { waitUntil: 'domcontentloaded' });
  if (realColab) {
    await notebook.waitForFunction(() => document.title.includes('scratchpad'));
    assert.equal(await notebook.evaluate(async () => (await navigator.permissions.query({ name: 'loopback-network' })).state), 'granted');
  }
  const background = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(background.url()).hostname;
  const tabId = await background.evaluate(async url => (await chrome.tabs.query({ url: url + '*' }))[0].id, appUrl);
  const options = await background.evaluate(async id => chrome.sidePanel.getOptions({ tabId: id }), tabId);
  assert.equal(options.enabled, true);
  const panel = await context.newPage();
  // Playwright opens the panel document in its own tab. Keep the notebook selected
  // for chrome.tabs.query while exercising the real extension page and bridge.
  await panel.addInitScript(id => {
    if (!globalThis.chrome?.tabs) return;
    const original = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async options => options.active ? [await chrome.tabs.get(id)] : original(options);
  }, tabId);
  panel.on('pageerror', error => console.error('Panel error:', error.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.waitForFunction(expected => document.querySelector('#notebook-title').textContent.includes(expected) && !document.querySelector('#prompt').disabled, realColab ? 'scratchpad' : 'Demo Notebook');
  await panel.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('ChatGPT'));
  await mkdir(path.join(root, 'test-results'), { recursive: true });
  await panel.screenshot({ path: path.join(root, 'test-results/sidebar.png') });
  assert.equal(await panel.locator('#allow-execution').isChecked(), false);

  const navigating = notebook.waitForURL(url => url.hash.includes('mcpProxyToken='));
  await panel.getByRole('button', { name: 'Kết nối notebook', exact: false }).click();
  if (realColab) await notebook.bringToFront();
  await navigating;
  if (realColab && process.argv.includes('--debug')) {
    const loaded = await notebook.waitForFunction(() => !!sessionStorage.getItem('mcp_proxy_token'), {}, { timeout: 7000 }).then(() => true, () => false);
    const state = await notebook.evaluate(() => ({ title: document.title, path: location.pathname, readyState: document.readyState, body: document.body?.innerText.slice(0, 240) }));
    console.log('Public Colab state:', { loaded, ...state });
    await notebook.screenshot({ path: path.join(root, 'test-results/colab-extension-debug.png') });
  }
  if (!realColab) frontend = await fakeColab(notebook.url());
  else {
    // Colab can ask the user to confirm the MCP connection on first pairing.
    const confirm = notebook.getByText('Connect to a local Colab MCP server', { exact: true }).filter({ visible: true }).first();
    if (await confirm.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
      await notebook.getByRole('button', { name: 'Connect', exact: true }).filter({ visible: true }).last().click();
    }
  }
  await panel.waitForFunction(() => document.querySelector('#notebook-state').textContent.includes('Đã kết nối'));
  await panel.evaluate(() => {
    window.testActivities = [];
    const target = document.querySelector('#activity-text');
    new MutationObserver(() => window.testActivities.push(target.textContent)).observe(target, { childList: true });
  });
  const prompt = realColab
    ? 'Dùng công cụ Colab get_cells để đọc cell đầu tiên của notebook này. Nếu đọc thành công, trả lời SIDEBAR_COLAB_OK và cho biết nội dung. Không chạy cell nào.'
    : 'Đọc các cell bằng công cụ Colab và trả về nguyên văn code của cell 0. Không chạy cell nào.';
  await panel.getByRole('textbox', { name: 'Tin nhắn cho Codex' }).fill(prompt);
  await panel.getByRole('button', { name: 'Gửi tin nhắn' }).click();
  await panel.waitForFunction(expected => [...document.querySelectorAll('.message.assistant')].some(item => item.textContent.includes(expected)), realColab ? 'SIDEBAR_COLAB_OK' : 'sidebar test', { timeout: 120_000 });
  await panel.waitForFunction(() => document.querySelector('#stop').hidden, {}, { timeout: 120_000 });
  if (realColab) assert.ok((await panel.evaluate(() => window.testActivities)).some(text => text.includes('Notebook · get_cells')));
  else {
    assert.ok(frontend.calls.some(call => call.name === 'list_cells'));
    assert.ok(!frontend.calls.some(call => call.name === 'execute_cell'));
  }
  assert.equal(await panel.locator('#error').isVisible(), false);
  const activeChat = await panel.getByRole('tab', { selected: true }).getAttribute('data-chat-id');
  const originalText = await panel.locator('#messages').textContent();
  await panel.getByRole('button', { name: 'Tạo chat mới', exact: true }).click();
  await panel.getByRole('tab', { name: 'Chat 2', exact: true }).waitFor();
  assert.equal(await panel.locator('.message').count(), 0);
  await panel.locator(`[data-chat-id="${activeChat}"]`).click();
  await panel.waitForFunction(expected => document.querySelector('#messages').textContent === expected, originalText);
  await panel.reload();
  await panel.getByRole('tab', { name: 'Chat 2', exact: true }).waitFor();
  await panel.waitForFunction(expected => document.querySelector('#messages').textContent === expected, originalText);
  assert.equal(await panel.getByRole('tab', { selected: true }).getAttribute('data-chat-id'), activeChat);
  console.log('PASS: Created a new chat tab, restored the original conversation, and kept both tabs after sidebar reload.');
  assert.ok(await panel.locator('.work-entry').count() > 0, 'Real notebook tool activity must appear in the chat');
  assert.equal(await panel.locator('.work-entry[data-status="running"]').count(), 0);
  await panel.screenshot({ path: path.join(root, realColab ? 'test-results/sidebar-colab.png' : 'test-results/sidebar-chat.png') });
  console.log(`PASS: Installed Chromium extension, secure bridge, notebook pairing, live Codex chat, and streamed response. ${realColab ? 'Public Google Colab notebook read successfully.' : 'Colab frontend simulated.'}`);
} finally {
  frontend?.socket.close();
  await context?.close();
  if (bridge.connected) { const exit = once(bridge, 'exit'); bridge.disconnect(); await exit; }
  // The target is the fresh temporary directory created above, never the project.
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
