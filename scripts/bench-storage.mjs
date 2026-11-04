import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { SessionStore } from '../bridge/session-store.mjs';

if (!global.gc) throw new Error('Run node --expose-gc scripts/bench-storage.mjs');
const directory = await mkdtemp(path.join(os.tmpdir(), 'colab-storage-bench-'));
const sessions = Array.from({ length: 20 }, (_, notebook) => ({
  key: `https://colab.research.google.com/drive/bench-${notebook}`, title: `Notebook ${notebook}`, threadId: `thread-${notebook}`,
  messages: Array.from({ length: 300 }, (_, index) => ({ id: `${notebook}-${index}`, role: index % 2 ? 'assistant' : 'user',
    text: '```python\nvalue = ' + index + '\n```\n\n' + 'Explanation '.repeat(90) })),
}));
const codex = new EventEmitter(); codex.close = () => {};
const service = new SidebarService('/unused', { stateDir: directory, codex });
try {
  const store = new SessionStore(directory); await store.load(); await store.write(sessions);
  await service.load();
  const coldLoadedHistories = [...service.sessions.values()].filter(item => item.messages).length;
  const timings = [];
  async function round() {
    for (const expected of sessions) {
      const start = performance.now();
      const session = await service.open({ url: expected.key });
      timings.push(performance.now() - start);
      if (session.messages.length !== 300 || session.messages.at(-1).id !== expected.messages.at(-1).id) throw new Error('History mismatch');
    }
  }
  await round(); global.gc(); const warmHeapBytes = process.memoryUsage().heapUsed;
  for (let index = 0; index < 100; index++) await round();
  global.gc(); const finalHeapBytes = process.memoryUsage().heapUsed;
  const loaded = [...service.sessions.values()].filter(item => item.messages);
  const target = loaded.at(-1); target.messages.at(-1).text += '\nUpdated';
  let writtenBytes = 0, filesWritten = 0;
  const write = service.store.atomicWrite.bind(service.store);
  service.store.atomicWrite = async (file, text) => { writtenBytes += Buffer.byteLength(text); filesWritten++; await write(file, text); };
  await service.save(target);
  const referenceBytes = Buffer.byteLength(JSON.stringify(sessions));
  const ordered = timings.sort((a, b) => a - b);
  const report = { date: new Date().toISOString(), node: process.version, cpu: os.cpus()[0]?.model,
    notebooks: 20, messagesPerNotebook: 300, switches: timings.length, coldLoadedHistories,
    referenceEagerHistories: 20, finalLoadedHistories: loaded.length,
    singleSaveReferenceBytes: referenceBytes, singleSaveWrittenBytes: writtenBytes, filesWritten,
    openP50Ms: ordered[Math.floor(ordered.length * .5)], openP95Ms: ordered[Math.floor(ordered.length * .95)],
    warmHeapBytes, finalHeapBytes, heapGrowthBytes: finalHeapBytes - warmHeapBytes };
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await writeFile(new URL('../test-results/performance-storage.json', import.meta.url), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await service.close();
  if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('colab-storage-bench-')) throw new Error('Unexpected cleanup directory');
  await rm(directory, { recursive: true, force: true });
}
