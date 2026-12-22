import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { ColabWorker } from '../bridge/runtime.mjs';
import { fakeColab, fakeTools } from '../tests/fake-colab.mjs';

// Real Python workers against fake notebooks. No model turn and no real cell.
const root = fileURLToPath(new URL('../', import.meta.url));
const slow = new ColabWorker(root, { timeouts: { read: 250, execution: 250 } });
const healthy = new ColabWorker(root);
const frontends = [];
fakeTools.push({ name: 'get_cells', description: 'Read cell output', inputSchema: { type: 'object' } });
const tool = (worker, name, args = {}) => worker.request('tools/call', { name, arguments: args });
async function connect(worker, options) {
  await worker.start();
  const opening = once(worker, 'message');
  const connection = tool(worker, 'open_colab_browser_connection');
  connection.catch(() => {});
  const [event] = await opening;
  const frontend = await fakeColab(event.params.url, options);
  frontends.push(frontend);
  await connection;
  return frontend;
}
try {
  let imageData = 'A'.repeat(1200 * 1024);
  const [cell] = await Promise.all([
    connect(slow, { onCall: ({ name }) => name === 'get_cells' ? { content: [{ type: 'text', text: 'cells' }] } : undefined }),
    connect(healthy, { onCall: ({ name }) => ({ content: [name === 'get_cells'
      ? { type: 'image', mimeType: 'image/png', data: imageData }
      : { type: 'text', text: 'Notebook is connected' }] }) }),
  ]);
  await assert.rejects(tool(slow, 'list_cells'), { code: 'COLAB_BUSY' });
  assert.equal((await tool(slow, 'execute_cell', { index: 1 })).stillRunning, true);
  assert.equal((await tool(slow, 'get_cells')).content[0].text, 'cells', 'a read passes while the cell runs');
  assert.ok((await slow.request('tools/list')).tools.length > 1);
  await assert.rejects(tool(slow, 'execute_cell', { index: 1 }), /Chưa gửi/);
  assert.equal(cell.calls.filter(call => call.name === 'execute_cell').length, 1, 'never run a cell twice');
  assert.equal(Boolean(slow.rpc.closed), false);

  const plot = await tool(healthy, 'get_cells', { includeOutputs: true });
  assert.equal(plot.content[0].data, imageData);
  imageData = 'A'.repeat(9 * 1024 * 1024);
  await assert.rejects(tool(healthy, 'get_cells', { includeOutputs: true }), { code: 'COLAB_OUTPUT_TOO_LARGE' });
  assert.equal((await tool(healthy, 'list_cells')).isError, false, 'an oversized reply keeps the connection');

  // A tab that really closes is still reported, also to the cell that was running.
  const exited = once(slow, 'exit');
  cell.socket.close();
  await assert.rejects(slow.waitForRunning(), { code: 'COLAB_DISCONNECTED' });
  await exited;
  await assert.rejects(slow.start(), /Kết nối notebook/);
  console.log('PASS: Slow cells, slow reads and oversized replies keep their notebook connected. A closed tab is reported.');
} finally {
  for (const frontend of frontends) frontend.socket.close();
  slow.close(); healthy.close();
}
