import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';

// Newline-delimited JSON RPC over child stdio. Protocol stdout is never logged.
export class JsonProcess extends EventEmitter {
  constructor(child, { timeout = 120_000 } = {}) {
    super();
    this.child = child;
    this.timeout = timeout;
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    createInterface({ input: child.stdout }).on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if ('id' in message && !message.method) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(Object.assign(new Error(message.error.message || JSON.stringify(message.error)), { code: message.error.code }));
        else pending.resolve(message.result);
      } else this.emit('message', message);
    });
    child.stderr.on('data', data => { this.stderr = (this.stderr + data).slice(-12_000); });
    child.stdin.on('error', error => this.fail(error));
    child.on('error', error => { this.closed = true; this.fail(error); });
    child.on('exit', (code, signal) => {
      this.closed = true;
      // stderr can quote configuration or credentials. Callers that know their process may read it from here.
      this.fail(Object.assign(new Error(`Process exited (${code ?? signal}).`), { code: 'PROCESS_EXITED' }));
      this.emit('exit', code);
    });
  }

  fail(error) {
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(error); }
    this.pending.clear();
  }

  write(message) {
    if (this.closed || !this.child.stdin.writable) throw new Error('Local process is not running. Reconnect the bridge.');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  // A null timeout waits until the reply arrives or the process ends.
  request(method, params = {}, timeout = this.timeout) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeout === null ? undefined : setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`Timed out: ${method}`), { code: 'RPC_TIMEOUT' }));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  notify(method, params = {}) { this.write({ method, params }); }
  reply(id, result) { this.write({ id, result }); }
  rejectRequest(id, message) { this.write({ id, error: { code: -32601, message } }); }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), 1500);
    timer.unref();
    this.child.once('exit', () => clearTimeout(timer));
    this.fail(Object.assign(new Error('Closed'), { code: 'CLOSED' }));
  }
}
