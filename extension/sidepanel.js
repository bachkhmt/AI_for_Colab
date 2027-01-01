import { BridgeClient } from './bridge-client.js';
import { renderMarkdown } from './render.js';
import { acceptedExtensions, attachmentKind, MAX_FILES, MAX_FILE_BYTES } from './attachment-formats.js';
import { CONNECTION_REQUEST_TIMEOUT_MS } from './connection-policy.js';
import { renderChatTabs } from './chat-tabs.js';
import { renderWorkLog, workDuration } from './work-log.js';
import { applyWorkDelta } from './work-delta.js';
import { BridgeLauncher } from './bridge-launcher.js';
import { VoiceInput } from './voice-input.js';
import { providerIconMarkup } from './provider-icons.js';

const $ = id => document.getElementById(id);
const panelTabId = Number(new URLSearchParams(location.search).get('tabId') ?? -1);
let client, session, notebook, bindSequence = 0, reconnectTimer, connecting = false;
let attachments = [];
let sending = false;
let bridgeOperation = null;
let models = [];
let modelsLoading = false, metadataSequence = 0, metadataConnection, metadataProvider, metadataPromise;
let pendingModel;
let pendingEffort;
let effortOptions = [];
const rendered = new Map();
const renderedWork = new WeakMap();
const streamingMessages = new WeakSet();
const drafts = new Map();
const activeChats = new Map();
let changingChat = false;
let projectLookup, choosingFolder = false, openingDesktop = false;
let sessionConnection;
const pendingRenders = new Set();
const workRefreshes = new Map();
let renderFrame, polling = false, sessionVersion = 0;
const config = window.COLAB_CODEX_CONFIG;
const launcher = new BridgeLauncher({ onChange: () => {
  $('auto-start-bridge').checked = launcher.enabled;
  if (launcher.paused) {
    clearTimeout(reconnectTimer);
    if (!client?.connected) activity('Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp');
  }
  updateControls();
} });

const voice = new VoiceInput({ prompt: $('prompt'), onChange: updateVoice, onEnd: ({ error: failure, silent }) => {
  if (failure) error(failure);
  else if (silent) activity('Chưa nghe thấy giọng nói · Bấm nút micro để thử lại');
} });
let voiceRequest, microphoneWindow;
let workingTimer, workingSince, lastDeltaAt = 0;
let lastHandoffKey = '', handoffDismissed = false;
// The lost connection the user was warned about, and the one they chose to send without.
let warnedConnection, acceptedConnection;

function identity(url) {
  try { const value = new URL(url); return value.origin === 'https://colab.research.google.com' && /^\/(drive|github|gist|notebooks)\/.+/.test(value.pathname) ? value.origin + value.pathname : null; } catch { return null; }
}
function error(message) { $('error-text').textContent = message; $('error').hidden = false; }
function activity(message) { $('activity-text').textContent = message; }
function provider() { return session?.provider || 'codex'; }
const providers = {
  codex: { name: 'Codex', account: 'ChatGPT', login: 'Chạy codex login trên máy bạn rồi kết nối lại.' },
  opencode: { name: 'OpenCode', account: 'OpenCode', login: 'Chạy opencode auth login trên máy bạn, rồi bấm Tải lại model.' },
  claude: { name: 'Claude', account: 'Claude', login: 'Chạy claude auth login trong Terminal trên máy bạn, rồi bấm Tải lại model.' },
  antigravity: { name: 'Antigravity', account: 'Antigravity', login: 'Đặt GEMINI_API_KEY (hoặc dùng Vertex AI) trên máy bạn, khởi động lại bridge rồi bấm Tải lại model.' },
};
const projectSources = { codex: { name: 'Codex', source: 'Codex app/CLI' }, claude: { name: 'Claude', source: 'Claude Code' } };
function providerName() { return (providers[provider()] || providers.codex).name; }
// Any provider can continue any other's chat, through the history the bridge keeps for both.
function handoffTargets() {
  const supported = client?.handoffProviders || [];
  return supported.includes(provider()) ? supported.filter(name => (name !== provider() || client.supportsCompactChat) && providers[name] && client.providers.includes(name)) : [];
}
function draftKey(key = notebook?.key, chatId = session?.chatId || 'main') { return key + '\n' + chatId; }
function chatScope() { return { chatId: session?.chatId, chatGeneration: session?.chatGeneration }; }
function requestChat(method, params = {}, timeout) { return client.request(method, { ...params, ...chatScope() }, timeout); }

function saveDraft(key) {
  endVoice();
  drafts.set(key, { text: $('prompt').value, attachments, model: pendingModel, effort: pendingEffort,
    start: $('prompt').selectionStart, end: $('prompt').selectionEnd });
}

// Switching provider or opening a project in a blank chat replaces that chat, so its draft moves along.
function moveReplacedDraft(next) {
  const oldId = session.chatId || 'main', has = (tabs, id) => tabs?.some(tab => tab.id === id);
  if (!next.chatTabs || has(next.chatTabs, oldId) || has(next.hiddenChatTabs, oldId) || has(session.chatTabs, next.chatId)) return;
  const from = draftKey(next.key, oldId), draft = drafts.get(from);
  drafts.delete(from);
  if (!draft?.text && !draft?.attachments.length) return;
  drafts.set(draftKey(next.key, next.chatId), (next.provider || 'codex') === provider() ? draft : { ...draft, model: undefined, effort: undefined });
}

function restoreDraft(key) {
  endVoice();
  const draft = drafts.get(key);
  $('prompt').value = draft?.text || '';
  $('prompt').setSelectionRange(draft?.start || 0, draft?.end || 0);
  attachments = draft?.attachments || [];
  pendingModel = draft?.model;
  pendingEffort = draft?.effort;
  renderAttachments();
}

function scheduleMessageRender(id) {
  pendingRenders.add(id);
  if (renderFrame !== undefined) return;
  const key = notebook?.key;
  const chatId = session?.chatId;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = undefined;
    const ids = [...pendingRenders];
    pendingRenders.clear();
    if (session?.key !== key || notebook?.key !== key || session?.chatId !== chatId) return;
    updateWorking();
    const conversation = $('conversation');
    const nearBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 90;
    for (const messageId of ids) {
      const message = session.messages.find(item => item.id === messageId);
      if (message) renderMessage(message);
    }
    if (nearBottom) conversation.scrollTop = conversation.scrollHeight;
  });
}

function updateWork(message) {
  sessionVersion++;
  const index = session.messages.findIndex(item => item.id === message.id);
  if (index < 0) session.messages.push(message);
  else if ((session.messages[index].revision ?? 0) <= (message.revision ?? 0)) session.messages[index] = message;
  if (session.messages.length > 300) {
    const removed = session.messages.splice(0, session.messages.length - 300);
    for (const item of removed) { rendered.get(item.id)?.remove(); rendered.delete(item.id); }
  }
  scheduleMessageRender(message.id);
  $('welcome').hidden = true;
}

async function receiveWorkDelta(event, connection) {
  if (!session || (event.threadId && event.threadId !== session.threadId)) return;
  const pending = workRefreshes.get(event.groupId);
  if (pending?.valid()) {
    if (pending.events.length === 100) { pending.events.shift(); pending.overflow = true; }
    pending.events.push(event);
    return;
  }
  if (pending) workRefreshes.delete(event.groupId);
  const apply = delta => {
    const result = applyWorkDelta(session.messages.find(item => item.id === delta.groupId), delta);
    if (result.message) updateWork(result.message);
    return result.needsSnapshot;
  };
  if (!apply(event)) return;
  const key = session.key, threadId = session.threadId, sequence = bindSequence, scope = chatScope();
  const valid = () => client === connection && session?.key === key && session.threadId === threadId && bindSequence === sequence &&
    session.chatId === scope.chatId && session.chatGeneration === scope.chatGeneration;
  const refresh = { events: [event], overflow: false, valid };
  workRefreshes.set(event.groupId, refresh);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await connection.request('work/snapshot', { groupId: event.groupId, ...scope }, 12000);
      if (!valid()) return;
      updateWork(snapshot.message);
      const events = refresh.events.splice(0);
      let missing = refresh.overflow; refresh.overflow = false;
      for (const delta of events) missing = apply(delta) || missing;
      if (!missing) return;
    }
    // Recover the full bound state on a new connection; never replay a tool call.
    if (valid()) connection.socket?.close(1013, 'Refresh activity state');
  } catch {
    if (valid()) connection.socket?.close(1013, 'Refresh activity state');
  } finally {
    if (workRefreshes.get(event.groupId) === refresh) workRefreshes.delete(event.groupId);
  }
}
function renderEffort() {
  const slider = $('effort');
  const current = effortOptions[Number(slider.value)];
  const label = current?.label || '';
  const modelName = $('model').selectedOptions[0].textContent;
  $('model-provider-icon').innerHTML = providerIconMarkup(provider());
  $('model-name').textContent = provider() === 'codex' ? modelName : providerName() + ' · ' + modelName;
  $('effort-name').textContent = label;
  $('effort-name').hidden = !current;
  $('effort-heading').textContent = label || 'Model';
  $('model-toggle').title = current ? modelName + ' · ' + label : modelName;
  slider.setAttribute('aria-valuetext', label);
  slider.title = current?.description || label;
  const progress = effortOptions.length > 1 ? Number(slider.value) / (effortOptions.length - 1) : 0;
  $('effort-scale').style.setProperty('--effort-fill', `calc(${progress * 100}% + ${12 - progress * 24}px)`);
}

function updateEffortPicker() {
  const slider = $('effort');
  const model = models.find(entry => entry.value === $('model').value);
  // Without a known default, the first step sends no effort and leaves the choice to the provider.
  const efforts = model?.efforts || [];
  effortOptions = (efforts.length && !model.defaultEffort ? [{ reasoningEffort: null }, ...efforts] : efforts).map(option => ({
    ...option,
    label: option.reasoningEffort === null ? 'Mặc định' : option.reasoningEffort === 'xhigh' ? 'Extra High' :
      option.reasoningEffort.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()),
  }));
  const saved = pendingEffort?.model === model?.value ? pendingEffort?.value :
    model?.value === session?.model ? session?.effort : undefined;
  const savedIndex = effortOptions.findIndex(option => option.reasoningEffort === (saved ?? null));
  const defaultIndex = effortOptions.findIndex(option => option.reasoningEffort === (model?.defaultEffort ?? null));
  slider.max = Math.max(0, effortOptions.length - 1);
  slider.value = savedIndex < 0 ? Math.max(0, defaultIndex) : savedIndex;
  slider.disabled = effortOptions.length < 2;
  $('effort-scale').hidden = effortOptions.length < 2;
  $('effort-reset').hidden = defaultIndex < 0 || effortOptions.length < 2;
  $('effort-marks').replaceChildren(...effortOptions.map(() => document.createElement('span')));
  renderEffort();
}

function updateModelPicker() {
  const picker = $('model');
  const defaultModel = models.find(model => model.isDefault) || models[0];
  const selected = pendingModel ?? (session?.model || defaultModel?.value || '');
  const options = models.map(model => new Option(model.label, model.value));
  if (!models.some(model => model.value === selected)) {
    options.unshift(new Option(selected || 'Model mặc định', selected));
  }
  picker.replaceChildren(...options);
  picker.value = selected;
  picker.title = picker.selectedOptions[0].textContent;
  updateEffortPicker();
}

function accountLabel(selected, account) {
  const plan = account.plan ? account.plan[0].toUpperCase() + account.plan.slice(1) : '';
  if (selected === 'codex') return account.loggedIn ? 'ChatGPT' + (plan ? ' · ' + plan : '') : 'Chưa đăng nhập';
  return `${providers[selected].account} · ${account.loggedIn ? plan || 'Đã kết nối' : 'Chưa đăng nhập'}`;
}

async function loadProviderMetadata(connection = client, { force = false } = {}) {
  if (!connection?.connected) return;
  const selected = provider();
  if (!force && metadataConnection === connection && metadataProvider === selected) return metadataPromise;
  metadataConnection = connection; metadataProvider = selected;
  const sequence = ++metadataSequence;
  modelsLoading = true; models = []; updateModelPicker(); updateControls();
  $('provider-status').textContent = 'Đang tải model…';
  $('account-status').textContent = providerName();
  const params = connection.supportsProviders ? { provider: selected } : {};
  metadataPromise = (async () => {
    const [accountResult, modelsResult] = await Promise.allSettled([connection.request('account', params), connection.request('models', params)]);
    if (sequence !== metadataSequence) return;
    if (client !== connection || provider() !== selected) {
      // The notebook went away while loading. Load again when a chat is shown.
      modelsLoading = false; metadataConnection = undefined; updateControls(); return;
    }
    if (accountResult.status === 'fulfilled') {
      const account = accountResult.value;
      $('account-status').textContent = accountLabel(selected, account);
      if (!account.loggedIn) error(providers[selected].login);
    } else error(accountResult.reason.message);
    if (modelsResult.status === 'fulfilled') {
      models = modelsResult.value.map(model => ({
        value: model.model || model.id, label: model.displayName || model.model || model.id,
        isDefault: model.isDefault, defaultEffort: model.defaultReasoningEffort,
        efforts: (model.supportedReasoningEfforts || []).filter(item => item.reasoningEffort),
      })).filter(model => model.value);
      $('provider-status').textContent = models.length ? `${models.length} model` : 'Chưa có model';
      if (!models.length && selected !== 'codex') error(`Chưa có model ${providers[selected].name} khả dụng. ${providers[selected].login}`);
    } else { $('provider-status').textContent = 'Không tải được model'; error(modelsResult.reason.message); }
    modelsLoading = false; updateModelPicker(); updateControls();
  })();
  return metadataPromise;
}

function bridgeStatus(online) {
  $('bridge-status').classList.toggle('online', online);
  $('bridge-status').lastChild.textContent = online ? 'Local' : 'Offline';
  updateControls();
}
function isReady() {
  return client?.connected && !launcher.paused && !bridgeOperation && !changingChat && notebook && session?.key === notebook.key;
}

function updateSendButton() {
  const button = $('send');
  const disabled = Boolean(!isReady() || sending || modelsLoading || (provider() !== 'codex' && !models.length) ||
    session?.busy || session?.pendingTools || (!attachments.length && !$('prompt').value.trim()));
  if (button.disabled !== disabled) button.disabled = disabled;
  if ($('notice-send').disabled !== disabled) $('notice-send').disabled = disabled;
}

function updateVoice() {
  const listening = voice.active;
  $('voice').setAttribute('aria-pressed', String(listening));
  $('voice').title = listening ? 'Dừng nghe (Esc)' : 'Đọc tin nhắn bằng tiếng Việt · Chrome gửi âm thanh tới Google để đổi thành chữ';
  $('voice-status').hidden = !listening;
  updateSendButton();
}

// Ends dictation, also when it is still waiting for the permission check.
function endVoice() { voiceRequest = undefined; voice.finish(); }

async function openMicrophoneWindow() {
  // A separate window keeps the Colab tab, and this panel with its notebook connection, in view.
  if (microphoneWindow !== undefined && await chrome.windows.update(microphoneWindow, { focused: true }).then(() => true, () => false)) return;
  microphoneWindow = (await chrome.windows.create({ url: 'microphone.html', type: 'popup', width: 480, height: 460 })).id;
}

async function toggleVoice() {
  if (voice.active) { $('prompt').focus(); voice.stop(); return; }
  if (voiceRequest) { voiceRequest = undefined; return; }
  const request = voiceRequest = {};
  $('error').hidden = true;
  const permission = await navigator.permissions.query({ name: 'microphone' }).catch(() => null);
  if (voiceRequest !== request) return;
  voiceRequest = undefined;
  if (!permission || permission.state === 'granted') { voice.start(); return; }
  permission.onchange = () => {
    if (permission.state !== 'granted') return;
    permission.onchange = null;
    activity('Đã cho phép micro · Bấm nút micro để nói');
  };
  activity('Cho phép micro trong cửa sổ vừa mở, rồi bấm lại nút micro');
  try { await openMicrophoneWindow(); } catch (err) { error(err.message); }
}

// The step that runs now, from the newest turn only.
function runningStep() {
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index];
    if (message.role === 'user') return;
    const entry = message.role === 'activity' && message.status === 'running' && message.entries?.findLast(item => item.status === 'running');
    if (entry) return entry.label.startsWith('Công cụ') ? 'dùng ' + entry.label.toLowerCase() : entry.label.charAt(0).toLowerCase() + entry.label.slice(1);
  }
}

function workingLabel() {
  if (session?.busy || session?.pendingTools) {
    if (!client?.connected) return launcher.paused || bridgeOperation === 'stopping' ? '' : 'Mất kết nối với bridge · Đang nối lại…';
    if (!session.busy) return 'Đang chờ công cụ notebook kết thúc…';
    const step = runningStep(), last = session.messages.at(-1);
    return providerName() + ' đang ' + (step || (last?.role === 'assistant' && Date.now() - lastDeltaAt < 3000 ? 'viết câu trả lời' : 'suy nghĩ')) + '…';
  }
  return sending ? 'Đang gửi tin nhắn…' : connecting ? 'Đang kết nối notebook…' : '';
}

// Always visible above the message box while something runs, also when the chat is scrolled up.
function updateWorking() {
  clearTimeout(workingTimer);
  const bar = $('working'), label = workingLabel();
  if (bar.hidden !== !label) {
    const conversation = $('conversation');
    const nearBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 90;
    bar.hidden = !label;
    if (nearBottom) conversation.scrollTop = conversation.scrollHeight;
  }
  if (!label) { workingSince = undefined; return; }
  workingSince ??= Date.now();
  if ($('working-label').textContent !== label) { $('working-label').textContent = label; $('working-label').title = label; }
  bar.toggleAttribute('data-offline', Boolean(session?.busy || session?.pendingTools) && !client?.connected);
  // The bridge knows when the turn began, also after the sidebar was reopened.
  $('working-time').textContent = workDuration(Math.floor((Date.now() - ((session?.busy && session.busySince) || workingSince)) / 1000) * 1000);
  workingTimer = setTimeout(updateWorking, 1000);
}

// A new disconnect is a new connection state, so an earlier "send anyway" no longer covers it.
function lostConnection() {
  return session && !session.connected ? `${session.key}:${session.lastDisconnect?.at ?? ''}` : null;
}
function disconnectTime(at) {
  const time = new Date(at), today = time.toDateString() === new Date().toDateString();
  return time.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) + (today ? '' : ` ngày ${time.getDate()}/${time.getMonth() + 1}`);
}
function updateNotebookNotice(ready) {
  const lost = lostConnection(), warned = lost !== null && warnedConnection === lost, last = session?.lastDisconnect;
  if (session?.connected) warnedConnection = acceptedConnection = undefined;
  const hidden = !client?.connected || lost === null || connecting || acceptedConnection === lost || !(warned || last);
  $('notebook-notice').hidden = hidden;
  if (hidden) return;
  const text = (last ? `Notebook đã ngắt lúc ${disconnectTime(last.at)}: ${last.reason}.` : 'Notebook chưa kết nối.') +
    (warned ? ' Tin nhắn chưa được gửi vì trợ lý sẽ không đọc hay chạy được cell.' : '');
  if ($('notebook-notice-text').textContent !== text) $('notebook-notice-text').textContent = text;
  $('notice-connect').disabled = !ready || session.busy || session.pendingTools;
  $('notice-send').hidden = !warned;
}

function updateControls() {
  const ready = isReady();
  updateNotebookNotice(ready);
  updateWorking();
  updateSendButton();
  $('send').hidden = !!session?.busy;
  $('stop').hidden = !session?.busy;
  $('connect-notebook').disabled = !ready || connecting || session?.busy || session?.pendingTools;
  const blankActive = Boolean(session) && !session.messages?.length && !session.threadId && !session.handoff;
  $('new-chat').disabled = !ready || sending || connecting || session?.busy || session?.pendingTools || !client?.supportsChatTabs || blankActive;
  $('new-chat').title = client?.connected && !client.supportsChatTabs ? 'Khởi động lại bridge để dùng nhiều tab chat'
    : blankActive ? 'Tab hiện tại đang trống' : 'Mở tab chat mới';
  updateProjectControls(ready);
  renderChatTabs($('chat-tabs'), client?.supportsChatTabs ? session : null, {
    disabled: !ready || sending || connecting || session?.busy || session?.pendingTools,
    onSelect: id => { if (id !== session?.chatId) changeChat('chat/select', id); },
    onClose: client?.supportsChatClose ? closeChat : undefined,
  });
  // Copied messages belong to another chat; this one has a Claude session after its own first answer.
  $('open-claude-desktop').hidden = !client?.supportsClaudeDesktop || provider() !== 'claude' || !session?.threadId ||
    !session.messages?.some(message => message.role === 'assistant' && !message.imported);
  $('open-claude-desktop').disabled = !ready || openingDesktop || sending || connecting || session?.busy || session?.pendingTools;
  $('provider-status-icon').innerHTML = providerIconMarkup(provider());
  const targets = session && !blankActive ? handoffTargets() : [];
  $('handoff-toggle').hidden = !targets.length;
  $('handoff-toggle').disabled = !ready || sending || connecting || session?.busy || session?.pendingTools;
  if (!targets.length) showHandoffPanel(false);
  for (const button of $('handoff-targets').children) {
    const target = button.dataset.handoff, compact = target === provider();
    button.hidden = !targets.includes(target);
    button.querySelector('.provider-icon').innerHTML = providerIconMarkup(compact ? 'compact' : target);
    button.querySelector('.handoff-btn-label').textContent = compact ? 'Chat gọn' : providers[target].name;
    button.setAttribute('aria-label', compact ? 'Tiếp tục trong chat gọn' : 'Tiếp tục bằng ' + providers[target].name);
    button.title = compact ? 'Mở chat mới chỉ mang theo bản tóm gọn. Dùng trước khi đổi model để đỡ tốn token' : '';
    button.style.order = compact ? 1 : 0;
    button.disabled = !ready || sending || connecting || session?.busy || session?.pendingTools;
  }
  const handoffKey = session?.handoff ? `${session.chatId}:${session.handoff.sourceProvider}:${session.handoff.pageCount}:${session.handoff.incomplete}` : '';
  if (handoffKey !== lastHandoffKey) { lastHandoffKey = handoffKey; handoffDismissed = false; }
  const showHandoffInfo = Boolean(session?.handoff && !handoffDismissed);
  $('handoff-banner').hidden = !showHandoffInfo;
  $('handoff-info').hidden = !showHandoffInfo;
  if (session?.handoff) {
    $('handoff-info').textContent = (session.handoff.sourceProvider === provider() ? 'Chat gọn từ chat trước'
      : 'Đã chép lịch sử từ ' + (providers[session.handoff.sourceProvider]?.name || session.handoff.sourceProvider)) +
      '. Bản tóm gọn sẽ được gửi tới ' + providerName() + ' khi bạn gửi tin nhắn.' +
      (session.handoff.incomplete ? ' Một phần lịch sử cũ có thể thiếu.' : '');
  }
  $('attach').disabled = sending;
  // Opening a chat restores its draft, which would replace words dictated before that.
  $('voice').disabled = !session;
  for (const button of document.querySelectorAll('[data-provider]')) {
    button.setAttribute('aria-pressed', String(button.dataset.provider === provider()));
    button.disabled = !ready || !client?.supportsProviders || !client.providers.includes(button.dataset.provider) || sending || connecting || session?.busy || session?.pendingTools;
  }
  $('provider-help').textContent = client?.connected && !(client.supportsProviders && client.providers.includes('claude')) ? 'Khởi động lại bridge bằng bản mới để dùng đủ nhà cung cấp.'
    : 'Chuyển nhà cung cấp sẽ mở tab riêng nếu chat đã có nội dung.';
  $('reload-models').disabled = !ready || modelsLoading || sending || session?.busy;
  $('model').disabled = modelsLoading || sending || session?.busy || (provider() !== 'codex' && !models.length);
  $('prompt').setAttribute('aria-label', `Tin nhắn cho ${providerName()}`);
  $('allow-execution').disabled = !ready;
  $('activity').classList.toggle('busy', !!session?.busy || connecting);
  $('start-bridge').disabled = Boolean(client?.connected || bridgeOperation);
  $('start-bridge').hidden = Boolean(client?.connected);
  $('reconnect').hidden = !client?.connected;
  $('stop-bridge').disabled = !client?.connected || !client.supportsControl || Boolean(bridgeOperation || changingChat || session?.busy || session?.pendingTools || connecting || sending);
  $('reconnect').disabled = Boolean(bridgeOperation);
  $('start-bridge').textContent = bridgeOperation === 'starting' ? 'Đang khởi động…' : 'Khởi động bridge';
  $('stop-bridge').textContent = bridgeOperation === 'stopping' ? 'Đang dừng…' : 'Dừng bridge';
  $('stop-bridge').title = client?.connected && !client.supportsControl ? 'Khởi động lại bridge bằng bản mới để dùng nút này'
    : session?.busy || connecting || sending ? 'Chờ tác vụ hiện tại hoàn tất trước khi dừng bridge' : 'Dừng bridge cho mọi sidebar trên máy này';
}

// The bridge opens projects with the current provider when it can, otherwise with Codex.
function projectProvider() { return client?.projectProviders?.includes(provider()) ? provider() : 'codex'; }

function updateProjectControls(ready = isReady()) {
  const { name, source } = projectSources[projectProvider()];
  const label = `Chat ${name} theo thư mục dự án`;
  $('project-toggle').title = label; $('project-toggle').setAttribute('aria-label', label);
  $('project-help').textContent = `Đang dùng ${name}${projectProvider() === provider() ? '' : ` (${providerName()} chưa hỗ trợ thư mục dự án)`}. Mở chat từ ${source} sẽ chép các tin nhắn gần đây sang chat mới; chat gốc giữ nguyên.`;
  $('project-toggle').hidden = !client?.supportsProjectChats;
  const disabled = !ready || sending || connecting || session?.busy || session?.pendingTools;
  $('project-toggle').disabled = disabled;
  $('project-path').disabled = disabled;
  $('project-browse').hidden = !client?.supportsFolderDialog;
  $('project-browse').disabled = disabled || choosingFolder;
  $('project-source').disabled = disabled;
  $('project-open').disabled = disabled || !$('project-path').value.trim();
}

function projectStatus(text = '') {
  $('project-status').textContent = text;
  $('project-status').hidden = !text;
}

function clearProjectLookup() {
  projectLookup = undefined;
  clearTimeout(projectListTimer);
  $('project-source').replaceChildren(new Option('Chat mới trong dự án', ''));
  projectStatus();
}

function showHandoffPanel(open) {
  $('handoff-panel').hidden = !open;
  $('handoff-toggle').setAttribute('aria-expanded', String(open));
  if (open) { showProjectPanel(false); showSettingsPanel(false); }
}

function showSettingsPanel(open) {
  $('settings').hidden = !open;
  $('settings-toggle').setAttribute('aria-expanded', String(open));
  if (open) { showHandoffPanel(false); showProjectPanel(false); }
}

function showProjectPanel(open) {
  $('project-panel').hidden = !open;
  $('project-toggle').setAttribute('aria-expanded', String(open));
  if (open) { showHandoffPanel(false); showSettingsPanel(false); }
  if (!open) clearProjectLookup();
}

function fileChip(file) {
  const chip = document.createElement('li');
  chip.className = 'attachment-chip';
  const name = document.createElement('span');
  name.textContent = file.name;
  name.title = file.name;
  chip.append(name);
  return chip;
}

function renderAttachments() {
  const list = $('attachments');
  list.hidden = attachments.length === 0;
  list.replaceChildren(...attachments.map((file, index) => {
    const chip = fileChip(file);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Gỡ ' + file.name);
    remove.addEventListener('click', () => {
      attachments.splice(index, 1);
      renderAttachments();
      (list.querySelectorAll('button')[index] || $('attach')).focus();
    });
    chip.append(remove);
    return chip;
  }));
  updateControls();
}

function addFiles(files) {
  if (sending || !files.length) return;
  $('error').hidden = true;
  const rejected = [];
  let total = attachments.reduce((sum, file) => sum + file.size, 0);
  for (const file of files) {
    if (attachments.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) continue;
    if (!attachmentKind(file.name) || !file.size) {
      rejected.push(file.name + (file.size ? ' có định dạng chưa được hỗ trợ.' : ' là file rỗng.'));
      continue;
    }
    if (attachments.length >= MAX_FILES || total + file.size > MAX_FILE_BYTES) {
      rejected.push('Tối đa 5 file và tổng dung lượng 10 MB cho mỗi tin nhắn.');
      break;
    }
    attachments.push(file);
    total += file.size;
  }
  renderAttachments();
  if (rejected.length) error(rejected.join(' '));
}

function encodeFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, base64: reader.result.split(',', 2)[1] });
    reader.onerror = () => reject(new Error('Không đọc được ' + file.name + '.'));
    reader.readAsDataURL(file);
  });
}

function renderMessage(message) {
  let container = rendered.get(message.id);
  if (!container) {
    container = document.createElement('article');
    container.className = 'message ' + (message.role === 'activity' ? 'work' : message.role);
    $('messages').append(container);
    rendered.set(message.id, container);
    if (message.role === 'activity') {
      renderWorkLog(container, message);
      renderedWork.set(container, message.revision ?? message);
      return;
    }
    container.setAttribute('aria-label', message.role === 'user' ? 'Tin nhắn của bạn' : 'Phản hồi của trợ lý');
    const failure = document.createElement('div');
    failure.className = 'message-error';
    failure.textContent = 'Gửi lỗi';
    failure.setAttribute('role', 'status');
    failure.hidden = true;
    const body = document.createElement('div'); body.className = 'message-body';
    container.append(failure);
    if (message.attachments?.length) {
      const list = document.createElement('ul');
      list.className = 'attachment-list message-files';
      list.setAttribute('aria-label', 'File đã gửi');
      list.append(...message.attachments.map(fileChip));
      container.append(list);
    }
    container.append(body);
  }
  if (message.role === 'activity') {
    const signature = message.revision ?? message;
    if (renderedWork.get(container) !== signature) {
      renderWorkLog(container, message);
      renderedWork.set(container, signature);
    }
    return;
  }
  container.classList.toggle('failed', !!message.failed);
  container.querySelector('.message-error').hidden = !message.failed;
  renderMarkdown(container.querySelector('.message-body'), message.text, { streaming: streamingMessages.has(message) });
}

function renderSession(next, { prepend = false } = {}) {
  const sameNotebook = session?.key === next.key;
  if (sessionConnection === client && sameNotebook && next.chatGeneration !== undefined && next.chatGeneration < (session.chatGeneration || 0)) return;
  sessionConnection = client;
  sessionVersion++;
  const same = sameNotebook && (session.chatId || 'main') === (next.chatId || 'main');
  if (sameNotebook && !same) {
    saveDraft(draftKey());
    moveReplacedDraft(next);
    restoreDraft(draftKey(next.key, next.chatId));
    workRefreshes.clear();
  }
  if (next.chatId) activeChats.set(next.key, next.chatId);
  const providerChanged = provider() !== (next.provider || 'codex');
  if (providerChanged && same) { pendingModel = undefined; pendingEffort = undefined; }
  const modelChanged = providerChanged || session?.model !== next.model || session?.effort !== next.effort;
  const reset = same && session.threadId && next.threadId === null;
  if (same && !next.messages) next = { ...session, ...next };
  else if (same && !reset && !prepend && next.messages.length) {
    const overlap = session.messages.findIndex(message => message.id === next.messages[0].id);
    if (overlap > 0) next = { ...next, messages: [...session.messages.slice(0, overlap), ...next.messages].slice(-300), hasMore: session.hasMore };
  }
  const messagesChanged = !same || next.messages !== session.messages;
  const conversation = $('conversation');
  const nearBottom = messagesChanged && same && !prepend &&
    conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 90;
  if (!same) {
    showProjectPanel(false);
    showHandoffPanel(false);
    $('project-path').value = next.projectDir || '';
    if (!sameNotebook && next.chatId) restoreDraft(draftKey(next.key, next.chatId));
    if (renderFrame !== undefined) cancelAnimationFrame(renderFrame);
    renderFrame = undefined; pendingRenders.clear();
    rendered.clear(); $('messages').replaceChildren();
  }
  session = next;
  $('project-scope').hidden = !next.projectDir;
  $('project-current').textContent = next.projectDir || '';
  $('project-current').title = next.projectDir || '';
  if (next.chatId) { $('conversation').setAttribute('role', 'tabpanel'); $('conversation').setAttribute('aria-labelledby', 'chat-tab-' + next.chatId); }
  if (pendingModel === next.model) pendingModel = undefined;
  if (pendingEffort?.model === next.model && (pendingEffort?.value ?? null) === (next.effort ?? null)) pendingEffort = undefined;
  if (messagesChanged) {
    const ids = new Set(next.messages.map(message => message.id));
    for (const [id, element] of rendered) if (!ids.has(id)) { element.remove(); rendered.delete(id); }
    let previous;
    for (const message of next.messages) {
      renderMessage(message);
      const node = rendered.get(message.id);
      const expected = previous ? previous.nextSibling : $('messages').firstChild;
      if (node !== expected) $('messages').insertBefore(node, expected);
      previous = node;
    }
    $('load-history').hidden = !next.hasMore;
    $('welcome').hidden = next.messages.length > 0;
  }
  $('notebook-title').textContent = next.title.replace(/ - Colab$/, '');
  $('notebook-state').textContent = next.connected ? 'Đã kết nối' : 'Chưa kết nối';
  $('notebook-dot').classList.toggle('online', next.connected);
  const connectLabel = next.connected ? 'Kết nối lại' : 'Kết nối notebook';
  $('connect-notebook-label').textContent = connectLabel;
  $('connect-notebook').dataset.connected = String(Boolean(next.connected));
  $('connect-notebook').setAttribute('aria-label', connectLabel);
  $('connect-notebook').title = next.connected
    ? 'Kết nối lại MCP với Colab'
    : 'Kết nối MCP để đọc và sửa notebook, kể cả khi runtime đang tắt. Colab có thể tải lại notebook.';
  $('allow-execution').checked = next.allowExecution;
  if (!same || modelChanged) updateModelPicker();
  loadProviderMetadata();
  updateControls();
  if (messagesChanged) {
    if (!next.messages.length) conversation.scrollTop = 0;
    else if (!prepend && (!same || nearBottom)) conversation.scrollTop = conversation.scrollHeight;
  }
}

async function bindPanelTab() {
  const sequence = ++bindSequence;
  const tab = panelTabId >= 0 ? await chrome.tabs.get(panelTabId).catch(() => null) : null;
  if (sequence !== bindSequence) return;
  const key = identity(tab?.url);
  const previousKey = notebook?.key;
  if (previousKey && previousKey !== key) {
    saveDraft(draftKey(previousKey));
  }
  if (previousKey !== key) {
    showProjectPanel(false);
    showHandoffPanel(false);
    $('project-path').value = '';
    $('project-scope').hidden = true;
    $('project-current').textContent = '';
    $('project-current').title = '';
    if (renderFrame !== undefined) cancelAnimationFrame(renderFrame);
    renderFrame = undefined;
    pendingRenders.clear();
    restoreDraft(draftKey(key, activeChats.get(key) || 'main'));
  }
  if (!key) {
    if (client?.connected && notebook) client.request('unbind').catch(() => {});
    notebook = null; session = null; rendered.clear(); $('messages').replaceChildren(); $('welcome').hidden = false;
    $('load-history').hidden = true;
    $('chat-tabs').hidden = true;
    updateModelPicker();
    $('notebook-title').textContent = 'Mở một notebook Colab'; $('notebook-state').textContent = 'Chọn notebook để bắt đầu'; $('notebook-dot').classList.remove('online');
    $('connect-notebook').dataset.connected = 'false'; $('connect-notebook-label').textContent = 'Kết nối notebook'; $('connect-notebook').setAttribute('aria-label', 'Kết nối notebook');
    updateControls(); return;
  }
  notebook = { key, url: tab.url, title: tab.title || 'Colab notebook' };
  $('notebook-title').textContent = notebook.title.replace(/ - Colab$/, '');
  if (previousKey !== key) {
    session = null;
    updateModelPicker();
  }
  updateControls();
  if (client?.connected) {
    try {
      const next = await client.request('bind', { url: notebook.url, title: notebook.title });
      if (sequence !== bindSequence) return;
      renderSession(next); activity(next.busy ? providerName() + ' đang làm việc…' : 'Sẵn sàng');
    } catch (err) { if (sequence === bindSequence) error(err.message); }
  }
}

async function openColabConnection(event) {
  if (!notebook || event.key !== notebook.key) return;
  const target = new URL(event.url);
  if (identity(target.href) !== notebook.key || !new URLSearchParams(target.hash.slice(1)).has('mcpProxyToken')) throw new Error('Kết nối notebook không hợp lệ.');
  const tab = await chrome.tabs.get(panelTabId);
  if (identity(tab.url) !== event.key || notebook?.key !== event.key) throw new Error('Tab đã đổi notebook. Bấm Kết nối notebook lại.');
  await chrome.tabs.update(panelTabId, { url: target.href, autoDiscardable: false });
  activity('Chấp nhận yêu cầu kết nối MCP trong Colab nếu xuất hiện…');
}

async function connectBridge({ autoStart = true, manual = false } = {}) {
  clearTimeout(reconnectTimer);
  if (manual) await launcher.setPaused(false);
  if (launcher.paused) { bridgeStatus(false); activity('Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp'); return; }
  workRefreshes.clear();
  client?.close();
  if (!config?.token) { error('Chưa thiết lập bridge. Chạy npm run setup trong thư mục dự án rồi tải lại extension.'); bridgeStatus(false); return; }
  const current = new BridgeClient(config); client = current;
  let initializing = true;
  current.addEventListener('disconnected', event => {
    if (client !== current) return;
    bridgeStatus(false);
    if (launcher.paused || bridgeOperation === 'stopping') { activity('Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp'); return; }
    if (initializing) return;
    activity(event.detail.code === 1008 ? 'Pairing key không hợp lệ. Chạy setup và tải lại extension.' : 'Bridge chưa chạy · Mở Thiết lập để khởi động');
    if (event.detail.code !== 1008) reconnectTimer = setTimeout(() => connectBridge(), 5000);
  });
  current.addEventListener('event', async ({ detail: event }) => {
    if (client !== current) return;
    if (event.type === 'bridge/stopping') {
      if (event.reason === 'user') await launcher.setPaused(true);
      clearTimeout(reconnectTimer); current.close(); bridgeStatus(false);
      activity(event.reason === 'idle' ? 'Bridge đã dừng khi không sử dụng' : 'Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp');
      if (!launcher.paused) {
        activity(event.reason === 'restart' ? 'Bridge đang khởi động lại…' : 'Đang kết nối lại bridge…');
        reconnectTimer = setTimeout(() => connectBridge(), 1000);
      }
      return;
    }
    if (event.key !== notebook?.key) return;
    if (event.type !== 'state' && event.chatId !== undefined &&
        (event.chatId !== session?.chatId || event.chatGeneration !== session?.chatGeneration)) return;
    if (event.type === 'state') renderSession(event.session);
    else if (event.type === 'work') {
      if (!session || event.message?.role !== 'activity' || (event.threadId && event.threadId !== session.threadId)) return;
      updateWork(event.message);
    }
    else if (event.type === 'workDelta') {
      await receiveWorkDelta(event, current);
    }
    else if (event.type === 'delta') {
      if (!session) return;
      sessionVersion++;
      let message = session.messages.find(item => item.id === event.id);
      if (!message) { message = { id: event.id, role: 'assistant', text: '' }; session.messages.push(message); }
      streamingMessages.add(message);
      message.text += event.delta; lastDeltaAt = Date.now();
      if (session.messages.length > 300) {
        const removed = session.messages.splice(0, session.messages.length - 300);
        for (const item of removed) { rendered.get(item.id)?.remove(); rendered.delete(item.id); }
      }
      scheduleMessageRender(message.id);
      $('welcome').hidden = true;
    } else if (event.type === 'activity') activity(event.message);
    else if (event.type === 'error') error(event.message);
    else if (event.type === 'colab/open') { try { await openColabConnection(event); } catch (err) { error(err.message); } }
  });
  try {
    bridgeOperation = 'starting'; updateControls();
    try { await current.connect(); }
    catch (firstError) {
      if (client !== current || launcher.paused || firstError.code === 1008) throw firstError;
      if (!manual && (!autoStart || !launcher.enabled)) throw firstError;
      activity('Đang khởi động bridge trên máy bạn…');
      const result = await launcher.start({ manual });
      if (result.skipped || client !== current || launcher.paused) return;
      await current.connect();
    }
    initializing = false;
    if (client !== current || launcher.paused) { current.close(); return; }
    bridgeOperation = null;
    bridgeStatus(true); $('error').hidden = true;
    activity('Sẵn sàng');
    $('bridge-help').textContent = !current.supportsControl ? 'Bridge đang dùng bản cũ. Dừng bridge trong cửa sổ đã mở rồi khởi động lại bằng bản mới.'
      : current.managed ? 'Bridge tự mở sẽ dừng sau 2 phút khi không còn sidebar và tác vụ. Chat được lưu trên máy này.'
        : 'Bridge đang chạy thủ công. Chat được lưu trên máy này, riêng cho từng notebook.';
    await bindPanelTab();
    await loadProviderMetadata(current);
  } catch (err) {
    if (client !== current) return;
    bridgeStatus(false);
    if (launcher.paused) { activity('Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp'); return; }
    activity(err.message);
    if ((autoStart && launcher.enabled) || manual) error(err.message);
    if (err.code !== 1008) reconnectTimer = setTimeout(() => connectBridge(), 5000);
  } finally { if (client === current) { bridgeOperation = null; updateControls(); } }
}

$('chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('send').disabled) return;
  endVoice();
  const lost = lostConnection();
  if (lost !== null && acceptedConnection !== lost) { warnedConnection = lost; updateControls(); return; }
  const prompt = $('prompt');
  const draft = prompt.value;
  const key = notebook.key;
  const connection = client;
  const files = attachments;
  const model = $('model').value;
  const scope = chatScope();
  const cacheKey = draftKey(key);
  const chosenEffort = effortOptions[Number($('effort').value)]?.reasoningEffort;
  // null clears an earlier choice; it is only needed when there is one.
  const effort = chosenEffort === null && !session.effort ? undefined : chosenEffort;
  if (files.length && !connection.supportsAttachments) {
    error('Khởi động lại bridge (npm run restart:bridge; Windows: Start Codex Sidebar.cmd) để gửi file đính kèm.');
    return;
  }
  sending = true;
  $('error').hidden = true;
  prompt.value = '';
  attachments = [];
  drafts.delete(cacheKey);
  renderAttachments();
  updateControls();
  prompt.focus();
  activity(files.length ? 'Đang gửi file…' : providerName() + ' đang làm việc…');
  try {
    const encoded = files.length ? await Promise.all(files.map(encodeFile)) : [];
    if (notebook?.key !== key || client !== connection || session?.chatId !== scope.chatId || session?.chatGeneration !== scope.chatGeneration) throw new Error('Kết nối hoặc tab chat đã thay đổi. Hãy gửi lại tin nhắn.');
    await connection.request('send', { text: draft.trim(), model, effort, ...(connection.supportsProviders ? { provider: provider() } : {}), notebookKey: key, attachments: encoded, ...scope });
  } catch (err) {
    if (notebook?.key !== key || session?.chatId !== scope.chatId) {
      const saved = drafts.get(cacheKey);
      if (!saved?.text && !saved?.attachments.length) drafts.set(cacheKey, { text: draft, attachments: files });
      return;
    }
    error(err.message);
    if (!prompt.value) prompt.value = draft;
    attachments = files;
  } finally {
    sending = false;
    renderAttachments();
    updateControls();
  }
});
$('prompt').addEventListener('input', updateSendButton);
$('voice').hidden = !voice.supported;
$('voice').addEventListener('click', toggleVoice);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !voice.active) return;
  event.preventDefault();
  voice.stop();
});
// The microphone never stays on behind a hidden sidebar.
document.addEventListener('visibilitychange', () => { if (document.hidden) endVoice(); });
window.addEventListener('pagehide', endVoice);
for (const button of document.querySelectorAll('[data-provider]')) {
  const iconSlot = button.querySelector('.provider-icon');
  if (iconSlot) iconSlot.innerHTML = providerIconMarkup(button.dataset.provider);
  button.addEventListener('click', async () => {
    const selected = button.dataset.provider;
    if (selected === provider() || changingChat) return;
    changingChat = true; updateControls(); $('error').hidden = true;
    const connection = client, key = notebook?.key;
    try {
      const next = await requestChat('provider/select', { provider: selected });
      if (client !== connection || notebook?.key !== key) return;
      renderSession(next);
      loadProviderMetadata(connection);
    } catch (err) { error(err.message); }
    finally { changingChat = false; updateControls(); }
  });
}
$('reload-models').addEventListener('click', () => { $('error').hidden = true; loadProviderMetadata(client, { force: true }); });
$('model').addEventListener('change', event => {
  const picker = event.currentTarget;
  pendingModel = picker.value;
  pendingEffort = undefined;
  picker.title = picker.selectedOptions[0].textContent;
  updateEffortPicker();
});
function selectEffort() {
  const current = effortOptions[Number($('effort').value)];
  if (!current) return;
  pendingEffort = { model: $('model').value, value: current.reasoningEffort };
  renderEffort();
}
$('effort').addEventListener('input', selectEffort);
$('effort-reset').addEventListener('click', () => {
  const model = models.find(entry => entry.value === $('model').value);
  const index = effortOptions.findIndex(option => option.reasoningEffort === (model?.defaultEffort ?? null));
  if (index < 0) return;
  $('effort').value = index;
  selectEffort();
});
function setModelSettingsOpen(open) {
  $('model-settings').hidden = !open;
  $('model-toggle').setAttribute('aria-expanded', String(open));
}
$('model-toggle').addEventListener('click', () => setModelSettingsOpen($('model-settings').hidden));
$('provider-badge').addEventListener('click', () => setModelSettingsOpen($('model-settings').hidden));
function dismissModelSettings(event) {
  if (!$('model-settings').hidden && !$('model-settings').contains(event.target) &&
      !$('model-toggle').contains(event.target) && !$('provider-badge').contains(event.target)) setModelSettingsOpen(false);
}
document.addEventListener('pointerdown', dismissModelSettings);
document.addEventListener('focusin', dismissModelSettings);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('model-settings').hidden) return;
  event.preventDefault();
  setModelSettingsOpen(false);
  $('model-toggle').focus();
});
$('file-picker').accept = acceptedExtensions.map(extension => '.' + extension).join(',');
$('attach').addEventListener('click', () => $('file-picker').click());
$('file-picker').addEventListener('change', event => {
  addFiles(event.target.files);
  event.target.value = '';
  $('prompt').focus();
});
$('prompt').addEventListener('paste', event => {
  if (event.clipboardData?.files.length) addFiles(event.clipboardData.files);
});
$('chat-form').addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
$('chat-form').addEventListener('drop', event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  addFiles(event.dataTransfer.files);
  $('prompt').focus();
});
$('prompt').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!$('send').disabled) $('chat-form').requestSubmit(); } });
$('load-history').addEventListener('click', async () => {
  const key = notebook?.key;
  const threadId = session?.threadId;
  const scope = chatScope(), before = session?.messages[0]?.id;
  const connection = client;
  const button = $('load-history');
  button.disabled = true;
  try {
    const result = await requestChat('history', { before });
    if (notebook?.key !== key || client !== connection || session?.threadId !== threadId ||
        session.chatId !== scope.chatId || session.chatGeneration !== scope.chatGeneration || session.messages[0]?.id !== before || result.key !== key || result.threadId !== threadId) return;
    const conversation = $('conversation');
    const height = conversation.scrollHeight;
    const top = conversation.scrollTop;
    const ids = new Set(session.messages.map(message => message.id));
    renderSession({ ...session, messages: [...result.messages.filter(message => !ids.has(message.id)), ...session.messages],
      hasMore: result.hasMore }, { prepend: true });
    conversation.scrollTop = top + conversation.scrollHeight - height;
  } catch (err) { if (notebook?.key === key && client === connection) error(err.message); }
  finally { button.disabled = false; }
});
$('connect-notebook').addEventListener('click', async () => {
  connecting = true; updateControls(); $('error').hidden = true;
  activity('Đang chuẩn bị kết nối notebook…');
  try { await requestChat('connect', {}, CONNECTION_REQUEST_TIMEOUT_MS); } catch (err) { error(err.message); }
  finally { connecting = false; updateControls(); }
});
$('notice-connect').addEventListener('click', () => $('connect-notebook').click());
$('notice-send').addEventListener('click', () => { acceptedConnection = lostConnection(); updateControls(); $('chat-form').requestSubmit(); });
$('stop').addEventListener('click', async () => { try { await requestChat('interrupt'); } catch (err) { error(err.message); } });
async function changeChat(method, targetChatId, params = {}) {
  const connection = client, key = notebook?.key;
  const restoreFocus = $('chat-tabs').contains(document.activeElement);
  changingChat = true; updateControls();
  try {
    const next = await requestChat(method, { targetChatId, ...params });
    if (client !== connection || notebook?.key !== key) return;
    renderSession(next); activity('Sẵn sàng');
    return next;
  } catch (err) { if (client === connection && notebook?.key === key) error(err.message); }
  finally {
    changingChat = false; updateControls();
    if (restoreFocus && client === connection && notebook?.key === key && document.activeElement === document.body) {
      $('chat-tabs').querySelector('[aria-selected="true"]')?.focus();
    }
  }
}
$('new-chat').addEventListener('click', () => changeChat('chat/new'));
async function handoffChat(target) {
  showHandoffPanel(false);
  endVoice();
  const notebookKey = notebook?.key;
  const text = $('prompt').value, files = [...attachments];
  $('error').hidden = true;
  const next = await changeChat('chat/handoff', undefined, { provider: target, notebookKey });
  if (!next || session?.chatId !== next.chatId || notebook?.key !== notebookKey) return;
  if (!$('prompt').value) {
    $('prompt').value = text || 'Tiếp tục công việc đang dở dựa trên lịch sử và tiến độ đã chuyển. Kiểm tra trạng thái notebook hiện tại trước khi thực hiện lại bất kỳ thao tác nào.';
    attachments = files;
    renderAttachments();
  }
  activity('Đã chuẩn bị ngữ cảnh · Gửi tin nhắn để tiếp tục');
  $('prompt').focus(); updateControls();
}
for (const [target, { name }] of Object.entries(providers)) {
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', className: 'secondary handoff-option', hidden: true });
  button.dataset.handoff = target;
  const icon = document.createElement('span');
  icon.className = 'provider-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = providerIconMarkup(target);
  const label = document.createElement('span');
  label.className = 'handoff-btn-label';
  label.textContent = name;
  button.append(icon, label);
  button.addEventListener('click', () => handoffChat(target));
  $('handoff-targets').append(button);
}
async function closeChat(id) {
  const tab = session?.chatTabs.find(item => item.id === id);
  if (!tab) return;
  const activeBlank = id === session.chatId && !session.messages.length && !session.threadId && !session.handoff;
  if (!activeBlank && !confirm(`Ẩn "${tab.title}" khỏi sidebar? Lịch sử trên máy vẫn được giữ.`)) return;
  await changeChat('chat/close', id);
}
$('handoff-toggle').addEventListener('click', () => {
  const open = $('handoff-panel').hidden;
  showHandoffPanel(open);
});
$('dismiss-handoff').addEventListener('click', () => {
  handoffDismissed = true;
  $('handoff-banner').hidden = true;
  $('handoff-info').hidden = true;
});
function dismissHandoffPopover(event) {
  if (!$('handoff-panel').hidden && !$('handoff-panel').contains(event.target) &&
      !$('handoff-toggle').contains(event.target)) showHandoffPanel(false);
}
document.addEventListener('pointerdown', dismissHandoffPopover);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('handoff-panel').hidden) return;
  event.preventDefault();
  showHandoffPanel(false);
  $('handoff-toggle').focus();
});
$('open-claude-desktop').addEventListener('click', async () => {
  const connection = client, key = notebook?.key;
  openingDesktop = true; updateControls();
  try {
    $('error').hidden = true;
    await requestChat('claude/desktop', { notebookKey: key }, 40_000);
    // The app does not report back, so this says what was done, not that the chat is showing.
    if (client === connection && notebook?.key === key) activity('Đã chuyển sang Claude desktop. Việc cần notebook thì nhắn ở đây.');
  } catch (err) { if (client === connection && notebook?.key === key) error(err.message); }
  finally { openingDesktop = false; updateControls(); }
});
$('project-scope').addEventListener('click', () => {
  if ($('project-toggle').hidden || $('project-toggle').disabled) return;
  $('project-toggle').click();
});
$('project-toggle').addEventListener('click', () => {
  const open = $('project-panel').hidden;
  showProjectPanel(open);
  updateProjectControls();
  if (open) { $('project-path').focus(); if ($('project-path').value.trim()) listProjectChats(); }
});
let projectListTimer;
$('project-path').addEventListener('input', () => {
  clearProjectLookup();
  updateProjectControls();
  const trimmed = $('project-path').value.trim();
  if (!trimmed.startsWith('/') && !trimmed.startsWith('~/') && !/^[A-Za-z]:[\\/]/.test(trimmed)) return;
  projectListTimer = setTimeout(listProjectChats, 400);
});
$('project-browse').addEventListener('click', async () => {
  const connection = client, key = notebook?.key, chatId = session?.chatId;
  const shown = () => notebook?.key === key && session?.chatId === chatId && !$('project-panel').hidden;
  clearProjectLookup(); choosingFolder = true; updateProjectControls();
  projectStatus('Chọn thư mục trong cửa sổ vừa mở…');
  let directory, failure;
  // The bridge closes an unattended dialog after 5 minutes.
  try { ({ directory } = await connection.request('folder/choose', { directory: $('project-path').value }, 310_000)); }
  catch (err) { failure = err.message; }
  choosingFolder = false; updateProjectControls();
  if (!shown()) return;
  if (client !== connection) { projectStatus(); return; }
  projectStatus(failure);
  if (directory) $('project-path').value = directory;
  updateProjectControls();
  if (!failure && $('project-path').value.trim()) listProjectChats();
});
async function listProjectChats() {
  if (!isReady() || changingChat) return;
  const connection = client, lookup = projectLookup = {};
  const { name } = projectSources[projectProvider()];
  projectStatus(`Đang tìm chat ${name}…`);
  updateProjectControls();
  try {
    const { projectDir, chats } = await requestChat('project/list', { notebookKey: notebook.key, directory: $('project-path').value });
    if (lookup !== projectLookup || connection !== client) return;
    if (document.activeElement !== $('project-path')) $('project-path').value = projectDir;
    const selected = $('project-source').value;
    $('project-source').replaceChildren(new Option('Chat mới trong dự án', ''));
    for (const chat of chats) {
      // Notes come first: the end of a long title is cut off in the list.
      const note = chat.hidden ? 'Đã ẩn · ' : chat.tabId ? `Đang mở ở ${chat.tabTitle} · ` : '';
      const option = new Option(note + chat.title, chat.id);
      option.toggleAttribute('data-other-account', Boolean(chat.otherAccount && !chat.tabId));
      option.toggleAttribute('data-existing-tab', Boolean(chat.tabId));
      $('project-source').add(option);
    }
    if (chats.some(chat => chat.id === selected)) $('project-source').value = selected;
    projectStatus(chats.length ? `Tìm thấy ${chats.length} chat ${name}. Chọn trong danh sách ở trên.` : `Chưa tìm thấy chat ${name} trong thư mục này.`);
  } catch (err) {
    if (lookup === projectLookup && connection === client) projectStatus(err.message);
  } finally {
    if (lookup === projectLookup) projectLookup = undefined;
    updateProjectControls();
  }
}
$('project-source').addEventListener('change', event => {
  projectStatus(event.target.selectedOptions[0].hasAttribute('data-other-account')
    ? 'Chat này thuộc tài khoản Codex khác. Khi mở và nhắn tiếp, nội dung chép sang sẽ được gửi bằng tài khoản hiện tại.' : '');
});
async function openProjectChat() {
  if (!isReady() || changingChat) return;
  const notebookKey = notebook.key;
  const directory = $('project-path').value;
  const sourceThreadId = $('project-source').value || undefined;
  const { name } = projectSources[projectProvider()];
  const copying = sourceThreadId && !$('project-source').selectedOptions[0].hasAttribute('data-existing-tab');
  $('error').hidden = true;
  projectStatus(sourceThreadId ? 'Đang mở chat…' : 'Đang tạo chat dự án…');
  const next = await changeChat('project/open', undefined, { notebookKey, directory, ...(sourceThreadId ? { sourceThreadId } : {}) });
  if (next) {
    if (copying && next.messages?.some(message => message.imported)) activity(`Đã chép ${next.messages.length} tin nhắn gần đây từ chat ${name}.`);
    $('prompt').focus();
  } else if (notebook?.key === notebookKey) projectStatus();
}
$('project-panel').addEventListener('submit', event => { event.preventDefault(); openProjectChat(); });
$('allow-execution').addEventListener('change', async () => { try { await requestChat('execution', { enabled: $('allow-execution').checked }); } catch (err) { $('allow-execution').checked = !!session?.allowExecution; error(err.message); } });
$('settings-toggle').addEventListener('click', () => {
  showSettingsPanel($('settings').hidden);
});
$('reconnect').addEventListener('click', () => connectBridge({ manual: true }));
$('start-bridge').addEventListener('click', () => connectBridge({ manual: true }));
$('auto-start-bridge').addEventListener('change', async event => {
  try {
    await launcher.setEnabled(event.target.checked);
    if (event.target.checked) {
      await launcher.setPaused(false);
      if (!client?.connected && !bridgeOperation) await connectBridge();
    }
  }
  catch (err) { event.target.checked = launcher.enabled; error(err.message); }
});
$('stop-bridge').addEventListener('click', async () => {
  const connection = client;
  if (!connection?.connected || !connection.supportsControl || bridgeOperation) return;
  const previousPause = launcher.paused;
  bridgeOperation = 'stopping'; clearTimeout(reconnectTimer); updateControls();
  try {
    await launcher.setPaused(true);
    await connection.request('bridge/stop', {}, 10000);
    connection.close(); bridgeStatus(false);
    activity('Bridge đã dừng · Bấm Khởi động bridge để dùng tiếp');
  } catch (err) { await launcher.setPaused(previousPause); error(err.message); }
  finally { bridgeOperation = null; updateControls(); }
});
$('copy-install').addEventListener('click', async () => {
  try {
    const id = chrome.runtime.id;
    if (!/^[a-p]{32}$/.test(id || '')) throw new Error('Mở sidebar từ tiện ích đã cài trong Chrome để chép lệnh.');
    const platform = await chrome.runtime.getPlatformInfo();
    const npm = platform.os === 'win' ? 'npm.cmd' : 'npm';
    await navigator.clipboard.writeText(npm + ' run install:autostart -- --extension-id ' + id);
    $('copy-install').textContent = 'Đã chép lệnh';
  } catch (err) { error(err.message); }
});
$('colab-permissions').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://settings/content/siteDetails?site=https%3A%2F%2Fcolab.research.google.com' }));
$('dismiss-error').addEventListener('click', () => { $('error').hidden = true; });
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => {
    endVoice();
    const prompt = $('prompt');
    prompt.focus();
    prompt.select();
    // Insert as a browser edit so Ctrl+Z can bring back the previous draft.
    if (!document.execCommand('insertText', false, button.dataset.prompt)) {
      prompt.setRangeText(button.dataset.prompt, 0, prompt.value.length, 'end');
      updateSendButton();
    }
  });
}
chrome.tabs.onUpdated.addListener((tabId, change) => { if (tabId === panelTabId && (change.url || change.title || change.status === 'complete')) return bindPanelTab(); });
chrome.tabs.onRemoved.addListener(tabId => { if (tabId === panelTabId) return bindPanelTab(); });
setInterval(async () => {
  if (!client?.connected || !session || session.busy || connecting || changingChat || polling || document.hidden) return;
  const connection = client;
  const version = sessionVersion;
  const sequence = bindSequence;
  polling = true;
  try {
    const next = await requestChat('status', {}, 12_000);
    if (client === connection && next.key === notebook?.key && sessionVersion === version && bindSequence === sequence) renderSession(next);
  } catch { /* Next status or reconnect will recover. */ }
  finally { polling = false; }
}, 15_000);
launcher.load().then(() => connectBridge({ autoStart: true })).catch(err => error(err.message));
