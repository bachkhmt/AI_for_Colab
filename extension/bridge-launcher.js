const HOST = 'com.bachkhmt.colab_codex_sidebar';
const INSTALL_HINT = 'Chưa dùng được bộ tự khởi động. Trên macOS chạy npm run install:autostart; Windows chạy Install Bridge Autostart.cmd. Sau đó Reload tiện ích. Có thể chạy bridge thủ công bằng npm start.';

export class BridgeLauncher {
  constructor({ runtime = globalThis.chrome?.runtime, storage = globalThis.chrome?.storage, onChange = () => {} } = {}) {
    this.runtime = runtime; this.storage = storage; this.onChange = onChange;
    this.enabled = true; this.paused = false;
  }
  async load() {
    const [local, session] = await Promise.all([
      this.storage?.local?.get('autoStartBridge') || {}, this.storage?.session?.get(['bridgeStopped', 'bridgeStopSource']) || {},
    ]);
    this.enabled = local.autoStartBridge !== false;
    // Older versions also persisted maintenance shutdowns as user stops. Only
    // retain a pause with an explicit user-intent marker after this migration.
    this.paused = session.bridgeStopped === true && session.bridgeStopSource === 'sidebar';
    if (session.bridgeStopped === true && !this.paused) await this.setPaused(false);
    this.listener = (changes, area) => {
      if (area === 'local' && changes.autoStartBridge) this.enabled = changes.autoStartBridge.newValue !== false;
      if (area === 'session' && changes.bridgeStopped) this.paused = changes.bridgeStopped.newValue === true;
      this.onChange();
    };
    this.storage?.onChanged?.addListener(this.listener);
    this.onChange();
  }
  async setEnabled(value) {
    await this.storage?.local?.set({ autoStartBridge: Boolean(value) });
    this.enabled = Boolean(value); this.onChange();
  }
  async setPaused(value) {
    await this.storage?.session?.set({ bridgeStopped: Boolean(value), bridgeStopSource: value ? 'sidebar' : null });
    this.paused = Boolean(value); this.onChange();
  }
  async start({ manual = false } = {}) {
    if (manual) await this.setPaused(false);
    if (!manual && (!this.enabled || this.paused)) return { skipped: true };
    if (this.starting) return this.starting;
    this.starting = (async () => {
      if (!this.runtime?.sendNativeMessage) throw new Error(INSTALL_HINT);
      let timer;
      try {
        const result = await Promise.race([
          this.runtime.sendNativeMessage(HOST, { action: 'start' }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Bộ tự khởi động chưa phản hồi. Thử kết nối lại.')), 20_000); }),
        ]);
        if (!result?.ok) throw new Error(result?.error || INSTALL_HINT);
        return result;
      } catch (error) {
        if (/native messaging host not found|host.*forbidden|not found|access.*forbidden|native host has exited/i.test(error.message)) throw new Error(INSTALL_HINT);
        throw error;
      } finally { clearTimeout(timer); }
    })().finally(() => { this.starting = null; });
    return this.starting;
  }
  close() { if (this.listener) this.storage?.onChanged?.removeListener(this.listener); }
}
