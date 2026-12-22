import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { JsonProcess } from '../bridge/protocol.mjs';
import { ColabWorker } from '../bridge/runtime.mjs';

test('a silent worker process is reported as busy, keeps running and holds one open discovery', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const worker = new ColabWorker('/unused', { timeouts: { discovery: 30 } });
  worker.rpc = new JsonProcess(child);
  try {
    for (let poll = 0; poll < 3; poll++) await assert.rejects(worker.request('tools/list'), { code: 'COLAB_BUSY' });
    assert.equal(Boolean(worker.rpc.closed), false);
    assert.equal(worker.rpc.pending.size, 1);
    // Closing rejects the open request. It must not surface as an unhandled rejection.
    worker.close();
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(worker.request('tools/list'), /Kết nối notebook/);
  } finally { worker.close(); child.kill(); }
});
