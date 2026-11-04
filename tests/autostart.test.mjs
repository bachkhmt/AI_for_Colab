import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { acquireProcessLock } from '../bridge/process-lock.mjs';
import { IdleShutdown } from '../bridge/idle-shutdown.mjs';
import { encodeNativeMessage, readNativeMessage, validateNativeRequest, validateNativeOrigin } from '../bridge/native-protocol.mjs';

async function directory(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'colab-autostart-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('native messages support fragmented UTF-8 frames and reject oversized/truncated input', async () => {
  const stream = new PassThrough();
  const pending = readNativeMessage(stream);
  const message = { action: 'status', text: 'Tiếng Việt' };
  const frame = encodeNativeMessage(message);
  for (let index = 0; index < frame.length; index += 3) stream.write(frame.subarray(index, index + 3));
  assert.deepEqual(await pending, message);
  const oversized = new PassThrough();
  const rejected = assert.rejects(readNativeMessage(oversized), /size|large/i);
  const length = Buffer.alloc(4); length.writeUInt32LE(2 ** 30); oversized.write(length); await rejected;
  const truncated = new PassThrough();
  const ended = assert.rejects(readNativeMessage(truncated), /incomplete|closed/i);
  truncated.end(frame.subarray(0, 8)); await ended;
  await assert.rejects(readNativeMessage(new PassThrough(), { timeoutMs: 10 }), /timeout/i);
});

test('native host only accepts allowlisted extension origins and fixed actions', () => {
  const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';
  assert.doesNotThrow(() => validateNativeOrigin(origin, [origin]));
  for (const foreign of ['https://colab.research.google.com/', 'chrome-extension://' + 'b'.repeat(32) + '/', '', origin + 'sidepanel.html']) {
    assert.throws(() => validateNativeOrigin(foreign, [origin]), /origin/i);
  }
  for (const action of ['start', 'stop', 'status']) assert.equal(validateNativeRequest({ action }), action);
  for (const invalid of [null, [], { action: 'exec' }, { action: 'start', command: 'calc.exe' }, { action: 'start', path: 'other' }]) {
    assert.throws(() => validateNativeRequest(invalid), /request|action/i);
  }
});

test('process locks exclude simultaneous launches, recover stale owners and never release a replacement', async t => {
  const root = await directory(t); const file = path.join(root, 'bridge.lock');
  const [one, two] = await Promise.all([acquireProcessLock(file), acquireProcessLock(file)]);
  assert.equal([one, two].filter(Boolean).length, 1);
  const owner = one || two;
  const replacement = { pid: process.pid, nonce: 'replacement' };
  await writeFile(file, JSON.stringify(replacement)); await owner.release();
  assert.deepEqual(JSON.parse(await readFile(file)), replacement);
  await writeFile(file, JSON.stringify({ pid: 2147483647, nonce: 'dead-owner' }));
  const recovered = await acquireProcessLock(file); assert.ok(recovered); await recovered.release();
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await writeFile(file, JSON.stringify({ pid: 2147483647, nonce: 'dead-owner' }));
  const contenders = await Promise.all(Array.from({ length: 20 }, () => acquireProcessLock(file)));
  assert.equal(contenders.filter(Boolean).length, 1);
  await contenders.find(Boolean).release();
});

test('managed bridge idles only after all sidebars leave and work/save has completed', () => {
  let now = 0, clients = 0, busy = false, stopped = 0;
  const idle = new IdleShutdown({ idleMs: 100, now: () => now, clients: () => clients,
    busy: () => busy, stop: () => { stopped++; } });
  try {
    clients = 1; now = 200; idle.check(); assert.equal(stopped, 0);
    clients = 0; busy = true; now = 500; idle.check(); assert.equal(stopped, 0);
    busy = false; now = 550; idle.check(); assert.equal(stopped, 0);
    now = 601; idle.check(); assert.equal(stopped, 1);
    now = 900; idle.check(); assert.equal(stopped, 1);
  } finally { idle.close(); }
});
