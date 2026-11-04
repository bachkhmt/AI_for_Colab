import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeWork, sendBounded } from '../bridge/work-stream.mjs';
import { applyWorkDelta } from '../extension/work-delta.js';

function group(revision = 1) {
  return { id: 'group', role: 'activity', text: '', turnId: 'turn', revision, status: 'running', startedAt: 1000,
    entries: [{ id: 'one', label: 'Read', status: 'running', revision: 1 }] };
}
test('work snapshots and deltas converge without serializing unchanged entries', () => {
  const streams = new Map();
  let message = group();
  const first = encodeWork({ key: 'notebook', threadId: 'thread', type: 'work', message }, streams);
  assert.equal(first.type, 'work');
  message = { ...message, revision: 2, entries: [...message.entries, { id: 'two', label: 'Edit', status: 'running', revision: 1 }] };
  const second = encodeWork({ key: 'notebook', threadId: 'thread', type: 'work', message }, streams);
  assert.equal(second.type, 'workDelta');
  assert.equal(second.upsert.length, 1);
  const applied = applyWorkDelta(first.message, second);
  assert.deepEqual(applied.message, message);
  assert.equal(applyWorkDelta(applied.message, second).ignored, true);
  assert.equal(applyWorkDelta(first.message, { ...second, baseRevision: 9, revision: 10 }).needsSnapshot, true);
  assert.equal(applyWorkDelta(null, second).needsSnapshot, true);
});

test('trimming, terminal states and revision gaps preserve the full work state', () => {
  const streams = new Map();
  const initial = group();
  encodeWork({ key: 'a', type: 'work', message: initial }, streams);
  const final = { ...initial, revision: 3, status: 'failed', endedAt: 5000,
    entries: [{ id: 'two', label: 'Failed', status: 'failed', error: 'error', revision: 2 }] };
  const delta = encodeWork({ key: 'a', type: 'work', message: final }, streams);
  assert.deepEqual(applyWorkDelta(initial, delta).message, final);
  assert.equal(applyWorkDelta(initial, { ...delta, groupId: 'foreign' }).needsSnapshot, true);
  for (let index = 0; index < 100; index++) encodeWork({ key: 'a', type: 'work', message: { ...initial, id: String(index) } }, streams);
  assert.ok(streams.size <= 16);
});

test('slow WebSocket clients are disconnected at a bounded byte queue', () => {
  const sent = [];
  let closed;
  const socket = { readyState: 1, bufferedAmount: 0, send: value => sent.push(value), close: code => { closed = code; } };
  assert.equal(sendBounded(socket, 'hello', 10), true);
  socket.bufferedAmount = 9;
  assert.equal(sendBounded(socket, 'hello', 10), false);
  assert.equal(closed, 1013);
  assert.deepEqual(sent, ['hello']);
});

test('full and delta activity envelopes preserve the chat selection generation', () => {
  const streams = new Map();
  const event = { key: 'notebook', chatId: 'main', chatGeneration: 3, threadId: 'thread', type: 'work', message: group() };
  const full = encodeWork(event, streams);
  const delta = encodeWork({ ...event, message: group(2) }, streams);
  for (const message of [full, delta]) {
    assert.equal(message.chatId, 'main'); assert.equal(message.chatGeneration, 3);
  }
});
