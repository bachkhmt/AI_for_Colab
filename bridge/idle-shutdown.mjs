export class IdleShutdown {
  constructor({ idleMs = 120_000, now = Date.now, clients, busy, stop }) {
    this.idleMs = idleMs; this.now = now; this.clients = clients; this.busy = busy; this.stop = stop;
    this.lastUsed = now();
    this.timer = setInterval(() => this.check(), Math.min(idleMs, 1000)).unref();
  }
  check() {
    if (this.stopped) return;
    if (this.clients() || this.busy()) { this.lastUsed = this.now(); return; }
    if (this.now() - this.lastUsed >= this.idleMs) {
      this.stopped = true; this.close(); this.stop();
    }
  }
  close() { clearInterval(this.timer); }
}
