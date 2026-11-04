import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CodexRuntime, SidebarService } from '../bridge/runtime.mjs';
import { dynamicTools, notebookInstructions } from '../bridge/policy.mjs';

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'colab-writer-smoke-'));
const source = new CodexRuntime(), target = new CodexRuntime();
const service = new SidebarService('/unused', { stateDir, codex: target });
const key = 'https://colab.research.google.com/drive/writer-smoke';
let original, recovered;
try {
  const created = await source.request('thread/start', { cwd: stateDir, sandbox: 'read-only', approvalPolicy: 'never',
    developerInstructions: notebookInstructions(key), dynamicTools: dynamicTools(), serviceName: 'colab_writer_recovery_test' });
  original = created.thread.id;
  await source.request('thread/name/set', { threadId: original, name: 'Colab writer recovery fixture' });
  await assert.rejects(target.request('thread/resume', { threadId: original, excludeTurns: true }), /active writer/);
  await service.load();
  const session = service.bind({ url: key }); session.threadId = original;
  session.messages = [{ id: 'local-history', role: 'assistant', text: 'Local history retained' }];
  await service.ensureThread(session); recovered = session.threadId;
  assert.notEqual(recovered, original); assert.equal(session.resumed, true);
  assert.equal(session.messages[0].text, 'Local history retained');
  await service.save(session);
  const read = await target.request('thread/read', { threadId: recovered });
  assert.equal(read.thread.forkedFromId, original);
  const metadata = JSON.parse((await readFile(read.thread.path, 'utf8')).split(/\r?\n/)[0]).payload;
  assert.deepEqual(metadata.dynamic_tools.map(tool => tool.name), dynamicTools().map(tool => tool.name));
  console.log('PASS: Reproduced active-writer conflict with two real Codex processes; recovery fork retains notebook tools, history binding, and leaves original writer intact. No model turn or notebook call.');
} finally {
  if (recovered) await target.request('thread/delete', { threadId: recovered }).catch(() => console.warn('Fixture fork cleanup did not complete.'));
  if (original) await source.request('thread/delete', { threadId: original }).catch(() => console.warn('Fixture source cleanup did not complete.'));
  source.close(); await service.close();
  if (path.dirname(path.resolve(stateDir)) !== path.resolve(os.tmpdir()) || !path.basename(stateDir).startsWith('colab-writer-smoke-')) throw new Error('Unexpected cleanup directory');
  await rm(stateDir, { recursive: true, force: true, maxRetries: 3 });
}
