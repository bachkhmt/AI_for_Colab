import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachmentInput } from '../bridge/attachments.mjs';
import { AttachmentProcessor } from '../bridge/attachment-processor.mjs';
import { samplePdf } from '../scripts/bench-attachments.mjs';
import { archive } from './helpers/archive.mjs';

const pdf = () => [{ name: 'fixture.pdf', kind: 'pdf', bytes: samplePdf() }];
function fakeWorker() {
  const worker = new EventEmitter(); worker.postMessage = value => { worker.job = value; };
  worker.terminate = () => { worker.terminated = true; };
  return worker;
}

test('real extraction worker preserves PDF/text previews and recovers from malformed files', { timeout: 15000 }, async t => {
  const processor = new AttachmentProcessor(); t.after(() => processor.close());
  const expected = await attachmentInput(pdf());
  assert.deepEqual(await processor.process(pdf()), expected);
  const archiveFiles = [
    { name: 'code.zip', kind: 'zip', bytes: archive('analysis.py', 'print("archive fixture")') },
    { name: 'notes.docx', kind: 'docx', bytes: archive('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Word &amp; Colab</w:t></w:r></w:p></w:body></w:document>') },
  ];
  const previews = await processor.process(archiveFiles);
  assert.deepEqual(previews, await attachmentInput(archiveFiles));
  assert.match(previews[0].text, /archive fixture/);
  assert.match(previews[1].text, /Word & Colab/);
  const files = [{ name: 'data.csv', kind: 'text', bytes: Buffer.from('a,b\n1,2\n'.repeat(40000)) }];
  assert.deepEqual(await processor.process(files), await attachmentInput(files));
  assert.ok(files[0].bytes.length > 0, 'caller-owned buffers remain attached');
  for (const [name, kind] of [['bad.pdf', 'pdf'], ['bad.zip', 'zip'], ['bad.docx', 'docx']]) {
    await assert.rejects(processor.process([{ name, kind, bytes: Buffer.from('broken') }]), new RegExp(name));
  }
  assert.deepEqual(await processor.process(pdf()), expected);
});

test('10 MB text previews stay bounded and a queued abort leaves active extraction untouched', async t => {
  const processor = new AttachmentProcessor(); t.after(() => processor.close());
  const large = [{ name: 'large.txt', kind: 'text', bytes: Buffer.alloc(10 * 1024 * 1024, 97) }];
  const result = await processor.process(large);
  assert.equal(JSON.parse(result[0].text.split('\n').slice(1).join('\n')).text.length, 12000);
  assert.ok(result[0].text.length < 13000);
  await assert.rejects(processor.process([{ ...large[0], bytes: Buffer.alloc(10 * 1024 * 1024 + 1) }]), /10 MB/);
  const worker = fakeWorker();
  const queuedProcessor = new AttachmentProcessor({ workerFactory: () => worker }); t.after(() => queuedProcessor.close());
  const active = queuedProcessor.process(pdf());
  const abort = new AbortController();
  const queued = queuedProcessor.process(pdf(), { signal: abort.signal });
  const cancelled = assert.rejects(queued, /hủy/); abort.abort(); await cancelled;
  assert.equal(worker.terminated, undefined);
  worker.emit('message', { id: worker.job.id, result: ['active'] });
  assert.deepEqual(await active, ['active']);
});

test('extraction queue rejects overload; cancellation terminates active work and starts the next job', async t => {
  const workers = [];
  const processor = new AttachmentProcessor({ maxQueued: 1, workerFactory: () => { const worker = fakeWorker(); workers.push(worker); return worker; } });
  t.after(() => processor.close());
  const abort = new AbortController();
  const first = processor.process(pdf(), { signal: abort.signal });
  const rejected = assert.rejects(first, /hủy|cancel/i);
  const second = processor.process(pdf());
  await assert.rejects(processor.process(pdf()), /đầy|queue/i);
  abort.abort(); await rejected;
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2);
  workers[1].emit('message', { id: workers[1].job.id, result: ['next'] });
  assert.deepEqual(await second, ['next']);
});

test('timeout, worker exit, and shutdown reject pending jobs without poisoning future work', async t => {
  const workers = [];
  const processor = new AttachmentProcessor({ timeoutMs: 20, workerFactory: () => { const worker = fakeWorker(); workers.push(worker); return worker; } });
  t.after(() => processor.close());
  await assert.rejects(processor.process(pdf()), /thời gian|timeout/i);
  assert.equal(workers[0].terminated, true);
  const crashed = processor.process(pdf());
  const failure = assert.rejects(crashed, /worker/i);
  workers[1].emit('exit', 1); await failure;
  const pending = processor.process(pdf());
  const queued = processor.process(pdf());
  const closing = Promise.all([assert.rejects(pending, /đóng|closed/i), assert.rejects(queued, /đóng|closed/i)]);
  processor.close(); await closing;
  await assert.rejects(processor.process(pdf()), /đóng|closed/i);
});
