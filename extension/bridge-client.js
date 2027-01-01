// Lets the bridge recognize this open panel when its socket drops and reconnects.
const panelId = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');

export class BridgeClient extends EventTarget {
  constructor({ port, token }) { super(); this.port = port; this.token = token; this.pending = new Map(); this.nextId = 1; }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  async connect() {
    this.close();
    const socket = new WebSocket(`ws://127.0.0.1:${this.port}/bridge`);
    this.socket = socket;
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.event) { this.emit('event', message.event); return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    });
    socket.addEventListener('close', event => {
      if (this.socket !== socket) return;
      this.connected = false;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(Object.assign(new Error(event.code === 1008 ? 'Pairing key không hợp lệ. Chạy setup và tải lại tiện ích.' : 'Bridge đã ngắt kết nối.'), { code: event.code }));
      }
      this.pending.clear();
      this.emit('disconnected', { reason: event.reason, code: event.code });
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error('Không kết nối được bridge trên máy bạn.')); }, 4000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Chạy npm start tại thư mục dự án (Windows: mở Start Codex Sidebar.cmd) rồi thử lại.')); }, { once: true });
    });
    const capabilities = await this.request('auth', { token: this.token, capabilities: { workDelta: true, chatTabs: true, panelId } }, 5000);
    this.supportsAttachments = capabilities?.attachments === true;
    this.supportsControl = capabilities?.bridgeControl === true;
    this.supportsChatTabs = capabilities?.chatTabs === true;
    this.supportsProjectChats = capabilities?.projectChats === 2;
    // Older bridges open every project with Codex.
    this.projectProviders = capabilities?.projectProviders || ['codex'];
    this.supportsFolderDialog = capabilities?.folderDialog === true;
    this.supportsClaudeDesktop = capabilities?.claudeDesktop === true;
    this.supportsChatClose = capabilities?.chatClose === true;
    // An older bridge only transfers between these two.
    this.supportsCompactChat = capabilities?.compactChat === true;
    this.handoffProviders = capabilities?.handoffProviders ?? (capabilities?.providerHandoff === true ? ['codex', 'claude'] : []);
    this.supportsProviders = capabilities?.providers === true;
    // Bridges older than the Claude provider do not send a list.
    this.providers = capabilities?.providerList || ['codex', 'opencode'];
    this.managed = capabilities?.managed === true;
    this.connected = true;
  }
  request(method, params = {}, timeout = 150_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.socket?.readyState !== WebSocket.OPEN) { reject(new Error('Bridge chưa kết nối.')); return; }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Chờ phản hồi quá lâu. Kiểm tra bridge và kết nối notebook.')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.connected = false;
    if (this.socket) { const old = this.socket; this.socket = null; old.close(); }
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Kết nối đã được thay thế.')); }
    this.pending.clear();
  }
}
