import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

const metadata = ({ key, title, threadId, model, effort, provider, projectDir, chatId, chatTabs, nextChatNumber, hiddenChatTabs }) =>
  ({ key, title, threadId, model, effort, ...(provider ? { provider } : {}), ...(projectDir ? { projectDir } : {}),
    ...(chatId ? { chatId, chatTabs, nextChatNumber } : {}), ...(hiddenChatTabs?.length ? { hiddenChatTabs } : {}) });
const digest = text => createHash('sha256').update(text).digest('hex');
const serialize = entry => JSON.stringify({ ...metadata(entry), messages: entry.messages.slice(-300),
  ...(entry.handoff ? { handoff: entry.handoff } : {}) });

// One atomic file per notebook. The small index is committed after history files;
// histories are authoritative if a crash leaves the index metadata behind.
export class SessionStore {
  constructor(root) { this.root = root; this.index = new Map(); this.fingerprints = new Map(); this.writeQueue = Promise.resolve(); }
  file(key) { return path.join(this.root, 'sessions', digest(key) + '.json'); }
  chatFile(key, chatId) { return path.join(this.root, 'chats', digest(key), digest(chatId) + '.json'); }
  enqueue(operation) {
    const pending = this.writeQueue.then(operation);
    this.writeQueue = pending.catch(() => {});
    return pending;
  }
  async atomicWrite(file, data) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file + '.tmp', data, { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  async load() {
    let index;
    try { index = JSON.parse(await readFile(path.join(this.root, 'sessions-index.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (index) {
      if (index.version !== 2 || !Array.isArray(index.sessions)) throw new Error('Unsupported session storage version');
      this.index = new Map(index.sessions.map(item => [item.key, metadata(item)]));
    } else {
      let legacy = [];
      try { legacy = JSON.parse(await readFile(path.join(this.root, 'sessions.json'), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      // Keep sessions.json untouched as a recovery backup. A failed migration can
      // safely repeat, because the v2 index is not published until all files exist.
      await this.write(legacy.map(item => ({ ...item, messages: item.messages.slice(-300) })), { forceIndex: true });
    }
    return [...this.index.values()];
  }
  async read(key) {
    const text = await readFile(this.file(key), 'utf8');
    const entry = JSON.parse(text);
    if (entry.key !== key || !Array.isArray(entry.messages)) throw new Error('Invalid notebook history');
    this.fingerprints.set(key, digest(text));
    return entry;
  }
  write(entries, options) { return this.enqueue(() => this.writeEntries(entries, options)); }
  async writeEntries(entries, { forceIndex = false } = {}) {
    const next = new Map(this.index);
    let indexChanged = forceIndex;
    for (const entry of entries) {
      const text = serialize(entry);
      const fingerprint = digest(text);
      if (this.fingerprints.get(entry.key) !== fingerprint) {
        await this.atomicWrite(this.file(entry.key), text);
        this.fingerprints.set(entry.key, fingerprint);
      }
      const meta = metadata(entry);
      if (JSON.stringify(next.get(entry.key)) !== JSON.stringify(meta)) indexChanged = true;
      next.set(entry.key, meta);
    }
    if (indexChanged) await this.atomicWrite(path.join(this.root, 'sessions-index.json'),
      JSON.stringify({ version: 2, sessions: [...next.values()] }));
    this.index = next;
  }
  async readChat(key, chatId) {
    const entry = JSON.parse(await readFile(this.chatFile(key, chatId), 'utf8'));
    if (entry.key !== key || entry.chatId !== chatId || !Array.isArray(entry.messages)) throw new Error('Lịch sử chat không hợp lệ.');
    return entry;
  }
  commitChat(current, candidate, checkBinding, { archive = true } = {}) {
    const previous = serialize(current), next = JSON.parse(serialize(candidate));
    return this.enqueue(async () => {
      checkBinding?.();
      // Never discard the outgoing conversation before the next active chat is durable.
      if (archive) await this.atomicWrite(this.chatFile(current.key, current.chatId), previous);
      checkBinding?.();
      try { await this.writeEntries([next]); }
      catch (error) {
        try {
          await this.atomicWrite(this.file(current.key), previous);
          this.fingerprints.set(current.key, digest(previous));
        } catch (rollbackError) {
          throw new Error(`${error.message}. Không khôi phục được file chat hiện tại: ${rollbackError.message}. Lịch sử trước vẫn có trong bản lưu chat.`, { cause: error });
        }
        throw error;
      }
    });
  }
}
