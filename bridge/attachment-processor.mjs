import { Worker } from 'node:worker_threads';
import { attachmentInput } from './attachments.mjs';
import { MAX_FILES, MAX_FILE_BYTES } from '../extension/attachment-formats.js';

export class AttachmentProcessor {
  constructor({ maxQueued = 4, timeoutMs = 30_000, idleMs = 30_000,
    workerFactory = () => new Worker(new URL('./attachment-worker.mjs', import.meta.url)) } = {}) {
    this.maxQueued = maxQueued; this.timeoutMs = timeoutMs; this.idleMs = idleMs;
    this.workerFactory = workerFactory; this.queue = []; this.nextId = 0;
  }
  process(files, { signal } = {}) {
    if (this.closed) return Promise.reject(new Error('Bộ đọc file đã đóng (closed).'));
    if (signal?.aborted) return Promise.reject(new Error('Đã hủy đọc file.'));
    if (files.length > MAX_FILES || files.reduce((sum, file) => sum + file.bytes.length, 0) > MAX_FILE_BYTES) {
      return Promise.reject(new Error('File vượt giới hạn 5 file / 10 MB.'));
    }
    const heavy = files.some(file => ['pdf', 'docx', 'zip'].includes(file.kind) || file.bytes.length >= 256 * 1024);
    if (!heavy) return attachmentInput(files);
    if (this.active && this.queue.length >= this.maxQueued) return Promise.reject(new Error('Hàng đợi đọc file đã đầy. Thử lại sau.'));
    return new Promise((resolve, reject) => {
      const job = { id: ++this.nextId, files, resolve, reject, signal };
      job.abort = () => {
        if (this.active === job) { this.dropWorker(); this.settle(job, new Error('Đã hủy đọc file.')); }
        else {
          this.queue = this.queue.filter(item => item !== job);
          this.settle(job, new Error('Đã hủy đọc file.'));
        }
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      this.queue.push(job); this.pump();
    });
  }
  dropWorker() {
    const worker = this.worker; this.worker = null;
    clearTimeout(this.idleTimer); worker?.terminate();
  }
  settle(job, error, result) {
    clearTimeout(job.timer); job.signal?.removeEventListener('abort', job.abort);
    if (this.active === job) this.active = null;
    job.files = null;
    if (error) job.reject(error); else job.resolve(result);
    this.pump();
  }
  pump() {
    if (this.closed || this.active) return;
    const job = this.queue.shift();
    if (!job) {
      if (this.worker) {
        this.worker.unref?.();
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.dropWorker(), this.idleMs).unref();
      }
      return;
    }
    this.active = job; clearTimeout(this.idleTimer);
    try {
      if (!this.worker) {
        const worker = this.worker = this.workerFactory();
        const failed = error => {
          if (this.worker !== worker) return;
          this.dropWorker();
          if (this.active) this.settle(this.active, error);
        };
        worker.on('error', error => failed(new Error('File worker: ' + error.message)));
        worker.on('exit', code => failed(new Error('File worker exited: ' + code)));
        worker.on('message', message => {
          if (this.worker !== worker || this.active?.id !== message.id) return;
          this.settle(this.active, message.error ? new Error(message.error) : null, message.result);
        });
      }
      this.worker.ref?.();
      // Copy into owned buffers; transferring a pooled Buffer would detach data
      // belonging to other callers. Non-image base64 strings never cross threads.
      const files = job.files.map(({ name, kind, bytes, base64 }) => ({ name, kind,
        bytes: Uint8Array.from(bytes), ...(kind === 'image' ? { base64 } : {}) }));
      job.timer = setTimeout(() => {
        this.dropWorker(); this.settle(job, new Error('Đọc file quá thời gian chờ (timeout).'));
      }, this.timeoutMs);
      this.worker.postMessage({ id: job.id, files }, files.map(file => file.bytes.buffer));
    } catch (error) { this.dropWorker(); this.settle(job, error); }
  }
  close() {
    this.closed = true; this.dropWorker();
    const jobs = [this.active, ...this.queue].filter(Boolean); this.queue = [];
    for (const job of jobs) this.settle(job, new Error('Bộ đọc file đã đóng (closed).'));
  }
}
