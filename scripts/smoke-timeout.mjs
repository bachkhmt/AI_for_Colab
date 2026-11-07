import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { ColabWorker } from '../bridge/runtime.mjs';
import { fakeColab, fakeTools } from '../tests/fake-colab.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stalled = new ColabWorker(root, { timeouts: { read: 250 } });
const healthy = new ColabWorker(root);
const frontends = [];
fakeTools.push({ name: 'get_cells', description: 'Read cell output', inputSchema: { type: 'object' } });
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
  let imageData = 'A'.repeat(1200 * 1024);
  await connect(healthy, { onCall: ({ name }) => ({ content: [name === 'get_cells'
    ? { type: 'image', mimeType: 'image/png', data: imageData }
    : { type: 'text', text: 'Notebook is connected' }] }) });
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
  const plot = await healthy.request('tools/call', { name: 'get_cells', arguments: { includeOutputs: true } });
  assert.equal(plot.isError, false);
  assert.equal(plot.content[0].data, imageData);
  const read = await healthy.request('tools/call', { name: 'list_cells', arguments: {} });
  assert.equal(read.isError, false);
  imageData = 'A'.repeat(8 * 1024 * 1024);
  const closed = once(frontends[1].socket, 'close');
  await assert.rejects(healthy.request('tools/call', { name: 'get_cells', arguments: { includeOutputs: true } }),
    { code: 'COLAB_OUTPUT_TOO_LARGE' });
  assert.equal((await closed)[0], 1009);
  assert.equal(healthy.rpc.closed, true);
  console.log('PASS: Stalled reads close only their worker. Plot responses above 1 MiB succeed, and oversized responses report a size error instead of timing out.');
} finally {
  for (const frontend of frontends) frontend.socket.close();
  stalled.close(); healthy.close();
}
