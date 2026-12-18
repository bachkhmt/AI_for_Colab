import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { probeBridge, bridgeRequest, NATIVE_HOST } from '../bridge/bridge-control.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(path.join(root, '.state/config.json'), 'utf8'));
if (await probeBridge(config, root)) throw new Error('Bridge đang chạy. Dừng bridge trước khi thử tự khởi động.');
const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-autostart-smoke-'));
let context;
const instances = new Set();
try {
  const extension = path.join(root, 'extension');
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), { channel: 'chromium', headless: true,
    viewport: { width: 390, height: 860 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).hostname;
  console.log('Installed extension ID:', id);
  if (process.platform === 'darwin') {
    // A profile with its own user data directory reads native hosts only from that directory.
    const installed = JSON.parse(await readFile(path.join(root, '.state/native-host.json'), 'utf8'));
    const hosts = path.join(directory, 'profile/NativeMessagingHosts');
    await mkdir(hosts, { recursive: true });
    await writeFile(path.join(hosts, NATIVE_HOST + '.json'), JSON.stringify({ ...installed, allowed_origins: [`chrome-extension://${id}/`] }));
  }
  assert.equal(await probeBridge(config, root), null, 'starting Chrome alone must not launch bridge');
  const panel = await context.newPage(); panel.setDefaultTimeout(25000);
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  try { await panel.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local', {}, { timeout: 25000 }); }
  catch (error) { throw new Error(error.message + '\n' + await panel.locator('#error-text').textContent()); }
  const initial = await probeBridge(config, root); instances.add(initial.instanceId);
  assert.equal(initial.managed, true);
  const second = await context.newPage(); second.setDefaultTimeout(25000);
  await second.goto(`chrome-extension://${id}/sidepanel.html`);
  await second.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  const reused = await probeBridge(config, root); assert.equal(reused.instanceId, initial.instanceId); assert.equal(reused.sidebars, 2);
  await bridgeRequest(config, 'bridge/stop', { reason: 'restart' });
  for (const page of [panel, second]) await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local' &&
    document.querySelector('#activity-text').textContent !== 'Bridge đang khởi động lại…');
  let maintenance;
  for (let attempt = 0; attempt < 100; attempt++) {
    maintenance = await probeBridge(config, root);
    if (maintenance && maintenance.instanceId !== initial.instanceId && maintenance.sidebars === 2) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(maintenance && maintenance.instanceId !== initial.instanceId && maintenance.sidebars === 2);
  instances.add(maintenance.instanceId);
  for (const page of [panel, second]) assert.notEqual((await page.evaluate(() => chrome.storage.session.get('bridgeStopped'))).bridgeStopped, true);
  await panel.locator('#settings-toggle').click();
  await panel.locator('#auto-start-bridge').uncheck();
  await second.locator('#settings-toggle').click();
  await second.waitForFunction(() => !document.querySelector('#auto-start-bridge').checked);
  await panel.locator('#stop-bridge').click();
  for (const page of [panel, second]) await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline');
  // Server close can complete after the offline UI; poll without issuing commands.
  for (let count = 0; count < 50 && await probeBridge(config, root); count++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await probeBridge(config, root), null);
  const third = await context.newPage(); third.setDefaultTimeout(25000);
  await third.goto(`chrome-extension://${id}/sidepanel.html`);
  await third.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline');
  assert.equal(await probeBridge(config, root), null, 'stopped bridge must remain stopped across sidebar opens');
  await third.locator('#settings-toggle').click();
  assert.equal(await third.locator('#auto-start-bridge').isChecked(), false);
  await third.locator('#start-bridge').click();
  await third.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  const restarted = await probeBridge(config, root); instances.add(restarted.instanceId);
  assert.notEqual(restarted.instanceId, initial.instanceId);
  assert.equal(await third.locator('#auto-start-bridge').isChecked(), false);
  await third.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('ChatGPT'));
  await mkdir(path.join(root, 'test-results'), { recursive: true });
  await third.screenshot({ path: path.join(root, 'test-results/sidebar-autostart.png') });
  await third.locator('#auto-start-bridge').check();
  for (const width of [320, 390, 600]) for (const colorScheme of ['light', 'dark']) {
    await third.setViewportSize({ width, height: 860 }); await third.emulateMedia({ colorScheme });
    assert.equal(await third.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await third.screenshot({ path: path.join(root, `test-results/sidebar-autostart-${width}-${colorScheme}.png`) });
  }
  const preview = await third.evaluate(() => {
    const html = document.documentElement.cloneNode(true);
    for (const script of html.querySelectorAll('script')) script.remove();
    html.querySelector('link[rel="stylesheet"]').setAttribute('href', '../extension/sidepanel.css');
    return '<!doctype html>' + html.outerHTML;
  });
  await writeFile(path.join(root, 'test-results/autostart-preview.html'), preview);
  await third.locator('#stop-bridge').click();
  await third.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline');
  console.log('PASS: Real Chromium -> native host -> hidden bridge, single instance, automatic maintenance recovery, shared toggle, global Stop, paused reopen, and explicit restart. No notebook was bound or cell executed.');
} finally {
  await context?.close();
  const current = await probeBridge(config, root).catch(() => null);
  if (current && instances.has(current.instanceId) && !current.busy) await bridgeRequest(config, 'bridge/stop').catch(() => {});
  if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('colab-autostart-smoke-')) throw new Error('Unexpected cleanup directory');
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
