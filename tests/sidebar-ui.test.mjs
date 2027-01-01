import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { encodeWork } from '../bridge/work-stream.mjs';

let browser;
before(async () => { browser = await chromium.launch({ channel: 'chromium' }); });
after(async () => { await browser?.close(); });
const alpha = 'https://colab.research.google.com/drive/alpha';
const bravo = 'https://colab.research.google.com/drive/bravo';
const messages = count => Array.from({ length: count }, (_, index) => ({
  id: String(index), role: index % 2 ? 'assistant' : 'user', text: 'Message ' + index,
}));

async function panel(t, history = messages(2), { offline = false, autoStart = true, paused = false, legacyPause = false, nativeError, providers = false, providerList, projectChats = false, chatClose = true, folderDialog = false, projectProviders, providerHandoff = false, handoffProviders, compactChat, claudeDesktop, microphone } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(3000);
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  let available = !offline;
  const nativeRequests = [];
  await page.exposeFunction('nativeBridgeStart', async (host, request) => {
    nativeRequests.push({ host, request });
    if (nativeError) throw new Error(nativeError);
    available = true; return { ok: true, running: true };
  });
  await page.addInitScript(({ url, autoStart, paused, legacyPause }) => {
    let notebookUrl = url;
    let activeTabId = 1;
    window.localPreferences = { autoStartBridge: autoStart };
    window.sessionPreferences = { bridgeStopped: paused || legacyPause, ...(paused ? { bridgeStopSource: 'sidebar' } : {}) };
    const storageListeners = new Set();
    const area = (name, data) => ({
      get: async () => ({ ...data }),
      set: async update => {
        const changes = {};
        for (const [key, value] of Object.entries(update)) { changes[key] = { oldValue: data[key], newValue: value }; data[key] = value; }
        for (const listener of storageListeners) listener(changes, name);
      },
    });
    window.chrome.storage = { local: area('local', window.localPreferences), session: area('session', window.sessionPreferences),
      onChanged: { addListener: callback => storageListeners.add(callback), removeListener: callback => storageListeners.delete(callback) } };
    window.chrome.runtime = { id: 'a'.repeat(32), sendNativeMessage: (host, request) => window.nativeBridgeStart(host, request) };
    const events = () => {
      const listeners = [];
      return { addListener: callback => listeners.push(callback), emit: (...args) => Promise.all(listeners.map(callback => callback(...args))) };
    };
    window.chrome.tabs = {
      get: async id => id === 1 ? { id, url: notebookUrl, title: notebookUrl.endsWith('alpha') ? 'Alpha' : 'Bravo' } : { id, url: 'chrome://newtab/' },
      query: async () => [await chrome.tabs.get(activeTabId)],
      onActivated: events(), onUpdated: events(), onRemoved: events(),
    };
    window.switchNotebook = async url => {
      notebookUrl = url;
      await chrome.tabs.onUpdated.emit(1, { url });
    };
    window.activateTab = async id => {
      activeTabId = id;
      await chrome.tabs.onActivated.emit({ tabId: id, windowId: 1 });
    };
    window.setInterval = callback => { window.pollStatus = callback; return 1; };
    const originalTimeout = window.setTimeout;
    window.timeoutBudgets = [];
    window.setTimeout = (callback, milliseconds, ...args) => {
      window.timeoutBudgets.push(milliseconds);
      return originalTimeout(callback, milliseconds, ...args);
    };
  }, { url: alpha, autoStart, paused, legacyPause });
  if (microphone !== undefined) await page.addInitScript(state => {
    window.recognitions = []; window.openedWindows = []; window.microphone = { state, onchange: null };
    window.SpeechRecognition = window.webkitSpeechRecognition = state === null ? undefined : class {
      calls = [];
      start() { this.calls.push('start'); window.recognitions.push(this); }
      stop() { this.calls.push('stop'); }
      abort() { this.calls.push('abort'); }
      say(...chunks) { this.onresult({ resultIndex: chunks.length - 1, results: chunks.map(transcript => [{ transcript }]) }); }
      end(error) { if (error) this.onerror({ error }); this.onend(); }
    };
    navigator.permissions.query = async () => { await window.permissionDelay; return window.microphone; };
    window.chrome.windows = {
      create: async options => { window.openedWindows.push(options); return { id: window.openedWindows.length }; },
      update: async (id, options) => { window.openedWindows.push({ id, ...options }); return { id }; },
    };
  }, microphone);
  await page.route('http://sidebar.test/**', async route => {
    const filename = new URL(route.request().url()).pathname.slice(1);
    const contentType = { css: 'text/css', js: 'text/javascript', html: 'text/html' }[filename.split('.').at(-1)];
    if (!contentType || filename.includes('..')) return route.abort();
    const body = filename === 'local-config.js' ? 'window.COLAB_CODEX_CONFIG={port:8766,token:"test"}' :
      await readFile(new URL('../extension/' + filename, import.meta.url));
    await route.fulfill({ contentType, body });
  });
  let socket, boundKey = alpha;
  const requests = [];
  const handlers = new Map();
  const states = new Map([alpha, bravo].map((key, index) => [key, {
    key, title: index ? 'Bravo' : 'Alpha', threadId: key, messages: index ? [] : history.slice(-50),
    hasMore: !index && history.length > 50, connected: true, allowExecution: false, busy: false, model: 'model',
    chatId: 'main', chatTabs: [{ id: 'main', title: 'Chat 1' }], chatGeneration: 0,
  }]));
  await page.routeWebSocket('ws://127.0.0.1:8766/bridge', ws => {
    socket = ws;
    ws.onMessage(async raw => {
      const { id, method, params } = JSON.parse(raw);
      requests.push({ method, params });
      if (!available) { ws.close({ code: 1013, reason: 'Not running' }); return; }
      if (method === 'bind') boundKey = params.url;
      const state = states.get(boundKey);
      if (handlers.has(method)) {
        const response = await handlers.get(method)(params, state);
        ws.send(JSON.stringify({ id, ...response }));
        return;
      }
      let result = {
        auth: { attachments: true, bridgeControl: true, chatTabs: true, projectChats: projectChats ? 2 : false, ...(projectProviders ? { projectProviders } : {}), chatClose, providerHandoff, ...(handoffProviders ? { handoffProviders } : {}), ...(compactChat ? { compactChat } : {}), ...(claudeDesktop ? { claudeDesktop } : {}), folderDialog, providers, ...(providerList ? { providerList } : {}), managed: true }, account: { loggedIn: true },
        bind: state, models: [{ model: 'model', displayName: 'Test model' }], connect: {}, send: {},
      }[method];
      if (method === 'status') { const { messages, hasMore, ...status } = state; result = status; }
      if (method === 'history') {
        const end = history.findIndex(message => message.id === params.before);
        result = { key: boundKey, threadId: state.threadId, messages: history.slice(Math.max(0, end - 50), end), hasMore: end > 50 };
      }
      if (method === 'bridge/stop') {
        available = false;
        ws.send(JSON.stringify({ id, result: { stopped: true } }));
        ws.send(JSON.stringify({ event: { type: 'bridge/stopping', reason: 'user' } }));
        ws.close({ code: 1001, reason: 'Bridge stopped' }); return;
      }
      ws.send(JSON.stringify({ id, result }));
    });
  });
  await page.goto('http://sidebar.test/sidepanel.html?tabId=1');
  if (offline && (!autoStart || paused || nativeError)) await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline' && !document.querySelector('#start-bridge').disabled);
  else await page.waitForFunction(() => document.querySelector('#account-status').textContent === 'ChatGPT');
  return { page, requests, handlers, states, nativeRequests,
    setAvailable: value => { available = value; }, disconnect: () => socket.close({ code: 1011, reason: 'Fixture crash' }),
    emit: event => socket.send(JSON.stringify({ event: { key: alpha, ...event } })) };
}

test('Browse fills the project folder from the system dialog and keeps the path when cancelled', async t => {
  const { page, handlers, requests } = await panel(t, [], { projectChats: true, folderDialog: true });
  handlers.set('project/list', async ({ directory }) => ({ result: { projectDir: directory, chats: [{ id: 'source', title: 'Chat in ' + directory }] } }));
  let choose;
  handlers.set('folder/choose', () => new Promise(resolve => { choose = resolve; }));
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  const browse = page.getByRole('button', { name: 'Duyệt…' }), input = page.getByLabel('Đường dẫn thư mục dự án');
  await browse.click(); await page.getByText('Chọn thư mục trong cửa sổ vừa mở').waitFor();
  assert.equal(await browse.isDisabled(), true, 'Only one dialog at a time');
  choose({ result: { directory: '/Users/ban/Dự án/repo' } });
  await page.getByRole('option', { name: 'Chat in /Users/ban/Dự án/repo' }).waitFor({ state: 'attached' });
  assert.equal(await input.inputValue(), '/Users/ban/Dự án/repo');
  assert.equal(await page.locator('#project-open').isDisabled(), false);
  await browse.click(); await page.waitForFunction(() => document.querySelector('#project-browse').disabled);
  await page.waitForTimeout(50); choose({ result: { directory: null } });
  await page.waitForFunction(() => !document.querySelector('#project-browse').disabled);
  assert.equal(await input.inputValue(), '/Users/ban/Dự án/repo');
  assert.equal(requests.filter(request => request.method === 'folder/choose').at(-1).params.directory, '/Users/ban/Dự án/repo', 'The dialog starts at the current folder');
  await browse.click(); await page.waitForTimeout(50); choose({ error: { message: 'Không mở được cửa sổ chọn thư mục.' } });
  await page.getByText('Không mở được cửa sổ chọn thư mục.').waitFor();
  await page.setViewportSize({ width: 320, height: 820 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL('../test-results/project-browse-320.png', import.meta.url)) });
});

test('a bridge without a folder dialog keeps only the typed path', async t => {
  const { page } = await panel(t, [], { projectChats: true });
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  assert.equal(await page.locator('#project-browse').isVisible(), false);
});

test('project folder controls list chats automatically and open the selected source', async t => {
  const { page, handlers, requests } = await panel(t, [], { projectChats: true });
  handlers.set('project/list', async params => params.directory === '/repo' ? { result: { projectDir: '/repo', chats: [
    { id: 'source', title: 'Original Codex chat' },
    { id: 'bound', title: 'Sidebar chat', tabId: 'main', tabTitle: 'Chat 1' },
    { id: 'hidden-one', title: 'Hidden chat', hidden: true, tabId: 'hidden', tabTitle: 'Chat 2' },
    { id: 'other', title: 'Older chat', otherAccount: true },
  ] } } : { error: { message: 'Không mở được thư mục dự án' } });
  handlers.set('project/open', async (params, current) => {
    const chatId = params.sourceThreadId ? 'project' : 'project-fresh';
    Object.assign(current, { projectDir: params.directory, chatId, chatGeneration: current.chatGeneration + 1, threadId: null,
      messages: params.sourceThreadId ? [{ id: 'imported', role: 'assistant', text: 'Previous project context', imported: true }] : [],
      chatTabs: [...current.chatTabs.filter(tab => tab.id !== chatId), { id: chatId, title: 'Chat 2' }] });
    return { result: current };
  });
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  await page.getByLabel('Đường dẫn thư mục dự án').fill('wrong');
  await page.waitForTimeout(600);
  assert.equal(requests.some(request => request.method === 'project/list'), false, 'no automatic list for a relative path');
  await page.getByLabel('Đường dẫn thư mục dự án').fill('/wrong');
  await page.getByText('Không mở được thư mục dự án').waitFor();
  await page.getByLabel('Đường dẫn thư mục dự án').fill('/repo');
  await page.getByRole('option', { name: 'Original Codex chat' }).waitFor({ state: 'attached' });
  await page.getByRole('option', { name: 'Đang mở ở Chat 1 · Sidebar chat' }).waitFor({ state: 'attached' });
  await page.getByRole('option', { name: 'Đã ẩn · Hidden chat' }).waitFor({ state: 'attached' });
  await page.locator('#project-source').selectOption({ label: 'Older chat' });
  assert.match(await page.locator('#project-status').textContent(), /tài khoản Codex khác/);
  await page.locator('#project-source').selectOption('source');
  assert.equal(await page.locator('#project-status').isVisible(), false);
  await page.getByRole('button', { name: 'Mở', exact: true }).click();
  await page.getByText('Previous project context').waitFor();
  assert.equal(await page.locator('#project-current').textContent(), '/repo');
  assert.equal(await page.locator('#project-panel').isVisible(), false);
  assert.deepEqual(requests.find(request => request.method === 'project/open').params,
    { notebookKey: alpha, directory: '/repo', sourceThreadId: 'source', chatId: 'main', chatGeneration: 0 });
  requests.length = 0;
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  await page.getByLabel('Đường dẫn thư mục dự án').fill('/repo');
  await page.getByRole('option', { name: 'Original Codex chat' }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Mở', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#project-panel').hidden);
  assert.equal(requests.find(request => request.method === 'project/open').params.sourceThreadId, undefined, 'empty source opens a fresh project chat');
});

test('the project panel names the provider that opens the project', async t => {
  const providerList = ['codex', 'opencode', 'claude'];
  const setup = async options => {
    const app = await panel(t, [], { providers: true, providerList, projectChats: true, ...options });
    app.handlers.set('provider/select', ({ provider }, current) => { Object.assign(current, { provider, chatId: provider, chatGeneration: current.chatGeneration + 1, threadId: null, messages: [],
      chatTabs: [{ id: provider, title: 'Chat 1' }] }); return { result: current }; });
    app.handlers.set('project/list', () => ({ result: { projectDir: '/repo', chats: [{ id: 'session', title: 'Earlier work' }] } }));
    app.choose = async provider => {
      await app.page.locator('#model-toggle').click(); await app.page.locator(`[data-provider="${provider}"]`).click();
      await app.page.waitForFunction(id => document.querySelector(`[data-provider="${id}"]`).getAttribute('aria-pressed') === 'true', provider);
      await app.page.keyboard.press('Escape');
    };
    return app;
  };
  const { page, choose } = await setup({ projectProviders: ['codex', 'claude'] });
  await choose('claude');
  await page.getByRole('button', { name: 'Chat Claude theo thư mục dự án' }).click();
  assert.match(await page.locator('#project-help').textContent(), /Đang dùng Claude\. Mở chat từ Claude Code/);
  await page.locator('#project-path').fill('/repo');
  await page.getByText('Tìm thấy 1 chat Claude').waitFor();
  await page.screenshot({ path: fileURLToPath(new URL('../test-results/project-claude.png', import.meta.url)) });
  await choose('opencode');
  assert.equal(await page.locator('#project-panel').isVisible(), false, 'changing provider drops the previous list');
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  assert.match(await page.locator('#project-help').textContent(), /Đang dùng Codex \(OpenCode chưa hỗ trợ/);
  const old = await setup({});
  await old.choose('claude');
  assert.equal(await old.page.locator('#project-toggle').getAttribute('title'), 'Chat Codex theo thư mục dự án', 'an older bridge opens projects with Codex');
});

test('opening a new Chrome tab keeps the sidebar bound to its notebook', async t => {
  const { page, requests } = await panel(t);
  await page.locator('#prompt').fill('Notebook draft');
  await page.evaluate(async () => {
    await window.activateTab(2);
    await chrome.tabs.onUpdated.emit(2, { status: 'complete' });
    await window.pollStatus();
    await window.activateTab(1);
  });
  assert.equal(await page.locator('#notebook-title').textContent(), 'Alpha');
  assert.equal(await page.locator('#notebook-state').textContent(), 'Đã kết nối');
  assert.equal(await page.locator('#prompt').inputValue(), 'Notebook draft');
  assert.deepEqual(requests.filter(({ method }) => ['bind', 'unbind'].includes(method)), [
    { method: 'bind', params: { url: alpha, title: 'Alpha' } },
  ]);
});

test('unchanged state and compact status preserve message DOM and text selection', async t => {
  const { page, emit, states } = await panel(t);
  await page.evaluate(() => {
    window.originalParagraph = document.querySelector('.message-body p');
    const range = document.createRange();
    range.selectNodeContents(window.originalParagraph);
    getSelection().addRange(range);
  });
  emit({ type: 'state', session: states.get(alpha) });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await page.evaluate(() => window.pollStatus());
  assert.equal(await page.locator('.message').count(), 2);
  assert.deepEqual(await page.evaluate(() => [window.originalParagraph.isConnected, getSelection().toString()]), [true, 'Message 0']);
});

function chatHandlers({ handlers, states }) {
  const initial = structuredClone(states.get(alpha));
  const tabs = [{ id: 'main', title: 'Chat 1' }, { id: 'second', title: 'Chat 2' }];
  let generation = 0;
  const histories = new Map([
    ['main', initial], ['second', { ...initial, chatId: 'second', threadId: null, messages: [], hasMore: false }],
  ]);
  const select = id => {
    const next = { ...histories.get(id), chatTabs: tabs, chatGeneration: ++generation, allowExecution: false };
    states.set(alpha, next); return { result: next };
  };
  handlers.set('chat/new', () => select('second'));
  handlers.set('chat/select', params => select(params.targetChatId));
}

function providerHandlers(app) {
  const { handlers, states } = app;
  const original = structuredClone(states.get(alpha));
  handlers.set('provider/select', ({ provider }) => {
    const next = { ...original, provider, model: null, effort: undefined, threadId: null, chatId: 'opencode', messages: [],
      chatGeneration: 1, chatTabs: [...original.chatTabs, { id: 'opencode', title: 'Chat 2' }] };
    states.set(alpha, next); return { result: next };
  });
  handlers.set('chat/select', () => { const next = { ...original, chatGeneration: 2 }; states.set(alpha, next); return { result: next }; });
  handlers.set('account', () => ({ result: { loggedIn: true } }));
  handlers.set('models', ({ provider }) => ({ result: provider === 'opencode'
    ? [{ model: 'test/notebook', displayName: 'Test · Notebook', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]
    : [{ model: 'model', displayName: 'Test model' }] }));
}

test('provider buttons keep Codex default and switch OpenCode models, sends and chat histories', async t => {
  const app = await panel(t, messages(2), { providers: true }); const { page, requests } = app;
  providerHandlers(app);
  assert.equal(requests.some(r => r.params?.provider === 'opencode'), false);
  await page.locator('#prompt').fill('Codex draft');
  await page.locator('#model-toggle').click();
  assert.equal(await page.locator('[data-provider="codex"]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-provider="opencode"]').click();
  await page.waitForFunction(() => document.querySelector('#model').value === 'test/notebook' && !document.querySelector('#model').disabled);
  assert.equal(await page.locator('[data-provider="opencode"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#prompt').getAttribute('aria-label'), 'Tin nhắn cho OpenCode');
  assert.equal(await page.locator('#prompt').inputValue(), '');
  assert.equal(await page.locator('.message').count(), 0);
  await page.locator('#prompt').fill('OpenCode message');
  await page.locator('#send').click();
  await page.waitForFunction(() => !document.querySelector('#model').disabled);
  const sent = requests.find(r => r.method === 'send');
  assert.equal(sent.params.provider, 'opencode'); assert.equal(sent.params.model, 'test/notebook');
  assert.equal(sent.params.effort, undefined, 'An effort the user did not choose is not sent');
  await page.getByRole('tab', { name: 'Chat 1', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#model').value === 'model');
  assert.equal(await page.locator('#prompt').inputValue(), 'Codex draft');
  assert.equal(await page.locator('.message').count(), 2);
  assert.equal(await page.locator('#prompt').getAttribute('aria-label'), 'Tin nhắn cho Codex');
});

test('Claude shows its models, plan and default effort, and sends with its own provider', async t => {
  const app = await panel(t, [], { providers: true, providerList: ['codex', 'opencode', 'claude'] }); const { page, requests, handlers } = app;
  providerHandlers(app);
  handlers.set('account', ({ provider }) => ({ result: provider === 'claude' ? { loggedIn: true, plan: 'max' } : { loggedIn: true } }));
  handlers.set('models', ({ provider }) => ({ result: provider !== 'claude' ? [{ model: 'model', displayName: 'Test model' }]
    : [{ model: 'default', displayName: 'Mặc định (Opus 5.5)', isDefault: true,
      supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort })) }] }));
  await page.locator('#model-toggle').click();
  await page.locator('[data-provider="claude"]').click();
  await page.waitForFunction(() => document.querySelector('#model').value === 'default' && !document.querySelector('#model').disabled);
  assert.equal(await page.locator('[data-provider="claude"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#account-status').textContent(), 'Claude · Max');
  assert.equal(await page.locator('#model-name').textContent(), 'Claude · Mặc định (Opus 5.5)');
  assert.equal(await page.locator('#prompt').getAttribute('aria-label'), 'Tin nhắn cho Claude');
  await page.locator('#prompt').fill('Hello'); await page.locator('#send').click();
  await page.waitForFunction(() => !document.querySelector('#model').disabled);
  const { params } = requests.find(r => r.method === 'send');
  assert.deepEqual([params.provider, params.model, params.effort], ['claude', 'default', undefined]);
  if (!await page.locator('#effort').isVisible()) await page.locator('#model-toggle').click();
  assert.equal(await page.locator('#effort-heading').textContent(), 'Mặc định');
  await page.locator('#effort').fill('3'); assert.equal(await page.locator('#effort-heading').textContent(), 'High');
  await page.locator('#prompt').fill('Think'); await page.locator('#send').click();
  await page.waitForFunction(() => !document.querySelector('#model').disabled);
  assert.equal(requests.filter(r => r.method === 'send').at(-1).params.effort, 'high');
  handlers.set('account', () => ({ result: { loggedIn: false } }));
  if (!await page.locator('#reload-models').isVisible()) await page.locator('#model-toggle').click();
  await page.locator('#reload-models').click();
  await page.waitForFunction(() => document.querySelector('#account-status').textContent === 'Claude · Chưa đăng nhập');
  assert.match(await page.locator('#error-text').textContent(), /claude auth login/);
});

test('text and files typed in a blank chat survive switching provider and opening a project', async t => {
  const app = await panel(t, [], { providers: true, providerList: ['codex', 'opencode', 'claude'], projectChats: true }); const { page, handlers, states } = app;
  const replace = (chatId, changes) => { const current = states.get(alpha);
    const next = { ...current, chatId, chatGeneration: current.chatGeneration + 1, chatTabs: [{ id: chatId, title: 'Chat 1' }], ...changes }; states.set(alpha, next); return { result: next }; };
  handlers.set('provider/select', ({ provider }) => replace('replaced', { provider }));
  handlers.set('project/list', ({ directory }) => ({ result: { projectDir: directory, chats: [] } }));
  handlers.set('project/open', ({ directory }) => replace('project', { projectDir: directory, provider: 'codex' }));
  await page.locator('#prompt').fill('Phân tích file này');
  await page.locator('#file-picker').setInputFiles({ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') });
  await page.locator('#model-toggle').click(); await page.locator('[data-provider="claude"]').click();
  await page.waitForFunction(() => document.querySelector('[data-provider="claude"]').getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('#prompt').inputValue(), 'Phân tích file này');
  assert.match(await page.locator('#attachments').textContent(), /data\.csv/);
  await page.getByRole('button', { name: 'Chat Codex theo thư mục dự án' }).click();
  await page.getByLabel('Đường dẫn thư mục dự án').fill('/repo');
  await page.getByRole('button', { name: 'Mở', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#project-scope').hidden);
  assert.equal(await page.locator('#prompt').inputValue(), 'Phân tích file này');
  assert.match(await page.locator('#attachments').textContent(), /data\.csv/);
});

test('leaving the notebook while models load does not lock sending when it is opened again', async t => {
  const app = await panel(t, [], { providers: true, providerList: ['codex', 'opencode', 'claude'] }); const { page, handlers } = app;
  providerHandlers(app); let finish, loads = 0;
  handlers.set('models', ({ provider }) => { if (provider !== 'claude') return { result: [{ model: 'model', displayName: 'Test model' }] };
    const result = { result: [{ model: 'opus', displayName: 'Opus', isDefault: true }] }; return loads++ ? result : new Promise(resolve => { finish = () => resolve(result); }); });
  await page.locator('#model-toggle').click(); await page.locator('[data-provider="claude"]').click();
  await page.waitForFunction(() => document.querySelector('#provider-status').textContent === 'Đang tải model…');
  await page.waitForTimeout(50);
  await page.evaluate(() => window.switchNotebook('https://example.com/')); await page.getByText('Mở một notebook Colab').waitFor();
  finish(); await page.waitForTimeout(100);
  await page.evaluate(url => window.switchNotebook(url), alpha);
  await page.waitForFunction(() => document.querySelector('#model').value === 'opus' && !document.querySelector('#model').disabled);
  await page.locator('#prompt').fill('Hello'); assert.equal(await page.locator('#send').isDisabled(), false);
});

test('older history loads while an answer is streaming', async t => {
  const { page, handlers, emit } = await panel(t, messages(80)); let finish;
  handlers.set('history', ({ before }, { threadId }) => new Promise(resolve => { finish = () => { const all = messages(80), end = all.findIndex(m => m.id === before);
    resolve({ result: { key: alpha, threadId, messages: all.slice(Math.max(0, end - 50), end), hasMore: false } }); }; }));
  const count = await page.locator('.message').count();
  await page.locator('#load-history').click(); await page.waitForTimeout(50);
  emit({ type: 'delta', id: 'live', delta: 'Streaming' }); await page.getByText('Streaming').waitFor(); finish();
  await page.waitForFunction(expected => document.querySelectorAll('.message').length > expected + 1, count);
  assert.match(await page.locator('.message').last().textContent(), /Streaming/);
});

test('an older bridge keeps OpenCode available and locks the Claude button', async t => {
  const app = await panel(t, [], { providers: true }); const { page } = app;
  await page.locator('#model-toggle').click();
  assert.equal(await page.locator('[data-provider="claude"]').isDisabled(), true);
  assert.equal(await page.locator('[data-provider="opencode"]').isDisabled(), false);
  assert.match(await page.locator('#provider-help').textContent(), /Khởi động lại bridge/);
});

test('OpenCode loading and missing CLI show feedback and allow retry or switching back', async t => {
  const app = await panel(t, [], { providers: true }); const { page, handlers } = app;
  providerHandlers(app);
  let resolveModels;
  handlers.set('models', () => new Promise(resolve => { resolveModels = resolve; }));
  await page.locator('#model-toggle').click();
  await page.locator('[data-provider="opencode"]').click();
  await page.waitForFunction(() => document.querySelector('#provider-status').textContent === 'Đang tải model…');
  assert.equal(await page.locator('#model').isDisabled(), true);
  await page.locator('#prompt').fill('Hello');
  assert.equal(await page.locator('#send').isDisabled(), true);
  resolveModels({ error: { message: 'Chưa tìm thấy OpenCode. Cài bằng npm install -g @opencode/cli' } });
  await page.waitForFunction(() => document.querySelector('#provider-status').textContent === 'Không tải được model');
  assert.match(await page.locator('#error-text').textContent(), /npm install -g @opencode\/cli/);
  handlers.set('models', () => ({ result: [{ model: 'test/notebook', displayName: 'Test model' }] }));
  await page.locator('#model-toggle').click();
  await page.locator('#reload-models').click();
  await page.waitForFunction(() => document.querySelector('#model').value === 'test/notebook');
  assert.equal(await page.locator('#send').isDisabled(), false);
});

test('provider controls fit narrow light and dark panels with keyboard focus', async t => {
  const app = await panel(t, [], { providers: true, providerList: ['codex', 'opencode', 'claude'] }); const { page } = app; providerHandlers(app);
  await page.locator('#model-toggle').click();
  await page.locator('[data-provider="codex"]').focus(); await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-provider="opencode"]').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#model').value === 'test/notebook');
  for (const colorScheme of ['light', 'dark']) for (const width of [320, 390, 600]) {
    await page.emulateMedia({ colorScheme }); await page.setViewportSize({ width, height: 820 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/provider-${colorScheme}-${width}.png`, import.meta.url)) });
  }
});

test('switching back during OpenCode model loading ignores the late catalog response', async t => {
  const app = await panel(t, [], { providers: true }); const { page, handlers } = app; providerHandlers(app);
  let finishOpenCode;
  handlers.set('models', ({ provider }) => provider === 'opencode' ? new Promise(resolve => { finishOpenCode = resolve; })
    : { result: [{ model: 'model', displayName: 'Test model', isDefault: true }] });
  await page.locator('#model-toggle').click(); await page.locator('[data-provider="opencode"]').click();
  await page.waitForFunction(() => document.querySelector('#provider-status').textContent === 'Đang tải model…');
  await page.locator('[data-provider="codex"]').click();
  await page.waitForFunction(() => document.querySelector('#account-status').textContent === 'ChatGPT' && document.querySelector('#model').value === 'model');
  finishOpenCode({ result: [{ model: 'stale/opencode', displayName: 'Stale OpenCode', isDefault: true }] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await page.locator('#model').inputValue(), 'model');
  assert.equal(await page.locator('[data-provider="codex"]').getAttribute('aria-pressed'), 'true');
});

test('chat tabs preserve messages and independent text/files while opening a fresh chat', async t => {
  const app = await panel(t); const { page, requests } = app;
  chatHandlers(app);
  await page.locator('#prompt').fill('First chat draft');
  await page.locator('#file-picker').setInputFiles({ name: 'first.csv', mimeType: 'text/csv', buffer: Buffer.from('x\n1') });
  await page.getByRole('button', { name: 'Tạo chat mới', exact: true }).click();
  await page.getByRole('tab', { name: 'Chat 2', exact: true }).waitFor();
  assert.equal(await page.locator('.message').count(), 0);
  assert.equal(await page.locator('#prompt').inputValue(), '');
  assert.equal(await page.locator('#attachments').isVisible(), false);
  await page.locator('#prompt').fill('Second chat draft');
  await page.getByRole('tab', { name: 'Chat 1', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#prompt').value === 'First chat draft');
  assert.equal(await page.locator('.message').count(), 2);
  assert.match(await page.locator('#attachments').textContent(), /first.csv/);
  await page.getByRole('tab', { name: 'Chat 2', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#prompt').value === 'Second chat draft');
  await page.getByRole('button', { name: 'Gửi tin nhắn', exact: true }).click();
  const send = requests.find(request => request.method === 'send');
  assert.equal(send.params.chatId, 'second'); assert.equal(send.params.chatGeneration, 3);
  assert.equal(requests.some(request => request.method === 'reset'), false);
});

test('chat tabs support keyboard selection and block switching during a running turn', async t => {
  const app = await panel(t); const { page, states, emit } = app;
  chatHandlers(app);
  await page.getByRole('button', { name: 'Tạo chat mới', exact: true }).click();
  const second = page.getByRole('tab', { name: 'Chat 2', exact: true });
  await second.focus(); await second.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Chat 1');
  assert.equal(await page.getByRole('tab', { name: 'Chat 1', exact: true }).evaluate(el => el === document.activeElement), true);
  emit({ type: 'state', session: { ...states.get(alpha), busy: true } });
  await page.waitForFunction(() => document.querySelector('#new-chat').disabled);
  assert.equal(await second.isDisabled(), true);
  await page.setViewportSize({ width: 320, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('history and deltas from before A to B to A cannot modify the selected chat', async t => {
  const app = await panel(t, messages(80)); const { page, handlers, states, emit } = app;
  chatHandlers(app);
  let respond;
  handlers.set('history', () => new Promise(resolve => { respond = resolve; }));
  await page.locator('#load-history').click();
  while (!respond) await new Promise(resolve => setImmediate(resolve));
  await page.getByRole('button', { name: 'Tạo chat mới', exact: true }).click();
  await page.getByRole('tab', { name: 'Chat 1', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Chat 1');
  respond({ result: { ...states.get(alpha), chatGeneration: 0, messages: messages(30), hasMore: false } });
  emit({ type: 'delta', chatId: 'main', chatGeneration: 0, id: 'stale-chat', delta: 'Must not appear' });
  emit({ type: 'activity', message: 'Stale requests delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'Stale requests delivered');
  assert.equal(await page.locator('.message').count(), 50);
  assert.equal(await page.locator('#messages').textContent().then(text => text.includes('Must not appear')), false);
});

test('reconnecting accepts a restarted bridge generation and preserves the current draft', async t => {
  const app = await panel(t); const { page, states, emit, requests } = app;
  chatHandlers(app);
  emit({ type: 'state', session: { ...states.get(alpha), chatGeneration: 5 } });
  emit({ type: 'activity', message: 'Old bridge state delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'Old bridge state delivered');
  await page.locator('#prompt').fill('Keep draft across bridge restart');
  await page.locator('#settings-toggle').click(); await page.locator('#reconnect').click();
  while (requests.filter(request => request.method === 'bind').length < 2) await new Promise(resolve => setImmediate(resolve));
  await page.waitForFunction(() => !document.querySelector('#new-chat').disabled);
  await page.locator('#new-chat').click();
  const create = requests.find(request => request.method === 'chat/new');
  assert.equal(create.params.chatGeneration, 0);
  await page.getByRole('tab', { name: 'Chat 1', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#prompt').value === 'Keep draft across bridge restart');
});

test('stream bursts render once per frame and final state wins over pending deltas', async t => {
  const { page, emit, states } = await panel(t, []);
  await page.evaluate(() => {
    window.pendingFrames = [];
    window.requestAnimationFrame = callback => { window.pendingFrames.push(callback); return window.pendingFrames.length; };
    window.cancelAnimationFrame = () => {};
    window.mutationCount = 0;
    new MutationObserver(records => { window.mutationCount += records.length; })
      .observe(document.querySelector('#messages'), { childList: true, subtree: true, characterData: true });
  });
  for (let index = 0; index < 100; index++) emit({ type: 'delta', id: 'stream', delta: 'x' });
  emit({ type: 'activity', message: 'All deltas delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'All deltas delivered');
  assert.equal(await page.evaluate(() => window.pendingFrames.length), 1);
  await page.evaluate(() => window.pendingFrames.splice(0).forEach(callback => callback()));
  assert.equal(await page.locator('.message-body').textContent(), 'x'.repeat(100));
  emit({ type: 'delta', id: 'stream', delta: 'stale' });
  const state = { ...states.get(alpha), messages: [{ id: 'stream', role: 'assistant', text: 'Final answer' }] };
  emit({ type: 'state', session: state });
  await page.waitForFunction(() => document.querySelector('.message-body')?.textContent === 'Final answer');
  await page.evaluate(() => window.pendingFrames.splice(0).forEach(callback => callback()));
  assert.equal(await page.locator('.message-body').textContent(), 'Final answer');
});

test('typing updates send eligibility without touching chat tabs or provider controls', async t => {
  const { page } = await panel(t);
  const prompt = page.locator('#prompt');
  const send = page.locator('#send');
  await page.waitForFunction(() => !document.querySelector('#reload-models').disabled);
  await page.evaluate(() => {
    window.controlMutations = 0;
    const observer = new MutationObserver(records => { window.controlMutations += records.length; });
    for (const control of document.querySelectorAll('#chat-tabs, #provider-help, [data-provider]')) {
      observer.observe(control, { attributes: true, childList: true, subtree: true });
    }
  });
  await prompt.fill('  ');
  assert.equal(await send.isDisabled(), true);
  await page.keyboard.insertText('tiếng Việt');
  await prompt.pressSequentially(' 123');
  assert.equal(await prompt.inputValue(), '  tiếng Việt 123');
  assert.equal(await send.isEnabled(), true);
  await prompt.fill('');
  assert.equal(await send.isDisabled(), true);
  assert.equal(await page.evaluate(() => window.controlMutations), 0);
});

test('streamed code is highlighted when its fence closes or the final answer arrives', async t => {
  const { page, emit, states } = await panel(t, []);
  const state = states.get(alpha);
  emit({ type: 'state', session: { ...state, busy: true } });
  await page.locator('#stop').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    const highlight = hljs.highlightElement;
    window.highlights = 0;
    hljs.highlightElement = element => { window.highlights++; highlight(element); };
  });
  const fence = String.fromCharCode(96).repeat(3);
  let text = fence + 'python\n';
  emit({ type: 'delta', id: 'stream', delta: text });
  await page.locator('.message-body code').waitFor({ state: 'attached' });
  const prompt = page.locator('#prompt');
  await prompt.focus();
  for (const character of 'draft') {
    const delta = 'print("' + character + '")\n';
    text += delta;
    emit({ type: 'delta', id: 'stream', delta });
    await page.keyboard.insertText(character);
    await page.waitForFunction(line => document.querySelector('.message-body code').textContent.endsWith(line), delta);
  }
  assert.equal(await prompt.inputValue(), 'draft');
  assert.equal(await page.evaluate(() => window.highlights), 0);

  const tail = fence + '\n\n' + fence + 'python\nprint("final")';
  text += tail;
  emit({ type: 'delta', id: 'stream', delta: tail });
  await page.locator('.message-body code').nth(1).waitFor();
  assert.equal(await page.evaluate(() => window.highlights), 1);
  emit({ type: 'state', session: { ...state, messages: [{ id: 'stream', role: 'assistant', text }] } });
  await page.locator('.message-body code').nth(1).locator('.hljs-string').waitFor();
  assert.equal(await page.evaluate(() => window.highlights), 2);
  assert.equal(await prompt.inputValue(), 'draft');
});

test('Markdown tables render aligned columns and keep fenced or malformed tables as text', async t => {
  const fence = String.fromCharCode(96).repeat(3);
  const text = [
    'Kết quả',
    'Mục | Trạng thái | Điểm',
    ':--- | :---: | ---:',
    '| **Notebook** | `a\\|b` | 10 |',
    '| <img src=x onerror=alert(1)> |',
    '| File | OK | 5 | Extra |',
    '',
    'Ghi chú sau bảng.',
    '',
    '| Sai | Số cột |',
    '| --- |',
    '',
    fence + 'text',
    '| Dạng thô |',
    '| --- |',
    fence,
  ].join('\n');
  const { page } = await panel(t, [{ id: 'assistant', role: 'assistant', text }]);
  const table = page.getByRole('table');
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['Mục', 'Trạng thái', 'Điểm']);
  assert.deepEqual(await table.locator('tbody tr').nth(0).locator('td').allTextContents(), ['Notebook', 'a|b', '10']);
  assert.deepEqual(await table.locator('tbody tr').nth(1).locator('td').allTextContents(), ['<img src=x onerror=alert(1)>', '', '']);
  assert.deepEqual(await table.locator('tbody tr').nth(2).locator('td').allTextContents(), ['File', 'OK', '5']);
  assert.deepEqual(await table.getByRole('columnheader').evaluateAll(cells => cells.map(cell => getComputedStyle(cell).textAlign)),
    ['left', 'center', 'right']);
  assert.equal(await table.locator('strong').textContent(), 'Notebook');
  assert.equal(await table.locator('code').textContent(), 'a|b');
  assert.equal(await table.locator('img').count(), 0);
  assert.match(await page.locator('.message-body p').last().textContent(), /\| Sai \| Số cột \|/);
  assert.equal(await page.locator('.code-block code').textContent(), '| Dạng thô |\n| --- |');
});

test('Markdown links, headings and bold around code render as formatted text', async t => {
  const text = [
    '## Thực nghiệm tiếp theo',
    'Chạy **hai lượt với `λ=1`, mỗi lượt 20 epoch**. [Kế hoạch](/Users/me/docs/PLAN.md:111)',
    '[Tài liệu](https://example.com/a_(b)) và [xấu](javascript:alert(1)), `[mã](/tmp/x.md)`, arr[i](x), 2 ** 3 ** 4',
  ].join('\n');
  const { page } = await panel(t, [{ id: 'assistant', role: 'assistant', text }]);
  const body = page.locator('.message-body');
  assert.equal(await body.locator('h3').textContent(), 'Thực nghiệm tiếp theo');
  assert.equal(await body.locator('strong').textContent(), 'hai lượt với λ=1, mỗi lượt 20 epoch');
  assert.equal(await body.locator('strong code').textContent(), 'λ=1');
  assert.equal(await body.locator('.file-ref').textContent(), 'Kế hoạch (line 111)');
  assert.equal(await body.locator('.file-ref').getAttribute('title'), '/Users/me/docs/PLAN.md:111');
  assert.equal(await body.locator('a').count(), 1);
  assert.equal(await body.locator('a').getAttribute('href'), 'https://example.com/a_(b)');
  assert.match(await body.locator('p').last().textContent(), /\[xấu\]\(javascript:alert\(1\)\), \[mã\]\(\/tmp\/x\.md\), arr\[i\]\(x\), 2 \*\* 3 \*\* 4/);
});

test('wide Markdown tables scroll inside the sidebar and retain rows while streaming', async t => {
  const { page, emit } = await panel(t, []);
  await page.setViewportSize({ width: 320, height: 820 });
  const header = '| A | B | C | D | E | F |';
  const separator = '| --- | --- | --- | --- | --- | --- |';
  const firstRow = '| 1 | 2 | 3 | 4 | 5 | 6 |';
  emit({ type: 'delta', id: 'table', delta: [header, separator, firstRow].join('\n') });
  const region = page.getByRole('region', { name: 'Bảng trong tin nhắn' });
  await region.waitFor();
  await region.focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.message-table').scrollLeft > 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await region.evaluate(element => { window.firstTableRow = element.querySelector('tbody tr'); });
  emit({ type: 'delta', id: 'table', delta: '\n| 7 | 8 | 9 | 10 | 11 | 12 |' });
  await region.getByRole('cell', { name: '12', exact: true }).waitFor();
  assert.deepEqual(await region.evaluate(element => [
    document.activeElement === element, element.scrollLeft > 0, window.firstTableRow === element.querySelector('tbody tr'),
  ]), [true, true, true]);
});

test('draft text and actual File objects survive switching between notebooks', async t => {
  const { page } = await panel(t);
  await page.locator('#prompt').fill('Alpha draft');
  await page.locator('#file-picker').setInputFiles({ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from('x,y\n1,2') });
  await page.evaluate(url => window.switchNotebook(url), bravo);
  assert.equal(await page.locator('#prompt').inputValue(), '');
  await page.locator('#prompt').fill('Bravo draft');
  await page.evaluate(url => window.switchNotebook(url), alpha);
  assert.equal(await page.locator('#prompt').inputValue(), 'Alpha draft');
  assert.match(await page.locator('#attachments').textContent(), /data.csv/);
  await page.evaluate(url => window.switchNotebook(url), bravo);
  assert.equal(await page.locator('#prompt').inputValue(), 'Bravo draft');
  assert.equal(await page.locator('#attachments').isVisible(), false);
});

test('older history loads in order without duplication and survives a new snapshot', async t => {
  const history = messages(120);
  const { page, emit, states } = await panel(t, history);
  assert.equal(await page.locator('.message').count(), 50);
  await page.locator('#load-history').click();
  assert.equal(await page.locator('.message').count(), 100);
  assert.equal(await page.locator('.message-body').first().textContent(), 'Message 20');
  emit({ type: 'state', session: states.get(alpha) });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await page.locator('.message').count(), 100);
  await page.locator('#load-history').click();
  assert.equal(await page.locator('.message').count(), 120);
  assert.equal(await page.locator('#load-history').isVisible(), false);
  const ids = await page.locator('.message-body').allTextContents();
  assert.equal(new Set(ids).size, 120);
});

test('reset clears loaded history and connect uses a timeout larger than the server budget', async t => {
  const { page, emit, states } = await panel(t, messages(80));
  emit({ type: 'state', session: { ...states.get(alpha), threadId: null, messages: [], hasMore: false } });
  await page.waitForFunction(() => document.querySelectorAll('.message').length === 0);
  assert.equal(await page.locator('#load-history').isVisible(), false);
  await page.locator('#connect-notebook').click();
  assert.ok((await page.evaluate(() => window.timeoutBudgets)).some(timeout => timeout >= 225000));
});

test('an old status response cannot overwrite a newer reset or a changed notebook', async t => {
  const { page, handlers, emit, states } = await panel(t);
  let respond;
  let requested;
  const received = new Promise(resolve => { requested = resolve; });
  handlers.set('status', () => new Promise(resolve => { respond = resolve; requested(); }));
  const polling = page.evaluate(() => window.pollStatus());
  await received;
  emit({ type: 'state', session: { ...states.get(alpha), threadId: null, messages: [], hasMore: false } });
  await page.waitForFunction(() => document.querySelectorAll('.message').length === 0);
  respond({ result: { ...states.get(alpha), allowExecution: true, messages: undefined } });
  await polling;
  assert.equal(await page.locator('.message').count(), 0);
  assert.equal(await page.locator('#allow-execution').isChecked(), false);
  // A subsequent full snapshot exposes whether the stale thread id was accepted.
  emit({ type: 'state', session: { ...states.get(alpha), threadId: null, messages: [], hasMore: false } });
  await page.evaluate(url => window.switchNotebook(url), bravo);
  assert.match(await page.locator('#notebook-title').textContent(), /Bravo/);
  assert.equal(await page.locator('.message').count(), 0);
});

test('a failed send restores its original text and file after the user switches notebooks', async t => {
  const { page, handlers, requests } = await panel(t);
  let rejectSend;
  let receivedSend;
  const received = new Promise(resolve => { receivedSend = resolve; });
  handlers.set('send', () => new Promise(resolve => { rejectSend = resolve; receivedSend(); }));
  await page.locator('#prompt').fill('Alpha message');
  await page.locator('#file-picker').setInputFiles({ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2') });
  await page.locator('#prompt').press('Enter');
  await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  await page.locator('#prompt').press('Enter');
  await received;
  assert.equal(requests.filter(request => request.method === 'send').length, 1);
  assert.equal(Buffer.from(requests.find(request => request.method === 'send').params.attachments[0].base64, 'base64').toString(), 'a,b\n1,2');
  await page.evaluate(url => window.switchNotebook(url), bravo);
  await page.locator('#prompt').fill('Bravo draft');
  rejectSend({ error: { message: 'Upload failed' } });
  await page.waitForFunction(() => !document.querySelector('#send').disabled);
  assert.equal(await page.locator('#prompt').inputValue(), 'Bravo draft');
  await page.evaluate(url => window.switchNotebook(url), alpha);
  assert.equal(await page.locator('#prompt').inputValue(), 'Alpha message');
  assert.match(await page.locator('#attachments').textContent(), /data.csv/);
});

test('late history responses cannot append messages to another notebook', async t => {
  const { page, handlers } = await panel(t, messages(100));
  let respond;
  handlers.set('history', () => new Promise(resolve => { respond = resolve; }));
  await page.locator('#load-history').click();
  await page.evaluate(url => window.switchNotebook(url), bravo);
  respond({ result: { key: alpha, threadId: alpha, messages: messages(50), hasMore: false } });
  await page.waitForFunction(() => !document.querySelector('#load-history').disabled);
  assert.equal(await page.locator('.message').count(), 0);
  assert.match(await page.locator('#notebook-title').textContent(), /Bravo/);
});

test('highlighted code and its copy control remain intact after status updates', async t => {
  const fence = String.fromCharCode(96).repeat(3);
  const source = 'print("<hello>")\nvalue = 42';
  const { page, emit, states } = await panel(t, [
    { id: 'code', role: 'assistant', text: fence + 'python\n' + source + '\n' + fence },
  ]);
  await page.evaluate(() => {
    window.originalCode = document.querySelector('.code-block');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedText = text; } } });
  });
  assert.ok(await page.locator('code .hljs-string').count());
  await page.locator('.code-header button').click();
  assert.equal(await page.evaluate(() => window.copiedText), source);
  emit({ type: 'state', session: states.get(alpha) });
  emit({ type: 'activity', message: 'State delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'State delivered');
  assert.equal(await page.evaluate(() => window.originalCode.isConnected), true);
  assert.equal(await page.locator('.code-header button').textContent(), 'Đã chép');
  assert.equal(await page.locator('.message-header').count(), 0);
});

test('leaving Colab hides history controls and returning restores the draft', async t => {
  const { page } = await panel(t, messages(80));
  await page.locator('#prompt').fill('Keep this draft');
  await page.evaluate(() => window.switchNotebook('about:blank'));
  assert.equal(await page.locator('#load-history').isVisible(), false);
  assert.equal(await page.locator('#send').isDisabled(), true);
  await page.evaluate(url => window.switchNotebook(url), alpha);
  assert.equal(await page.locator('#prompt').inputValue(), 'Keep this draft');
});

test('tools and answers of one turn are shown from top to bottom in the order they arrive', async t => {
  const { page, emit } = await panel(t, [{ id: 'user', role: 'user', text: 'Tạo và chạy cell' }]);
  const group = (id, label, status = 'running') => ({ type: 'work', message: { id, role: 'activity', text: '', turnId: 'turn', revision: status === 'running' ? 1 : 2, status,
    startedAt: 1000, ...(status === 'running' ? {} : { endedAt: 3000 }), entries: [{ id: id + '-1', kind: 'notebook', label, detail: '', status, startedAt: 1000 }] } });
  // Sent back to back, so several items share one render frame.
  for (const event of [{ type: 'delta', id: 'a', delta: 'Mình đọc notebook.' }, group('w1', 'Đọc notebook'), group('w1', 'Đọc notebook', 'completed'),
    { type: 'delta', id: 'b', delta: 'Giờ mình tạo cell.' }, group('w2', 'Tạo cell code'), group('w2', 'Tạo cell code', 'completed'),
    { type: 'delta', id: 'c', delta: 'Đã xong.' }, group('w3', 'Chạy cell')]) emit(event);
  await page.getByText('Chạy cell', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('#messages > *').evaluateAll(nodes => nodes.slice(1).map(node => node.querySelector('.work-label, .message-body').textContent.trim())),
    ['Mình đọc notebook.', 'Đọc notebook', 'Giờ mình tạo cell.', 'Tạo cell code', 'Đã xong.', 'Chạy cell']);
  assert.deepEqual(await page.locator('.work-log').evaluateAll(logs => logs.map(log => log.dataset.status)), ['completed', 'completed', 'running']);
  await page.setViewportSize({ width: 390, height: 900 });
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL('../test-results/work-order-390.png', import.meta.url)) });
});

test('live work appears inside chat, updates in place, and respects manual collapse', async t => {
  const { page, emit } = await panel(t, [{ id: 'user', role: 'user', text: 'Tạo cell phân tích dữ liệu' }]);
  const group = { id: 'work', role: 'activity', text: '', turnId: 'turn', revision: 1,
    status: 'running', startedAt: Date.now() - 62000,
    entries: [{ id: 'read', kind: 'notebook', label: 'Đọc notebook', detail: 'get_cells · cell 0–9', status: 'running', startedAt: Date.now() }] };
  emit({ type: 'work', message: group });
  await page.locator('.work-log').waitFor();
  assert.match(await page.locator('.work-summary').textContent(), /Đang làm việc/);
  assert.equal(await page.locator('.work-entry').count(), 1);
  assert.equal(await page.locator('.work-log').evaluate(element => Math.round(element.getBoundingClientRect().width)),
    await page.locator('#messages').evaluate(element => Math.round(element.getBoundingClientRect().width)));
  await page.locator('.work-summary').click();
  assert.equal(await page.locator('.work-log').getAttribute('open'), null);
  emit({ type: 'work', message: { ...group, revision: 2, status: 'completed', endedAt: group.startedAt + 62000,
    entries: [{ ...group.entries[0], status: 'completed', durationMs: 120 }] } });
  await page.waitForFunction(() => document.querySelector('.work-summary')?.textContent.includes('1 phút 2 giây'));
  assert.equal(await page.locator('.work-log').count(), 1);
  assert.equal(await page.locator('.work-log').getAttribute('open'), null);
  await page.locator('.work-summary').click();
  assert.match(await page.locator('.work-entry').textContent(), /Đọc notebook/);
  await page.evaluate(url => window.switchNotebook(url), bravo);
  assert.equal(await page.locator('.work-log').count(), 0);
});

test('work labels are literal, failures remain visible, and user bubbles match the requested treatment', async t => {
  const { page } = await panel(t, [
    { id: 'user', role: 'user', text: 'User message' },
    { id: 'work', role: 'activity', text: '', status: 'failed', revision: 1, startedAt: 1000, endedAt: 2000,
      entries: [{ id: 'bad', label: '<img src=x onerror=alert(1)>', status: 'failed', detail: 'add_code_cell', error: 'Permission denied' }] },
  ]);
  assert.equal(await page.locator('.work-entry img').count(), 0);
  assert.match(await page.locator('.work-entry').textContent(), /Permission denied/);
  assert.equal(await page.locator('.work-log').getAttribute('data-status'), 'failed');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    assert.deepEqual(await page.locator('.message.user .message-body').evaluate(element => {
      const style = getComputedStyle(element);
      return [style.color, style.borderRadius, style.fontWeight];
    }), ['rgb(0, 0, 0)', '20px', '400']);
  }
});

test('work updates preserve unchanged rows and closed groups defer list updates', async t => {
  const entries = Array.from({ length: 100 }, (_, index) => ({
    id: String(index), label: 'Tool ' + index, detail: 'get_cells', status: 'running', kind: 'notebook',
  }));
  const group = { id: 'work', role: 'activity', text: '', status: 'running', revision: 1, entries };
  const { page, emit } = await panel(t, [group]);
  await page.evaluate(() => { window.rows = [...document.querySelectorAll('.work-entry')]; });
  const next = { ...group, revision: 2, entries: entries.map((entry, index) => index === 99 ? { ...entry, status: 'completed', durationMs: 100 } : entry) };
  emit({ type: 'work', message: next });
  await page.waitForFunction(() => document.querySelectorAll('.work-entry')[99]?.dataset.status === 'completed');
  assert.equal(await page.evaluate(() => window.rows.filter(row => row.isConnected).length), 100);
  await page.locator('.work-summary').click();
  emit({ type: 'work', message: { ...next, revision: 3, entries: next.entries.map((entry, index) => index === 0 ? { ...entry, status: 'failed', error: 'Failure' } : entry) } });
  emit({ type: 'activity', message: 'Delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'Delivered');
  assert.equal(await page.locator('.work-entry').first().getAttribute('data-status'), 'running');
  await page.locator('.work-summary').click();
  await page.waitForFunction(() => document.querySelector('.work-entry').dataset.status === 'failed');
});

test('prose streaming reuses completed code blocks and reconciles changed final code', async t => {
  const { page } = await panel(t, []);
  const result = await page.evaluate(async () => {
    const { renderMarkdown } = await import('/render.js');
    const target = document.createElement('div');
    document.body.append(target);
    const original = hljs.highlightElement;
    let highlights = 0;
    hljs.highlightElement = function (...args) { highlights++; return original.apply(this, args); };
    const fence = String.fromCharCode(96).repeat(3);
    const block = fence + 'python\nprint("hello")\n' + fence;
    renderMarkdown(target, block);
    const code = target.querySelector('.code-block');
    for (let index = 1; index <= 100; index++) renderMarkdown(target, block + '\n\n' + 'Text '.repeat(index));
    const stable = code.isConnected;
    const passes = highlights;
    renderMarkdown(target, fence + 'python\nprint("corrected")\n' + fence);
    const final = target.querySelector('code').textContent;
    return { stable, passes, final, colored: target.querySelectorAll('.hljs-string').length };
  });
  assert.equal(result.stable, true);
  assert.equal(result.passes, 1);
  assert.equal(result.final, 'print("corrected")');
  assert.ok(result.colored > 0);
});

test('revision recovery replays terminal events arriving during the snapshot request', async t => {
  const initial = { id: 'work', role: 'activity', text: '', status: 'running', revision: 1,
    entries: [{ id: 'read', label: 'Read', status: 'running', revision: 1 }] };
  const { page, emit, handlers, requests } = await panel(t, [initial]);
  const streams = new Map();
  const encode = message => encodeWork({ key: alpha, threadId: alpha, type: 'work', message }, streams);
  encode(initial);
  const skipped = { ...initial, revision: 2 }; encode(skipped);
  const latest = { ...initial, revision: 3, entries: [{ ...initial.entries[0], status: 'completed', revision: 2 }] };
  let respond;
  handlers.set('work/snapshot', () => new Promise(resolve => { respond = resolve; }));
  emit(encode(latest));
  await page.waitForFunction(() => document.querySelector('.work-log')?.dataset.status === 'running');
  while (!respond) await new Promise(resolve => setImmediate(resolve));
  const terminal = { ...latest, revision: 4, status: 'completed', endedAt: Date.now() };
  emit(encode(terminal));
  emit({ type: 'activity', message: 'Terminal delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'Terminal delivered');
  respond({ result: { key: alpha, threadId: alpha, message: latest } });
  await page.waitForFunction(() => document.querySelector('.work-log')?.dataset.status === 'completed');
  assert.equal(await page.locator('.work-entry').getAttribute('data-status'), 'completed');
  assert.equal(requests.filter(item => item.method === 'work/snapshot').length, 1);
  emit(encodeWork({ key: alpha, threadId: 'old-thread', type: 'work', message: { ...terminal, revision: 5, status: 'failed' } }, streams));
  emit({ type: 'activity', message: 'Stale delivered' });
  await page.waitForFunction(() => document.querySelector('#activity-text').textContent === 'Stale delivered');
  assert.equal(await page.locator('.work-log').getAttribute('data-status'), 'completed');
});

test('late work snapshots cannot restore activity in a different notebook', async t => {
  const { page, emit, handlers } = await panel(t, []);
  let respond;
  handlers.set('work/snapshot', () => new Promise(resolve => { respond = resolve; }));
  emit({ type: 'workDelta', threadId: alpha, groupId: 'work', baseRevision: 1, revision: 2, upsert: [] });
  while (!respond) await new Promise(resolve => setImmediate(resolve));
  await page.evaluate(url => window.switchNotebook(url), bravo);
  respond({ result: { key: alpha, threadId: alpha, message: {
    id: 'work', role: 'activity', text: '', revision: 2, status: 'completed', entries: [],
  } } });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await page.locator('.work-log').count(), 0);
  assert.match(await page.locator('#notebook-title').textContent(), /Bravo/);
});

test('chat remains usable in light/dark narrow panels and native editor undo works', async t => {
  const fence = String.fromCharCode(96).repeat(3);
  const { page } = await panel(t, [
    { id: 'user', role: 'user', text: 'Tóm tắt dữ liệu và tạo biểu đồ phân phối.' },
    { id: 'work', role: 'activity', text: '', revision: 1, status: 'completed', startedAt: 1000, endedAt: 2200,
      entries: [{ id: 'read', kind: 'notebook', label: 'Đọc notebook', detail: 'get_cells · cell 0–9', status: 'completed', durationMs: 1200 }] },
    { id: 'assistant', role: 'assistant', text: 'Đã chuẩn bị code phân tích:\n\n' + fence + 'python\nimport pandas as pd\ndata = pd.read_csv("data.csv")\nprint(data.describe())\n' + fence },
    { id: 'summary', role: 'assistant', text: '| Cột | Số dòng | Trung bình | Nhỏ nhất | Lớn nhất |\n| --- | ---: | ---: | ---: | ---: |\n| Giá | 240 | 34,5 | 9 | 68 |\n| Số lượng | 240 | 3,2 | 1 | 10 |' },
  ]);
  const prompt = page.locator('#prompt');
  await prompt.focus(); await page.keyboard.insertText('native undo');
  await prompt.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z'); assert.equal(await prompt.inputValue(), '');
  await prompt.press(process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Y'); assert.equal(await prompt.inputValue(), 'native undo');
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  for (const width of [320, 390, 600]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 860 }); await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(await page.locator('code .hljs-string').count());
    assert.equal(await page.locator('#send').isEnabled(), true);
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/sidebar-performance-${width}-${colorScheme}.png`, import.meta.url)) });
  }
});

test('opening an offline sidebar starts the bridge once; explicit stop does not restart it', async t => {
  const { page, nativeRequests, requests } = await panel(t, [], { offline: true });
  assert.equal(nativeRequests.length, 1);
  assert.deepEqual(nativeRequests[0].request, { action: 'start' });
  await page.locator('#settings-toggle').click();
  assert.equal(await page.locator('#auto-start-bridge').isChecked(), true);
  await page.locator('#stop-bridge').click();
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline' && !document.querySelector('#start-bridge').disabled);
  assert.equal(await page.evaluate(() => window.sessionPreferences.bridgeStopped), true);
  assert.equal(await page.locator('#auto-start-bridge').isChecked(), true);
  await page.evaluate(() => window.pollStatus());
  assert.equal(nativeRequests.length, 1);
  assert.equal(requests.filter(item => item.method === 'bridge/stop').length, 1);
  await page.locator('#start-bridge').click();
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  assert.equal(nativeRequests.length, 2);
  assert.equal(await page.evaluate(() => window.sessionPreferences.bridgeStopped), false);
});

test('disabled or paused autostart never launches on opening; explicit Start still works', async t => {
  const { page, nativeRequests } = await panel(t, [], { offline: true, autoStart: false });
  assert.equal(nativeRequests.length, 0);
  await page.locator('#settings-toggle').click();
  assert.equal(await page.locator('#auto-start-bridge').isChecked(), false);
  await page.locator('#start-bridge').click();
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  assert.equal(nativeRequests.length, 1);
  assert.equal(await page.evaluate(() => window.localPreferences.autoStartBridge), false);
  const paused = await panel(t, [], { offline: true, paused: true });
  assert.equal(paused.nativeRequests.length, 0);
  assert.equal(paused.requests.length, 0);
});

test('missing native helper shows installation guidance and rejected Stop restores the connection', async t => {
  const missing = await panel(t, [], { offline: true, nativeError: 'Specified native messaging host not found.' });
  await missing.page.waitForFunction(() => document.querySelector('#error-text').textContent.includes('Install Bridge Autostart.cmd'));
  assert.equal(missing.nativeRequests.length, 1);
  const { page, handlers } = await panel(t, []);
  handlers.set('bridge/stop', () => ({ error: { message: 'Có phiên khác đang xử lý.' } }));
  await page.locator('#settings-toggle').click(); await page.locator('#stop-bridge').click();
  await page.waitForFunction(() => document.querySelector('#error-text').textContent.includes('Có phiên khác'));
  assert.equal(await page.evaluate(() => window.sessionPreferences.bridgeStopped), false);
  assert.equal(await page.locator('#bridge-status').textContent(), 'Local');
  assert.equal(await page.locator('#stop-bridge').isEnabled(), true);
});

test('installation command copied from sidebar matches macOS and Windows', async t => {
  const { page } = await panel(t, []);
  await page.evaluate(() => {
    window.copiedCommands = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => window.copiedCommands.push(text) } });
    chrome.runtime.getPlatformInfo = async () => ({ os: 'mac' });
  });
  await page.locator('#settings-toggle').click();
  await page.locator('.bridge-install summary').click();
  await page.locator('#copy-install').click();
  assert.deepEqual(await page.evaluate(() => window.copiedCommands), ['npm run install:autostart -- --extension-id ' + 'a'.repeat(32)]);
  await page.evaluate(() => { chrome.runtime.getPlatformInfo = async () => ({ os: 'win' }); });
  await page.locator('#copy-install').click();
  assert.equal((await page.evaluate(() => window.copiedCommands)).at(-1), 'npm.cmd run install:autostart -- --extension-id ' + 'a'.repeat(32));
});

test('legacy maintenance stop does not prevent autostart on the next sidebar open', async t => {
  const { page, nativeRequests } = await panel(t, [], { offline: true, legacyPause: true });
  assert.equal(nativeRequests.length, 1);
  assert.equal(await page.evaluate(() => window.sessionPreferences.bridgeStopped), false);
  assert.equal(await page.locator('#bridge-status').textContent(), 'Local');
});

test('maintenance restart reconnects automatically without saving a user pause', async t => {
  const { page, nativeRequests, emit, setAvailable } = await panel(t, []);
  setAvailable(false); emit({ type: 'bridge/stopping', reason: 'restart' });
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline');
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  assert.equal(nativeRequests.length, 1);
  assert.notEqual(await page.evaluate(() => window.sessionPreferences.bridgeStopped), true);
});

test('unexpected bridge exit invokes the native launcher again when autostart is enabled', async t => {
  const { page, nativeRequests, disconnect, setAvailable } = await panel(t, []);
  setAvailable(false); disconnect();
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Offline');
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local', {}, { timeout: 9000 });
  assert.equal(nativeRequests.length, 1);
});

test('turning autostart on resumes an explicitly stopped offline bridge', async t => {
  const { page, nativeRequests } = await panel(t, [], { offline: true, autoStart: false, paused: true });
  await page.locator('#settings-toggle').click(); await page.locator('#auto-start-bridge').check();
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local');
  assert.equal(nativeRequests.length, 1);
  assert.equal(await page.evaluate(() => window.sessionPreferences.bridgeStopped), false);
});

test('close buttons and the Delete key hide tabs with the right confirmations', async t => {
  const app = await panel(t); const { page, handlers, states, requests } = app;
  chatHandlers(app);
  handlers.set('chat/close', params => {
    const current = states.get(alpha);
    const next = { ...current, chatTabs: current.chatTabs.filter(tab => tab.id !== params.targetChatId), chatGeneration: current.chatGeneration + 1 };
    states.set(alpha, next); return { result: next };
  });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.accept(); });
  await page.getByRole('button', { name: 'Tạo chat mới', exact: true }).click();
  await page.getByRole('tab', { name: 'Chat 2', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Chat 1', exact: true }).focus();
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => !document.querySelector('[data-chat-id="main"]'));
  assert.deepEqual(dialogs, ['Ẩn "Chat 1" khỏi sidebar? Lịch sử trên máy vẫn được giữ.']);
  assert.equal(requests.find(request => request.method === 'chat/close').params.targetChatId, 'main');
  await page.getByRole('tab', { name: 'Chat 2', exact: true }).hover();
  await page.getByRole('button', { name: 'Ẩn Chat 2' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-chat-id="second"]'));
  assert.equal(dialogs.length, 1, 'an active blank tab hides without confirmation');
  assert.equal(requests.filter(request => request.method === 'chat/close').length, 2);
});

test('close controls are hidden when the bridge lacks chat close support', async t => {
  const { page } = await panel(t, messages(2), { chatClose: false });
  assert.equal(await page.locator('.chat-tab-close:visible').count(), 0);
  assert.equal(await page.getByRole('tab', { name: 'Chat 1', exact: true }).count(), 1);
});

test('the new chat button is disabled while the active tab is blank', async t => {
  const { page, states, emit } = await panel(t);
  assert.equal(await page.locator('#new-chat').isEnabled(), true);
  emit({ type: 'state', session: { ...states.get(alpha), threadId: null, messages: [], hasMore: false } });
  await page.waitForFunction(() => document.querySelector('#new-chat').disabled);
  assert.equal(await page.locator('#new-chat').getAttribute('title'), 'Tab hiện tại đang trống');
  emit({ type: 'state', session: { ...states.get(alpha), threadId: alpha } });
  await page.waitForFunction(() => !document.querySelector('#new-chat').disabled);
});

test('the handoff button transfers chat context in both directions and prepares the next message without sending', async t => {
  const { page, requests, handlers } = await panel(t, messages(2), { providers: true, providerList: ['codex', 'claude', 'opencode'], providerHandoff: true });
  handlers.set('chat/handoff', ({ provider }, current) => {
    const sourceProvider = current.provider || 'codex', chatId = 'handoff-' + current.chatGeneration;
    Object.assign(current, { provider, chatId, threadId: null, model: null, chatGeneration: current.chatGeneration + 1,
      chatTabs: [...current.chatTabs, { id: chatId, title: provider + ' handoff' }], handoff: { sourceProvider, pageCount: 2, incomplete: true },
      messages: current.messages.map(message => ({ ...message, imported: true })) });
    return { result: current };
  });
  await page.locator('#handoff-toggle').click();
  const toClaude = page.getByRole('button', { name: 'Tiếp tục bằng Claude' });
  await toClaude.click();
  assert.equal(await page.locator('#handoff-panel').isVisible(), false, 'handoff popover closes after selecting a target');
  assert.match(await page.locator('#handoff-info').textContent(), /Đã chép lịch sử từ Codex/);
  assert.match(await page.locator('#handoff-info').textContent(), /có thể thiếu/);
  assert.match(await page.getByRole('textbox', { name: 'Tin nhắn cho Claude' }).inputValue(), /Tiếp tục công việc đang dở/);
  assert.equal(requests.filter(request => request.method === 'send').length, 0);
  assert.equal(await page.getByRole('tab').count(), 2);
  await page.getByRole('textbox', { name: 'Tin nhắn cho Claude' }).fill('Continue this exact draft');
  await page.locator('#handoff-toggle').click();
  await page.getByRole('button', { name: 'Tiếp tục bằng Codex' }).click();
  await page.locator('#handoff-toggle').click();
  await page.getByRole('button', { name: 'Tiếp tục bằng Claude' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Tin nhắn cho Codex' }).inputValue(), 'Continue this exact draft');
  assert.deepEqual(requests.filter(request => request.method === 'chat/handoff').map(({ params }) => [params.provider, params.notebookKey, params.chatId, params.chatGeneration]),
    [['claude', alpha, 'main', 0], ['codex', alpha, 'handoff-0', 1]]);
  assert.equal(requests.filter(request => request.method === 'send').length, 0);
});

test('a chat can continue with any other provider the bridge supports', async t => {
  const all = ['codex', 'claude', 'opencode'], buttons = page => page.locator('#handoff-targets button:visible');
  const { page: older } = await panel(t, messages(2), { providers: true, providerList: all, providerHandoff: true });
  await older.locator('#handoff-toggle').click();
  assert.deepEqual(await buttons(older).allTextContents(), ['Claude'], 'an older bridge only transfers between Codex and Claude');
  const { page, handlers, requests } = await panel(t, messages(2), { providers: true, providerList: all, providerHandoff: true, handoffProviders: [...all, 'future'] });
  handlers.set('chat/handoff', ({ provider }, current) => {
    const sourceProvider = current.provider || 'codex', chatId = 'handoff-' + current.chatGeneration;
    Object.assign(current, { provider, chatId, threadId: null, model: null, chatGeneration: current.chatGeneration + 1,
      chatTabs: [...current.chatTabs, { id: chatId, title: 'Chat ' + (current.chatTabs.length + 1) }], handoff: { sourceProvider, pageCount: 1, incomplete: false } });
    return { result: current };
  });
  await page.locator('#handoff-toggle').click();
  assert.deepEqual((await buttons(page).allTextContents()).sort(), ['Claude', 'OpenCode']);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByRole('button', { name: 'Tiếp tục bằng OpenCode' }).click();
  await page.locator('#handoff-toggle').click();
  await page.getByRole('button', { name: 'Tiếp tục bằng Codex' }).waitFor();
  assert.deepEqual((await buttons(page).allTextContents()).sort(), ['Claude', 'Codex']);
  assert.match(await page.locator('#handoff-info').textContent(), /từ Codex.*tới OpenCode/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL('../test-results/handoff-320.png', import.meta.url)) });
  assert.deepEqual(requests.filter(request => request.method === 'chat/handoff').map(request => request.params.provider), ['opencode']);
  const { page: compact, handlers: answers, requests: sent } = await panel(t, messages(2), { providers: true, providerList: all, providerHandoff: true, handoffProviders: all, compactChat: true });
  answers.set('chat/handoff', ({ provider }, current) => ({ result: Object.assign(current, { provider, chatId: 'compact', threadId: null, chatGeneration: 1,
    chatTabs: [...current.chatTabs, { id: 'compact', title: 'Chat 2' }], handoff: { sourceProvider: provider, pageCount: 1, incomplete: false } }) }));
  await compact.setViewportSize({ width: 320, height: 700 });
  await compact.locator('#handoff-toggle').click();
  await compact.getByRole('button', { name: 'Tiếp tục trong chat gọn' }).click();
  await compact.waitForFunction(() => /Chat gọn từ chat trước.*tới Codex/.test(document.querySelector('#handoff-info').textContent));
  assert.equal(sent.find(request => request.method === 'chat/handoff').params.provider, 'codex');
  assert.equal(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await compact.screenshot({ path: fileURLToPath(new URL('../test-results/compact-320.png', import.meta.url)) });
});

const speak = (page, ...chunks) => page.evaluate(words => window.recognitions.at(-1).say(...words), chunks);
const endSpeech = (page, error) => page.evaluate(reason => window.recognitions.at(-1).end(reason), error);
const recognitionCount = page => page.evaluate(() => window.recognitions.length);
async function listen(page) {
  const count = await recognitionCount(page);
  await page.getByRole('button', { name: 'Nhập bằng giọng nói' }).click();
  await page.waitForFunction(before => window.recognitions.length > before, count);
}
const passMinute = page => page.evaluate(() => { const now = Date.now; const offset = 61_000; Date.now = () => now() + offset; });
const listening = page => page.locator('#voice').getAttribute('aria-pressed');

test('dictation appears in the message box while speaking, fits the existing draft and can be undone', async t => {
  const { page, requests } = await panel(t, messages(2), { microphone: 'granted' });
  const prompt = page.locator('#prompt');
  await listen(page);
  assert.deepEqual(await page.evaluate(() => { const { lang, continuous, interimResults } = window.recognitions[0]; return { lang, continuous, interimResults }; }),
    { lang: 'vi-VN', continuous: true, interimResults: true });
  assert.equal(await listening(page), 'true'); assert.equal(await page.locator('#voice-status').isVisible(), true);
  await speak(page, 'đọc nốt', ' hiện'); assert.equal(await prompt.inputValue(), 'Đọc nốt hiện');
  assert.equal(await page.locator('#send').isEnabled(), true);
  await speak(page, 'đọc notebook hiện tại'); assert.equal(await prompt.inputValue(), 'Đọc notebook hiện tại', 'corrected words replace the earlier guess');
  await page.locator('#voice').click(); await endSpeech(page);
  assert.equal(await listening(page), 'false'); assert.equal(await page.locator('#voice-status').isVisible(), false);
  assert.equal(await prompt.inputValue(), 'Đọc notebook hiện tại');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
  assert.equal(await prompt.inputValue(), '');

  await prompt.fill('Vẽ biểu đồ, rồi lưu'); await prompt.evaluate(box => box.setSelectionRange(3, 10));
  await listen(page); await speak(page, 'bảng kết quả'); assert.equal(await prompt.inputValue(), 'Vẽ bảng kết quả, rồi lưu');
  await prompt.press('Escape'); await speak(page, 'bảng kết quả tốt nhất'); await endSpeech(page);
  assert.equal(await prompt.inputValue(), 'Vẽ bảng kết quả tốt nhất, rồi lưu', 'the last words arrive after stopping');
  assert.equal(requests.some(request => request.method === 'send'), false);
});

test('sending while listening sends the visible words and ignores late ones', async t => {
  const { page, requests } = await panel(t, messages(2), { microphone: 'granted' });
  await listen(page); await speak(page, 'tóm tắt notebook'); await page.locator('#prompt').press('Enter');
  await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  await speak(page, 'tóm tắt notebook này'); await endSpeech(page);
  assert.equal(await page.locator('#prompt').inputValue(), ''); assert.equal(await listening(page), 'false');
  assert.deepEqual(await page.evaluate(() => window.recognitions.map(item => item.calls)), [['start', 'abort']]);
  assert.equal(requests.find(request => request.method === 'send').params.text, 'Tóm tắt notebook');
});

test('typing, an input method, moving the caret, hiding or switching notebooks ends dictation without overwriting', async t => {
  const { page } = await panel(t, [], { microphone: 'granted' });
  const prompt = page.locator('#prompt');
  const ended = async (expected, late = 'đến muộn') => {
    await speak(page, late); assert.equal(await prompt.inputValue(), expected); assert.equal(await listening(page), 'false');
    assert.equal(await page.evaluate(() => window.recognitions.at(-1).calls.at(-1)), 'abort');
  };
  await listen(page); await speak(page, 'một'); await page.keyboard.type(' x'); await ended('Một x');
  await prompt.fill(''); await listen(page); await speak(page, 'hai');
  await prompt.evaluate(box => box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))); await ended('Hai');
  await prompt.fill(''); await listen(page); await speak(page, 'ba bốn'); await prompt.evaluate(box => box.setSelectionRange(2, 2)); await ended('Ba bốn');
  assert.equal(await prompt.evaluate(box => box.selectionStart), 2);
  await prompt.fill(''); await listen(page);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; });
  await ended('');
  // Both boxes are blank, so only the explicit end protects the other notebook.
  await listen(page); await page.evaluate(url => window.switchNotebook(url), bravo); await ended('');
});

test('dictation started in one blank chat never reaches the next one', async t => {
  const { page, handlers } = await panel(t, messages(2), { microphone: 'granted' });
  handlers.set('chat/new', async (_params, state) => {
    Object.assign(state, { chatId: 'next', threadId: null, messages: [], chatGeneration: 1, chatTabs: [{ id: 'main', title: 'Chat 1' }, { id: 'next', title: 'Chat 2' }] });
    return { result: state };
  });
  await listen(page); await page.locator('#new-chat').click(); await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2);
  await speak(page, 'dành cho chat cũ'); await endSpeech(page);
  assert.equal(await page.locator('#prompt').inputValue(), ''); assert.equal(await listening(page), 'false'); assert.equal(await recognitionCount(page), 1);
});

test('dictation continues after a browser time limit but not after long silence, an error or a stop', async t => {
  const { page } = await panel(t, [], { microphone: 'granted' });
  const prompt = page.locator('#prompt'), alert = page.locator('#error-text');
  await listen(page); await speak(page, 'phần một'); await endSpeech(page);
  assert.equal(await recognitionCount(page), 2); assert.equal(await listening(page), 'true');
  await speak(page, 'phần hai'); assert.equal(await prompt.inputValue(), 'Phần một phần hai');
  await page.evaluate(() => { window.recognitions[0].say('phiên cũ'); window.recognitions[0].end(); });
  assert.equal(await prompt.inputValue(), 'Phần một phần hai'); assert.equal(await listening(page), 'true');
  await endSpeech(page); assert.equal(await recognitionCount(page), 3);
  // A pause to think keeps the microphone on; a minute of silence turns it off.
  await endSpeech(page, 'no-speech'); await page.waitForFunction(() => window.recognitions.length === 4); assert.equal(await listening(page), 'true');
  await passMinute(page); await endSpeech(page, 'no-speech'); assert.equal(await recognitionCount(page), 4); assert.equal(await listening(page), 'false');
  assert.equal(await page.locator('#error').isVisible(), false); assert.equal(await prompt.inputValue(), 'Phần một phần hai');
  await listen(page); await speak(page, 'phần'); await endSpeech(page, 'network');
  assert.equal(await listening(page), 'true', 'a short network problem does not end dictation');
  await page.waitForFunction(() => window.recognitions.length === 6); await speak(page, 'ba');
  for (const count of [7, 8, 9]) { await endSpeech(page, 'network'); await page.waitForFunction(value => window.recognitions.length === value, count); }
  await endSpeech(page, 'network'); assert.equal(await listening(page), 'false'); assert.match(await alert.textContent(), /Google/); assert.equal(await prompt.inputValue(), 'Phần một phần hai phần ba');
  await listen(page); await endSpeech(page, 'not-allowed'); assert.match(await alert.textContent(), /quyền micro/);
  await listen(page); await passMinute(page); await endSpeech(page, 'no-speech'); assert.match(await page.locator('#activity-text').textContent(), /Chưa nghe thấy/);
  // A recognizer that never reports its end cannot keep the microphone on.
  await listen(page); await page.locator('#voice').click(); assert.equal(await listening(page), 'true');
  await speak(page, 'chữ cuối');
  await page.waitForFunction(() => document.querySelector('#voice').getAttribute('aria-pressed') === 'false');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
  assert.equal(await prompt.inputValue(), 'Phần một phần hai phần ba', 'also undoable when the end never arrives');
  assert.deepEqual(await page.evaluate(() => window.recognitions.at(-1).calls), ['start', 'stop', 'abort']);
});

test('dictation goes on while the assistant works, the bridge reconnects and an error is shown', async t => {
  const { page, requests, states, emit, disconnect } = await panel(t, messages(2), { microphone: 'granted' });
  const prompt = page.locator('#prompt'), state = states.get(alpha);
  await listen(page); await speak(page, 'câu tiếp theo');
  Object.assign(state, { busy: true, busySince: Date.now() });
  emit({ type: 'state', session: state }); emit({ type: 'delta', id: 'live', delta: 'Đang trả lời' }); emit({ type: 'error', message: 'Lỗi thử' });
  await page.locator('#error').waitFor();
  await speak(page, 'câu tiếp theo dài'); assert.equal(await prompt.inputValue(), 'Câu tiếp theo dài');
  await prompt.press('Enter'); assert.equal(requests.some(request => request.method === 'send'), false, 'nothing is sent during a turn');
  assert.equal(await listening(page), 'true');
  const binds = requests.filter(request => request.method === 'bind').length;
  disconnect(); await page.getByText('Mất kết nối với bridge').waitFor();
  await speak(page, 'câu tiếp theo dài hơn'); assert.equal(await listening(page), 'true');
  state.busy = false; await page.evaluate(() => document.querySelector('#start-bridge').click());
  await page.waitForFunction(() => document.querySelector('#bridge-status').textContent === 'Local' && document.querySelector('#working').hidden);
  assert.ok(requests.filter(request => request.method === 'bind').length > binds);
  await speak(page, 'câu tiếp theo dài hơn nữa'); assert.equal(await prompt.inputValue(), 'Câu tiếp theo dài hơn nữa');
  assert.equal(await recognitionCount(page), 1, 'one uninterrupted recognition');
  await prompt.press('Enter'); await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  assert.equal(requests.find(request => request.method === 'send').params.text, 'Câu tiếp theo dài hơn nữa'); assert.equal(await listening(page), 'false');
});

test('a status bar follows a turn from sending to the end and shows a lost connection', async t => {
  const { page, states, handlers, emit, disconnect } = await panel(t, messages(60));
  const bar = page.locator('#working'), label = page.locator('#working-label'), state = states.get(alpha);
  const shows = text => page.waitForFunction(value => !document.querySelector('#working').hidden && document.querySelector('#working-label').textContent === value, text);
  const update = change => { Object.assign(state, change); emit({ type: 'state', session: state }); };
  assert.equal(await bar.isVisible(), false);
  let accept; handlers.set('send', () => new Promise(resolve => { accept = resolve; }));
  await page.locator('#prompt').fill('Vẽ biểu đồ'); await page.locator('#prompt').press('Enter'); await shows('Đang gửi tin nhắn…');
  const work = { id: 'work', role: 'activity', text: '', revision: 1, status: 'running', startedAt: Date.now(),
    entries: [{ id: 'run', kind: 'notebook', label: 'Chạy cell', detail: 'run_code_cell', status: 'running' }] };
  update({ busy: true, busySince: Date.now() - 65_000, messages: [...state.messages, { id: 'ask', role: 'user', text: 'Vẽ biểu đồ' }] });
  accept({ result: {} }); await shows('Codex đang suy nghĩ…');
  assert.match(await page.locator('#working-time').textContent(), /^1 phút [5-9] giây$/, 'time counts from the start of the turn');
  assert.equal(await page.locator('#conversation').evaluate(box => box.scrollHeight - box.scrollTop - box.clientHeight < 2), true, 'the newest message stays in view');
  emit({ type: 'work', message: work }); await shows('Codex đang chạy cell…');
  await page.locator('#conversation').evaluate(box => { box.scrollTop = 0; }); assert.equal(await bar.isVisible(), true);
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  for (const width of [320, 390]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 700 }); await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#conversation').evaluate(box => { box.scrollTop = box.scrollHeight; });
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/working-${width}-${colorScheme}.png`, import.meta.url)) });
  }
  emit({ type: 'work', message: { ...work, revision: 2, entries: [{ ...work.entries[0], status: 'completed', durationMs: 10 }] } }); await shows('Codex đang suy nghĩ…');
  emit({ type: 'delta', id: 'answer', delta: 'Đã vẽ' }); await shows('Codex đang viết câu trả lời…');
  await page.waitForFunction(before => document.querySelector('#working-time').textContent !== before, await page.locator('#working-time').textContent());
  disconnect(); await shows('Mất kết nối với bridge · Đang nối lại…'); assert.equal(await bar.getAttribute('data-offline'), '');
  await page.evaluate(() => document.querySelector('#start-bridge').click());
  await page.waitForFunction(() => /^Codex đang/.test(document.querySelector('#working-label').textContent) && !document.querySelector('#working').hasAttribute('data-offline'));
  update({ busy: false, pendingTools: 1 }); await shows('Đang chờ công cụ notebook kết thúc…');
  update({ pendingTools: 0 }); await bar.waitFor({ state: 'hidden' });
  assert.equal(await label.isVisible(), false);
});

test('the microphone is requested in its own window and a pending request can be cancelled', async t => {
  const { page } = await panel(t, [], { microphone: 'prompt' });
  const button = page.locator('#voice');
  await button.click(); await page.waitForFunction(() => window.openedWindows.length === 1);
  assert.deepEqual(await page.evaluate(() => window.openedWindows[0]), { url: 'microphone.html', type: 'popup', width: 480, height: 460 });
  await button.click(); await page.waitForFunction(() => window.openedWindows.length === 2);
  assert.deepEqual(await page.evaluate(() => window.openedWindows[1]), { id: 1, focused: true });
  assert.equal(await recognitionCount(page), 0); assert.equal(await listening(page), 'false');
  await page.evaluate(() => { window.microphone.state = 'granted'; window.microphone.onchange(); });
  assert.match(await page.locator('#activity-text').textContent(), /Đã cho phép micro/); assert.equal(await recognitionCount(page), 0, 'a grant alone never turns the microphone on');
  await page.evaluate(() => { window.permissionDelay = new Promise(resolve => { window.allow = resolve; }); });
  await button.click(); await button.click(); await page.evaluate(async () => { window.allow(); await window.permissionDelay; await new Promise(resolve => setTimeout(resolve, 20)); });
  assert.equal(await recognitionCount(page), 0, 'a second click cancels a start that has not happened yet');
  await page.locator('#prompt').evaluate(box => { box.value = 'a'.repeat(59_995); box.setSelectionRange(59_995, 59_995); });
  await listen(page); await speak(page, 'rất nhiều chữ'); assert.equal((await page.locator('#prompt').inputValue()).length, 60_000);
});

test('the voice button is hidden without speech recognition and fits narrow light and dark panels', async t => {
  const { page: plain } = await panel(t, [], { microphone: null });
  assert.equal(await plain.locator('#voice').isVisible(), false);
  const { page: offline } = await panel(t, [], { microphone: 'granted', offline: true, autoStart: false });
  assert.equal(await offline.locator('#voice').isDisabled(), true, 'no chat is open yet');
  const { page } = await panel(t, messages(2), { microphone: 'granted' });
  await listen(page); await speak(page, 'đọc notebook và tóm tắt kết quả huấn luyện');
  for (const width of [320, 390]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 700 }); await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/voice-${width}-${colorScheme}.png`, import.meta.url)) });
  }
});

test('a lost notebook shows when and why, and can be connected from the notice', async t => {
  const { page, requests, states, handlers, emit } = await panel(t);
  const notice = page.locator('#notebook-notice'), state = states.get(alpha);
  const update = change => { Object.assign(state, change); emit({ type: 'state', session: state }); };
  assert.equal(await notice.isVisible(), false);
  const at = new Date(); at.setHours(2, 5, 0, 0);
  update({ connected: false, lastDisconnect: { reason: 'Sidebar đã đóng', at: at.getTime() } });
  await notice.waitFor();
  assert.match(await page.locator('#notebook-notice-text').textContent(), /ngắt lúc 02:05.*Sidebar đã đóng/);
  assert.equal(await page.locator('#notice-send').isVisible(), false);
  const yesterday = new Date(at); yesterday.setDate(at.getDate() - 1);
  update({ lastDisconnect: { reason: '<b>Sidebar</b>', at: yesterday.getTime() } });
  await page.waitForFunction(() => /<b>Sidebar<\/b>/.test(document.querySelector('#notebook-notice-text').textContent));
  assert.match(await page.locator('#notebook-notice-text').textContent(), new RegExp(`02:05.*0?${yesterday.getDate()}[/-]`));
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  handlers.set('connect', () => { update({ connected: true, lastDisconnect: null }); return { result: {} }; });
  await page.locator('#notice-connect').click();
  await notice.waitFor({ state: 'hidden' });
  assert.equal(requests.filter(item => item.method === 'connect').length, 1);
});

test('sending without a notebook asks first, keeps the draft, and asks again only after a new disconnect', async t => {
  const { page, requests, states, emit } = await panel(t);
  const notice = page.locator('#notebook-notice'), prompt = page.locator('#prompt'), state = states.get(alpha);
  const sent = () => requests.filter(item => item.method === 'send').map(item => item.params.text);
  const update = change => { Object.assign(state, change); emit({ type: 'state', session: state }); };
  const idle = () => page.waitForFunction(() => document.querySelector('#prompt').value === '' && document.querySelector('#working').hidden);
  update({ connected: false });
  await page.waitForFunction(() => document.querySelector('#notebook-state').textContent === 'Chưa kết nối');
  assert.equal(await notice.isVisible(), false, 'a notebook that was never connected stays quiet until sending');
  await prompt.fill('Chạy cell 1'); await prompt.press('Enter');
  await notice.waitFor();
  assert.match(await page.locator('#notebook-notice-text').textContent(), /chưa kết nối/i);
  assert.equal(await prompt.inputValue(), 'Chạy cell 1'); assert.deepEqual(sent(), []);
  for (const width of [320, 390]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 700 }); await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/notice-${width}-${colorScheme}.png`, import.meta.url)) });
  }
  await page.locator('#notice-send').click(); await idle();
  assert.deepEqual(sent(), ['Chạy cell 1']);
  await notice.waitFor({ state: 'hidden' });
  await prompt.fill('Tiếp'); await prompt.press('Enter'); await idle();
  assert.deepEqual(sent(), ['Chạy cell 1', 'Tiếp'], 'the same choice is not asked twice');

  update({ lastDisconnect: { reason: 'Tab Colab đã tải lại', at: Date.now() } }); await notice.waitFor();
  await prompt.fill('Lại'); await prompt.press('Enter');
  await page.locator('#notice-send').waitFor();
  assert.equal(sent().length, 2);
  update({ connected: true, lastDisconnect: null }); await notice.waitFor({ state: 'hidden' });
  assert.equal(await prompt.inputValue(), 'Lại');
  await prompt.press('Enter'); await idle();
  assert.equal(sent().at(-1), 'Lại');
});

test('a Claude chat with an answer can be opened in Claude desktop', async t => {
  const { page, requests, states, handlers, emit } = await panel(t, messages(2), { providers: true, providerList: ['codex', 'claude'], projectChats: true, claudeDesktop: true });
  const button = page.getByRole('button', { name: 'Mở chat trong Claude desktop' }), state = states.get(alpha);
  const update = change => { Object.assign(state, change); emit({ type: 'state', session: state }); };
  assert.equal(await button.isVisible(), false, 'a Codex chat has no Claude session');
  const copied = [{ id: 'q', role: 'user', text: 'Câu hỏi', imported: true }, { id: 'a', role: 'assistant', text: 'Trả lời', imported: true }];
  update({ provider: 'claude', projectDir: '/Users/person/Projects/a-long-project-name', messages: copied });
  await page.waitForFunction(() => !document.querySelector('#project-scope').hidden);
  assert.equal(await button.isVisible(), false, 'copied messages are not in a session of this chat yet');
  update({ messages: [...copied, { id: 'own', role: 'assistant', text: 'Của chat này' }],
    chatTabs: [{ id: 'main', title: 'Chat 1' }, { id: 'two', title: 'Chat 2' }, { id: 'three', title: 'Chat 3' }] });
  await button.waitFor();
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  for (const width of [320, 390]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 700 }); await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const box = await button.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: fileURLToPath(new URL(`../test-results/desktop-${width}-${colorScheme}.png`, import.meta.url)) });
  }
  let failure; handlers.set('claude/desktop', () => failure ? { error: { message: failure } } : { result: {} });
  await button.click();
  await page.waitForFunction(() => /Claude desktop/.test(document.querySelector('#activity-text').textContent));
  const { params } = requests.find(item => item.method === 'claude/desktop');
  assert.deepEqual([params.notebookKey, params.chatId, params.chatGeneration], [alpha, 'main', 0]);
  failure = 'Không mở được Claude desktop.'; await button.click();
  await page.waitForFunction(() => /Không mở được Claude desktop/.test(document.querySelector('#error-text').textContent));
  update({ busy: true });
  await page.waitForFunction(() => document.querySelector('#open-claude-desktop').disabled);
});

test('the Claude desktop button stays hidden when the bridge cannot open the app', async t => {
  const { page, states, emit } = await panel(t, messages(2), { providers: true, providerList: ['codex', 'claude'], projectChats: true });
  const state = Object.assign(states.get(alpha), { provider: 'claude', projectDir: '/tmp/project' });
  emit({ type: 'state', session: state });
  await page.waitForFunction(() => !document.querySelector('#project-scope').hidden);
  assert.equal(await page.locator('#open-claude-desktop').isVisible(), false);
});
