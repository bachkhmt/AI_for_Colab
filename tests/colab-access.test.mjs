import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SidebarService, ColabWorker } from '../bridge/runtime.mjs';
import { colabAccessError } from '../bridge/policy.mjs';

const notice = 'This account has been blocked from accessing Colab runtimes due to suspected abusive activity.';
const failedResult = () => ({ isError: true, content: [{ type: 'text', text: notice }] });
const url = 'https://colab.research.google.com/drive/access-test';

function fixture(handle) {
  const codex = new EventEmitter(), replies = [], workers = [];
  codex.close = () => {};
  codex.rpc = { reply: (id, result) => replies.push({ id, result }) };
  const service = new SidebarService('/unused', { codex, workerFactory: () => {
    const worker = new EventEmitter();
    worker.closed = false; worker.calls = [];
    worker.start = async () => {};
    worker.close = () => { worker.closed = true; };
    worker.request = async (method, params, options = {}) => {
      options.beforeDispatch?.(); worker.calls.push({ method, params });
      const result = await handle?.(method, params, worker);
      if (result !== undefined) return result;
      if (method === 'tools/list') return { tools: [{ name: 'get_cells' }, { name: 'get_python_result' }] };
      return { content: [{ type: 'text', text: 'ok' }] };
    };
    workers.push(worker); return worker;
  } });
  const session = service.bind({ url }); session.threadId = 'access-thread';
  let nextId = 0;
  const call = async (name = 'get_cells') => {
    const id = ++nextId;
    await service.onCodex({ id, method: 'item/tool/call', params: { threadId: session.threadId,
      tool: 'colab_call_tool', arguments: { name, arguments: {} } } });
    return replies.find(reply => reply.id === id).result;
  };
  return { service, session, workers, call };
}

test('only explicit policy failures are treated as Colab restrictions', () => {
  assert.equal(colabAccessError(new Error(notice)).code, 'COLAB_ACCESS_BLOCKED');
  assert.equal(colabAccessError(failedResult()).code, 'COLAB_ACCESS_BLOCKED');
  assert.equal(colabAccessError(new Error('Your runtime environment was taken offline because code was executed that was not allowed in our free tier.')).code, 'COLAB_ACCESS_BLOCKED');
  assert.equal(colabAccessError({ ...failedResult(), isError: false }), null);
  assert.equal(colabAccessError({ content: [{ type: 'text', text: notice }] }), null);
  assert.equal(colabAccessError({ code: 'COLAB_ACCESS_BLOCKED', isError: false }), null);
  for (const message of ['403 Forbidden', 'Invalid cell index', 'GPU quota exceeded', 'Example: suspected abusive activity']) {
    assert.equal(colabAccessError(new Error(message)), null, message);
  }
  const blocked = colabAccessError(new Error(notice));
  assert.equal(colabAccessError(blocked), blocked);
});

test('a failed notebook tool with a restriction closes the worker and stops later calls', async () => {
  const { service, session, workers, call } = fixture((method) => method === 'tools/call' ? failedResult() : undefined);
  try {
    session.allowExecution = true;
    const first = await call();
    assert.equal(first.success, false);
    assert.match(first.contentItems[0].text, /kháng nghị/);
    assert.equal(workers[0].closed, true);
    assert.equal(session.allowExecution, false);
    assert.equal(session.connected, false);
    const count = workers[0].calls.length;
    const second = await call();
    assert.equal(second.success, false);
    assert.match(second.contentItems[0].text, /kháng nghị/);
    await service.status(session);
    await assert.rejects(service.listTools(session), { code: 'COLAB_ACCESS_BLOCKED' });
    assert.equal(workers.length, 1);
    assert.equal(workers[0].calls.length, count);
  } finally { await service.close(); }
});

test('a successful cell output quoting a restriction stays ordinary notebook data', async () => {
  const { service, session, workers, call } = fixture(method => method === 'tools/call' ? { ...failedResult(), isError: false } : undefined);
  try {
    assert.equal((await call()).success, true);
    assert.equal(session.connected, true);
    assert.equal(workers[0].closed, false);
    assert.equal(session.accessError, undefined);
  } finally { await service.close(); }
});

test('a harmless-looking unknown tool cannot execute while the switch is off', async () => {
  const { service, workers, call } = fixture();
  try {
    const result = await call('get_python_result');
    assert.equal(result.success, false);
    assert.match(result.contentItems[0].text, /Execution is disabled/);
    assert.equal(workers[0].calls.filter(call => call.method === 'tools/call').length, 0);
  } finally { await service.close(); }
});

test('restriction during discovery is preserved instead of creating a replacement worker', async () => {
  let restricted = false;
  const { service, session, workers } = fixture(method => {
    if (restricted && method === 'tools/list') throw new Error(notice);
  });
  try {
    const owner = {};
    await service.connect(session, () => {}, owner);
    restricted = true;
    await assert.rejects(service.connect(session, () => {}, owner), { code: 'COLAB_ACCESS_BLOCKED' });
    assert.equal(workers.length, 1);
    assert.equal(workers[0].closed, true);
    assert.equal(session.accessError.code, 'COLAB_ACCESS_BLOCKED');
  } finally { await service.close(); }
});

test('restriction in a connection response stops discovery and permits only an explicit later check', async () => {
  let restored = false;
  const { service, session, workers } = fixture((method, params) => {
    if (!restored && params?.name === 'open_colab_browser_connection') return failedResult();
  });
  try {
    await assert.rejects(service.connect(session, () => {}, {}), { code: 'COLAB_ACCESS_BLOCKED' });
    assert.equal(workers[0].calls.some(call => call.method === 'tools/list'), false);
    await assert.rejects(service.worker(session), { code: 'COLAB_ACCESS_BLOCKED' });
    restored = true;
    await service.connect(session, () => {}, {});
    assert.equal(workers.length, 2);
    assert.equal(session.connected, true);
    assert.equal(session.accessError, null);
    assert.equal(session.allowExecution, false);
  } finally { await service.close(); }
});

test('restrictions thrown by worker startup or tool transport close the affected worker', async () => {
  for (const startup of [true, false]) {
    const { service, session, workers, call } = fixture(method => {
      if (method === 'tools/call') throw new Error(notice);
    });
    try {
      if (startup) {
        const worker = await service.worker(session);
        worker.start = async () => { throw new Error(notice); };
      }
      const result = await call();
      assert.equal(result.success, false);
      assert.match(result.contentItems[0].text, /kháng nghị/);
      assert.equal(workers[0].closed, true);
      assert.equal(session.accessError.code, 'COLAB_ACCESS_BLOCKED');
    } finally { await service.close(); }
  }
});

test('worker policy failures stop queued operations before their transport dispatch', async () => {
  for (const thrown of [false, true]) {
    const worker = new ColabWorker('/unused');
    let dispatches = 0;
    worker.rpc = {
      closed: false,
      request: async () => {
        dispatches++;
        if (thrown) throw new Error(notice);
        return failedResult();
      },
      close() { this.closed = true; },
    };
    try {
      const results = await Promise.allSettled([
        worker.request('tools/call', { name: 'get_cells', arguments: {} }),
        worker.request('tools/call', { name: 'get_cells', arguments: {} }),
      ]);
      assert.equal(results[0].status, 'rejected');
      assert.equal(results[0].reason.code, 'COLAB_ACCESS_BLOCKED');
      assert.equal(results[1].status, 'rejected');
      assert.equal(worker.closed, true);
      assert.equal(worker.rpc.closed, true);
      assert.equal(dispatches, 1);
    } finally { worker.close(); }
  }
});
