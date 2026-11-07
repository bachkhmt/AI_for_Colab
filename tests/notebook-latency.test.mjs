import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SidebarService, ColabWorker } from '../bridge/runtime.mjs';
import { fakeTools } from './fake-colab.mjs';

const url = 'https://colab.research.google.com/drive/latency-test';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture(handle = async () => ({ content: [{ type: 'text', text: 'cell' }] }), tools = fakeTools) {
  const codex = new EventEmitter();
  const replies = [];
  codex.rpc = { reply: (id, result) => replies.push({ id, result }) };
  codex.close = () => {};
  const workers = [];
  const service = new SidebarService('/unused', { codex, workerFactory: () => {
    const worker = new EventEmitter();
    worker.calls = []; worker.closed = false;
    worker.start = async () => {};
    worker.close = () => { worker.closed = true; };
    worker.request = async (method, params, options = {}) => {
      options.beforeDispatch?.();
      worker.calls.push({ method, params });
      if (params?.name === 'open_colab_browser_connection') return { structuredContent: { result: true } };
      return method === 'tools/list' ? { tools } : handle(method, params, worker);
    };
    workers.push(worker);
    return worker;
  } });
  const session = service.bind({ url }); session.threadId = 'latency-thread';
  let nextId = 1;
  const call = async (name = 'list_cells') => {
    const id = nextId++;
    await service.onCodex({ id, method: 'item/tool/call', params: {
      threadId: session.threadId, tool: 'colab_call_tool', arguments: { name, arguments: {} },
    } });
    return replies.find(reply => reply.id === id).result;
  };
  return { service, session, workers, call };
}

test('discovery is shared, cached per notebook, and explicitly refreshable', async () => {
  const { service, session, workers, call } = fixture();
  try {
    await Promise.all([service.listTools(session), service.listTools(session)]);
    await call(); await call();
    assert.equal(workers[0].calls.filter(c => c.method === 'tools/list').length, 1);
    await service.listTools(session, { refresh: true });
    assert.equal(workers[0].calls.filter(c => c.method === 'tools/list').length, 2);
    const other = service.bind({ url: 'https://colab.research.google.com/drive/other' });
    await service.listTools(other);
    assert.equal(workers.length, 2);
    assert.equal(workers[1].calls.length, 1);
  } finally { service.close(); }
});

test('schema cache expires and fresh status discovery detects a lost connection', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const { service, session, workers } = fixture();
  try {
    await service.listTools(session);
    t.mock.timers.tick(31_000);
    await service.listTools(session);
    assert.equal(workers[0].calls.length, 2);
    workers[0].request = async () => ({ tools: [] });
    assert.deepEqual(await service.listTools(session, { refresh: true }), []);
    assert.equal(session.connected, false);
  } finally { service.close(); }
});

test('one timeout disconnects only its notebook and subsequent calls fail without retry', async () => {
  const { service, session, workers, call } = fixture(async () => {
    throw Object.assign(new Error('Timed out: tools/call'), { code: 'COLAB_TIMEOUT' });
  });
  try {
    const first = await call();
    assert.equal(first.success, false);
    assert.equal(workers[0].closed, true);
    assert.equal(session.connected, false);
    const count = workers[0].calls.length;
    const second = await call();
    assert.equal(second.success, false);
    assert.match(second.contentItems[0].text, /Kết nối notebook/);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].calls.length, count);
    const other = service.bind({ url: 'https://colab.research.google.com/drive/healthy' });
    assert.equal((await service.listTools(other)).length, fakeTools.length);
    await service.connect(session, () => {}, {});
    assert.equal(session.connected, true);
    assert.equal(workers.length, 3);
  } finally { service.close(); }
});

test('ordinary tool errors preserve the connection and execution remains gated', async () => {
  const { service, session, workers, call } = fixture(async () => ({
    isError: true, content: [{ type: 'text', text: 'Invalid cell index' }],
  }));
  try {
    assert.equal((await call()).success, false);
    assert.equal(workers[0].closed, false);
    assert.equal(session.connected, true);
    const before = workers[0].calls.filter(c => c.method === 'tools/call').length;
    assert.equal((await call('execute_cell')).success, false);
    assert.equal(workers[0].calls.filter(c => c.method === 'tools/call').length, before);
  } finally { service.close(); }
});

test('the notebook stays editable when the compute runtime is disconnected', async () => {
  const { service, session, workers, call } = fixture(async (_method, params) => params.name === 'execute_cell'
    ? { isError: true, content: [{ type: 'text', text: 'Colab runtime is disconnected.' }] }
    : { content: [{ type: 'text', text: 'Notebook operation succeeded.' }] });
  try {
    await service.connect(session, () => {}, {});
    assert.equal(session.allowExecution, false);
    assert.equal((await call('update_cell')).success, true);
    assert.equal((await call('execute_cell')).success, false);
    assert.equal(workers[0].calls.some(call => call.params?.name === 'execute_cell'), false);

    session.allowExecution = true;
    const execution = await call('execute_cell');
    assert.equal(execution.success, false);
    assert.match(execution.contentItems[0].text, /runtime is disconnected/);

    session.allowExecution = false;
    assert.equal((await call('update_cell')).success, true);
    assert.equal((await call('list_cells')).success, true);
    assert.equal((await service.status(session)).connected, true);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].closed, false);
  } finally { service.close(); }
});

test('get_cells passes Colab plot outputs to the model as images alongside the cell text', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=';
  const structuredContent = { cells: [{ id: 'plot', source: ['show_plot()'], outputs: [
    { output_type: 'display_data', data: { 'text/plain': ['Plot'], 'image/png': png.slice(0, 30) + '\n' + png.slice(30) } },
    { output_type: 'stream', text: ['Axis order: ZYX'] },
  ] }] };
  const { service, call } = fixture(async () => ({ structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] }),
    [...fakeTools, { name: 'get_cells' }]);
  try {
    const { success, contentItems } = await call('get_cells');
    assert.equal(success, true);
    const [text, image] = contentItems;
    assert.deepEqual(JSON.parse(text.text).cells[0], { id: 'plot', source: ['show_plot()'], outputs: [
      { output_type: 'display_data', data: { 'text/plain': ['Plot'] }, attachedImage: 1 },
      { output_type: 'stream', text: ['Axis order: ZYX'] },
    ] });
    assert.deepEqual(image, { type: 'inputImage', imageUrl: 'data:image/png;base64,' + png });
  } finally { await service.close(); }
});

test('late discovery from a released worker cannot overwrite the replacement', async () => {
  const { service, session, workers } = fixture();
  try {
    const old = await service.worker(session);
    const response = deferred();
    old.request = async () => response.promise;
    const owner = {}; session.connectionOwner = owner;
    const pending = service.listTools(session);
    // Attach the rejection handler before resolving the old request.
    const rejected = assert.rejects(pending, /changed|thay đổi|ngắt|kết nối/i);
    await Promise.resolve();
    service.release(session, owner);
    await service.connect(session, () => {}, {});
    response.resolve({ tools: [{ name: 'stale_only' }] });
    await rejected;
    assert.equal(session.connected, true);
    assert.equal((await service.listTools(session)).some(t => t.name === 'stale_only'), false);
    assert.equal(workers[0].closed, true);
  } finally { service.close(); }
});

test('explicit reconnect replaces a worker whose health probe times out', async () => {
  const { service, session, workers } = fixture();
  const owner = {};
  try {
    await service.connect(session, () => {}, owner);
    workers[0].request = async () => { throw Object.assign(new Error('probe timeout'), { code: 'COLAB_TIMEOUT' }); };
    await service.connect(session, () => {}, owner);
    assert.equal(workers[0].closed, true);
    assert.equal(workers.length, 2);
    assert.equal(session.connected, true);
  } finally { service.close(); }
});

test('release during reconnect cannot open a browser or create another worker', async () => {
  const { service, session, workers } = fixture();
  const owner = {};
  const probe = deferred();
  let navigations = 0;
  try {
    await service.connect(session, () => {}, owner);
    workers[0].request = async () => probe.promise;
    const reconnect = service.connect(session, () => { navigations++; }, owner);
    const rejected = assert.rejects(reconnect, /Kết nối notebook/);
    await new Promise(resolve => setImmediate(resolve));
    service.release(session, owner);
    workers[0].emit('message', { method: 'browser/open', params: { url: 'https://colab.research.google.com/notebooks/empty.ipynb#mcpProxyToken=test&mcpProxyPort=9999' } });
    probe.resolve({ tools: fakeTools });
    await rejected;
    assert.equal(navigations, 0);
    assert.equal(workers.length, 1);
    assert.equal(session.connected, false);
  } finally { probe.resolve({ tools: [] }); service.close(); }
});

test('MCP transport timeouts returned as tool errors require reconnect', async () => {
  const { service, session, workers, call } = fixture(async () => ({
    isError: true, content: [{ type: 'text', text: 'MCP error -32001: Timed out while waiting for a response to ClientRequest.' }],
  }));
  try {
    const result = await call();
    assert.equal(result.success, false);
    assert.match(result.contentItems[0].text, /Kết nối notebook/);
    assert.equal(workers[0].closed, true);
    assert.equal(session.connected, false);
  } finally { service.close(); }
});

test('a slow get_cells image response can arrive after the ordinary read deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new ColabWorker('/unused');
  t.after(() => worker.close());
  const started = deferred();
  const calls = [];
  const image = { type: 'image', mimeType: 'image/png', data: 'AQ==' };
  worker.rpc = {
    closed: false,
    request(_method, params, deadline) {
      calls.push([params.name, params.timeoutMs, deadline]);
      if (params.name !== 'get_cells') return Promise.resolve({ content: [] });
      started.resolve();
      return new Promise(resolve => setTimeout(() => resolve({ content: [image] }), 25_000));
    },
    close() { this.closed = true; },
  };

  const read = worker.request('tools/call', { name: 'get_cells', arguments: { cellIndexStart: 3, cellIndexEnd: 3, includeOutputs: true } });
  await started.promise;
  t.mock.timers.tick(25_000);
  assert.deepEqual(await read, { content: [image] });
  await worker.request('tools/call', { name: 'list_cells' });
  assert.deepEqual(calls, [['get_cells', 90_000, 92_000], ['list_cells', 20_000, 22_000]]);
  assert.equal(worker.rpc.closed, false);
});

test('worker serializes dispatch so queued discovery cannot interrupt execution', async () => {
  const worker = new ColabWorker('/unused', { timeouts: { discovery: 8, execution: 120 } });
  const execution = deferred();
  const writes = [];
  worker.rpc = {
    closed: false,
    request: async (method, params, deadline) => {
      writes.push({ method, params, deadline });
      return method === 'tools/call' ? execution.promise : { tools: [] };
    },
    close() { this.closed = true; },
  };
  try {
    const running = worker.request('tools/call', { name: 'execute_cell', arguments: {} });
    await new Promise(resolve => setImmediate(resolve));
    const queued = worker.request('tools/list');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].params.timeoutMs, 120);
    execution.resolve({ content: [] });
    await Promise.all([running, queued]);
    assert.equal(writes[1].params.timeoutMs, 8);
    assert.ok(writes[1].deadline > 8, 'JS fallback must leave Python time to cancel');
  } finally { execution.resolve({}); worker.close(); }
});

test('worker fallback closes a stuck process and queued requests never restart it', async () => {
  const worker = new ColabWorker('/unused');
  let writes = 0;
  worker.rpc = {
    closed: false,
    request: async () => { writes++; throw Object.assign(new Error('Timed out'), { code: 'RPC_TIMEOUT' }); },
    close() { this.closed = true; },
  };
  const results = await Promise.allSettled([worker.request('tools/list'), worker.request('tools/list')]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'rejected');
  assert.equal(worker.rpc.closed, true);
  assert.equal(writes, 1);
  await assert.rejects(worker.start(), /Kết nối notebook|closed|đóng/i);
});

test('queued operations recheck permission immediately before dispatch', async () => {
  const worker = new ColabWorker('/unused');
  const read = deferred();
  let writes = 0, allowed = true;
  worker.rpc = {
    closed: false,
    request: async () => { writes++; return read.promise; },
    close() { this.closed = true; },
  };
  try {
    const running = worker.request('tools/list');
    await new Promise(resolve => setImmediate(resolve));
    const queued = worker.request('tools/call', { name: 'execute_cell', arguments: {} }, {
      beforeDispatch: () => { if (!allowed) throw new Error('Execution disabled'); },
    });
    const rejected = assert.rejects(queued, /Execution disabled/);
    allowed = false;
    read.resolve({ tools: [] });
    await running; await rejected;
    assert.equal(writes, 1);
    assert.equal(worker.rpc.closed, false);
  } finally { read.resolve({}); worker.close(); }
});
