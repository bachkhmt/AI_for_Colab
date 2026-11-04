import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { JsonProcess } from '../bridge/protocol.mjs';
import { ColabWorker } from '../bridge/runtime.mjs';

test('independent JS deadline closes a child even if it never handles Python cancellation', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const worker = new ColabWorker('/unused', { timeouts: { discovery: 30, fallback: 30 } });
  worker.rpc = new JsonProcess(child);
  const started = performance.now();
  try {
    const results = await Promise.allSettled([worker.request('tools/list'), worker.request('tools/list')]);
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[0].reason.code, 'COLAB_TIMEOUT');
    assert.equal(results[1].status, 'rejected');
    assert.equal(worker.rpc.closed, true);
    assert.equal(worker.rpc.pending.size, 0);
    assert.ok(performance.now() - started < 1500);
  } finally { worker.close(); child.kill(); }
});
