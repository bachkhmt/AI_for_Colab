import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { ColabWorker } from '../bridge/runtime.mjs';
import { fakeColab } from '../tests/fake-colab.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stalled = new ColabWorker(root, { timeouts: { read: 250 } });
const healthy = new ColabWorker(root);
const frontends = [];
async function connect(worker, options) {
  await worker.start();
  const opening = once(worker, 'message');
  const connection = worker.request('tools/call', { name: 'open_colab_browser_connection', arguments: {} });
  connection.catch(() => {});
  const [event] = await opening;
  frontends.push(await fakeColab(event.params.url, options));
  await connection;
}
try {
  await connect(stalled, { onCall: () => undefined });
  await connect(healthy);
  const started = performance.now();
  const watchdog = setTimeout(() => stalled.close(), 4000);
  const first = stalled.request('tools/call', { name: 'list_cells', arguments: {} });
  const queued = stalled.request('tools/list');
  const results = await Promise.allSettled([first, queued]).finally(() => clearTimeout(watchdog));
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[0].reason.code, 'COLAB_TIMEOUT');
  assert.match(results[0].reason.message, /250|0\.25/);
  assert.equal(results[1].status, 'rejected');
  assert.equal(stalled.rpc.closed, true);
  assert.equal(frontends[0].calls.length, 1, 'Never replay the timed-out read');
  assert.ok(performance.now() - started < 2000, 'Python timeout must fire before the JS fallback');
  await assert.rejects(stalled.start(), /Kết nối notebook|closed|đóng/i);
  const read = await healthy.request('tools/call', { name: 'list_cells', arguments: {} });
  assert.equal(read.isError, false);
  console.log('PASS: Real Python worker cancels a stalled read, closes, and rejects queued requests; another notebook remains usable.');
} finally {
  for (const frontend of frontends) frontend.socket.close();
  stalled.close(); healthy.close();
}
