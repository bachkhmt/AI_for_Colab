import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { readStored } from './helpers/storage.mjs';

async function fixture(t, behavior = {}) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-writer-recovery-test-'));
  const codex = new EventEmitter(); codex.close = () => {};
  const calls = [];
  codex.request = async (method, params) => {
    calls.push({ method, params });
    if (behavior[method]) return behavior[method](params);
    if (method === 'thread/resume') throw new Error(`thread ${params.threadId} already has an active writer`);
    if (method === 'thread/turns/list') return { data: [{ id: 'last-completed', status: 'completed' }] };
    if (method === 'thread/fork') return { thread: { id: 'new-thread', forkedFromId: 'old-thread' }, model: 'saved-model' };
    if (method === 'turn/start') return { turn: { id: 'new-turn' } };
    throw new Error('Unexpected ' + method);
  };
  const service = new SidebarService('/unused', { codex, stateDir }); await service.load();
  const session = service.bind({ url: 'https://colab.research.google.com/drive/recovery' });
  session.threadId = 'old-thread'; session.model = 'saved-model'; session.effort = 'high';
  session.messages = [{ id: 'old-message', role: 'assistant', text: 'Keep previous context' }];
  service.threadSessions.set('old-thread', session);
  t.after(async () => { await service.close(); await rm(stateDir, { recursive: true, force: true }); });
  return { service, session, calls, stateDir };
}

test('resume writer conflict forks completed history before starting exactly one new turn', async t => {
  const { service, session, calls, stateDir } = await fixture(t);
  await service.send(session, 'Continue safely');
  assert.deepEqual(calls.map(item => item.method), ['thread/resume', 'thread/turns/list', 'thread/fork', 'turn/start']);
  const fork = calls.find(item => item.method === 'thread/fork').params;
  assert.equal(fork.threadId, 'old-thread'); assert.equal(fork.lastTurnId, 'last-completed');
  assert.equal(fork.excludeTurns, true); assert.equal(fork.sandbox, 'read-only'); assert.equal(fork.approvalPolicy, 'never');
  assert.match(fork.developerInstructions, /drive\/recovery/);
  assert.equal(calls.at(-1).params.threadId, 'new-thread'); assert.equal(calls.at(-1).params.effort, 'high');
  assert.equal(session.messages[0].text, 'Keep previous context');
  assert.equal(service.threadSessions.has('old-thread'), false);
  assert.equal(service.threadSessions.get('new-thread'), session);
  assert.equal((await readStored(stateDir))[0].threadId, 'new-thread');
});

test('an in-progress source is never forked and unrelated resume failures are never retried', async t => {
  const active = await fixture(t, { 'thread/turns/list': () => ({ data: [{ id: 'active', status: 'inProgress' }] }) });
  await assert.rejects(active.service.send(active.session, 'Continue'), /đang.*xử lý|đang.*chạy/i);
  assert.deepEqual(active.calls.map(item => item.method), ['thread/resume', 'thread/turns/list']);
  assert.equal(active.session.threadId, 'old-thread'); assert.equal(active.session.busy, false);
  const failure = await fixture(t, { 'thread/resume': () => { throw new Error('model provider mismatch'); } });
  await assert.rejects(failure.service.send(failure.session, 'Continue'), /provider mismatch/);
  assert.equal(failure.calls.length, 1);
});

test('a turn/start writer error cannot replay input or fork after a turn may have started', async t => {
  const { service, session, calls } = await fixture(t, {
    'thread/resume': () => ({ thread: { id: 'old-thread' } }),
    'turn/start': () => { throw new Error('thread old-thread already has an active writer'); },
  });
  await assert.rejects(service.send(session, 'Do not replay'), /active writer/);
  assert.deepEqual(calls.map(item => item.method), ['thread/resume', 'turn/start']);
  assert.equal(session.threadId, 'old-thread');
});
