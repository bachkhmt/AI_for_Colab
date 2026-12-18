import { spawn } from 'node:child_process';
import { readFile, open, stat, rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { acquireProcessLock } from './process-lock.mjs';
import { probeBridge, bridgeRequest } from './bridge-control.mjs';
import { macosEnvironment } from './executables.mjs';

export class NativeLauncher {
  constructor(root, { stateDir = path.join(root, '.state'), timeoutMs = 15_000, spawnBridge } = {}) {
    this.root = root; this.stateDir = stateDir; this.timeoutMs = timeoutMs;
    this.spawnBridge = spawnBridge || (() => this.launch());
  }
  async config() {
    const config = JSON.parse(await readFile(path.join(this.stateDir, 'config.json'), 'utf8'));
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 || typeof config.token !== 'string' || !config.token) throw new Error('Cấu hình bridge không hợp lệ. Chạy npm run setup (Windows: npm.cmd run setup).');
    return config;
  }
  async launch() {
    const logPath = path.join(this.stateDir, 'bridge.log');
    if ((await stat(logPath).catch(() => null))?.size > 1024 * 1024) await rename(logPath, logPath + '.previous');
    const log = await open(logPath, 'a', 0o600);
    try {
      const child = spawn(process.execPath, [path.join(this.root, 'bridge/server.mjs')], {
        cwd: this.root, windowsHide: true, detached: true, stdio: ['ignore', log.fd, log.fd],
        env: { ...(process.platform === 'darwin' ? macosEnvironment() : process.env), COLAB_CODEX_STATE_DIR: this.stateDir, COLAB_CODEX_AUTOSTART: '1' },
      });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    } finally { await log.close(); }
  }
  async execute(action) {
    const config = await this.config();
    let current = await probeBridge(config, this.root);
    if (action === 'status') return { running: Boolean(current && !current.stopping), ...current };
    if (action === 'restart') {
      if (current && !current.stopping) await bridgeRequest(config, 'bridge/stop', { reason: 'restart' }, { timeoutMs: 5000 });
      return this.execute('start');
    }
    if (action === 'stop') {
      if (!current) return { stopped: true };
      return bridgeRequest(config, 'bridge/stop', {}, { timeoutMs: 5000 });
    }
    if (action !== 'start') throw new Error('Invalid native action');
    if (current && !current.stopping) return { running: true, reused: true, ...current };
    const deadline = Date.now() + this.timeoutMs;
    let lock;
    while (!lock && Date.now() < deadline) {
      lock = await acquireProcessLock(path.join(this.stateDir, 'bridge-launch.lock'));
      if (!lock) {
        await delay(150); current = await probeBridge(config, this.root);
        if (current && !current.stopping) return { running: true, reused: true, ...current };
      }
    }
    if (!lock) throw new Error('Bridge đang khởi động. Thử kết nối lại sau.');
    try {
      let reserved = false;
      while (Date.now() < deadline) {
        current = await probeBridge(config, this.root);
        if (current && !current.stopping) return { running: true, reused: true, ...current };
        if (!current) {
          const reservation = await acquireProcessLock(path.join(this.stateDir, 'bridge.lock'));
          if (reservation) { await reservation.release(); reserved = true; break; }
        }
        await delay(150);
      }
      if (!reserved) throw new Error('Bridge cũ chưa dừng xong. Thử khởi động lại sau.');
      await this.spawnBridge();
      while (Date.now() < deadline) {
        current = await probeBridge(config, this.root);
        if (current && !current.stopping) return { running: true, reused: false, ...current };
        await delay(150);
      }
      throw new Error('Không khởi động được bridge trong thời gian chờ. Xem .state/bridge.log.');
    } finally { await lock.release(); }
  }
}
