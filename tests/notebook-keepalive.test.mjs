import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SidebarService, ColabWorker } from '../bridge/runtime.mjs';

const url = 'https://colab.research.google.com/drive/keepalive-test';
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const text = result => result.contentItems[0].text;
const tools = ['get_cells', 'add_code_cell', 'run_code_cell'].map(name => ({ name }));

// The real worker and service around a Colab that answers only when the test says so.
function fixture(timeouts = {}) {
  const codex = new EventEmitter(), replies = new Map(), workers = [];
  codex.close = () => {};
  codex.rpc = { reply: (id, result) => replies.set(id, result) };
  codex.request = async () => ({});
  const service = new SidebarService('/unused', { codex, workerFactory: () => {
    const worker = new ColabWorker('/unused', { timeouts: { execution: 40, read: 40, getCells: 40, discovery: 40, ...timeouts } });
    worker.sent = [];
    worker.start = async () => { if (worker.closed) throw new Error('closed'); };
    worker.rpc = {
      closed: false,
      request: (method, params) => {
        if (method === 'tools/list' && !worker.muteDiscovery) return Promise.resolve({ tools });
        if (params.name === 'open_colab_browser_connection') return Promise.resolve({ content: [] });
        return new Promise((resolve, reject) => worker.sent.push({ name: params.name || method, resolve, reject }));
      },
      close() { this.closed = true; for (const item of worker.sent) item.reject(new Error('Closed')); },
    };
    workers.push(worker); return worker;
  } });
  const session = service.bind({ url }); session.threadId = 'keepalive-thread';
  let nextId = 0;
  const tool = async (name, args) => {
    const id = ++nextId;
    await service.onCodex({ id, method: 'item/tool/call', params: { threadId: session.threadId, tool: name, arguments: args } });
    return replies.get(id);
  };
  const call = name => tool('colab_call_tool', { name, arguments: {} });
  const connect = async (owner = {}) => { await service.connect(session, () => {}, owner); session.allowExecution = true; return workers.at(-1); };
  return { service, session, workers, call, tool, connect };
}

test('a cell longer than the wait keeps the notebook and its result can be collected later', async () => {
  const { service, session, workers, call, connect } = fixture();
  try {
    const worker = await connect();
    const first = await call('run_code_cell');
    assert.equal(first.success, true);
    assert.match(text(first), /vẫn đang chạy.*wait_for_running_cell/s);
    assert.equal(worker.closed, undefined);
    assert.equal(session.connected, true);
    assert.equal(session.allowExecution, true);
    assert.equal(session.pendingTools, 0);

    // Reads still pass, a second run does not.
    const read = call('get_cells'); await settle();
    assert.equal(worker.sent.at(-1).name, 'get_cells');
    worker.sent.at(-1).resolve({ content: [{ type: 'text', text: 'cells' }] });
    assert.equal((await read).success, true);
    const again = await call('run_code_cell');
    assert.equal(again.success, false);
    assert.match(text(again), /Chưa gửi run_code_cell/);
    assert.equal(worker.sent.filter(item => item.name === 'run_code_cell').length, 1);

    assert.match(text(await call('wait_for_running_cell')), /vẫn đang chạy/);
    const waiting = call('wait_for_running_cell'); await settle();
    worker.sent[0].resolve({ content: [{ type: 'text', text: 'epoch 1 done' }] });
    const done = await waiting;
    assert.equal(done.success, true);
    assert.equal(done.contentItems.at(-1).text, 'epoch 1 done');
    assert.match(text(await call('wait_for_running_cell')), /Không có cell nào/);

    const next = call('run_code_cell'); await settle();
    worker.sent.at(-1).resolve({ content: [{ type: 'text', text: 'ran' }] });
    assert.equal(text(await next), 'ran');
    assert.equal(workers.length, 1);
  } finally { await service.close(); }
});

test('the wait tool is listed for every chat and needs no execution permission', async () => {
  const { service, session, tool, call, connect } = fixture();
  try {
    await connect();
    const listed = JSON.parse(text(await tool('colab_list_tools', {})));
    assert.deepEqual(listed.tools.map(item => item.name), [...tools.map(item => item.name), 'wait_for_running_cell']);
    assert.equal(session.toolCache.tools.length, tools.length);
    session.allowExecution = false;
    assert.equal((await call('wait_for_running_cell')).success, true);
    assert.match(text(await call('run_code_cell')), /Execution is disabled/);
  } finally { await service.close(); }
  const idle = fixture();
  try { assert.match(text(await idle.call('wait_for_running_cell')), /Kết nối notebook/); assert.equal(idle.workers.length, 0); }
  finally { await idle.service.close(); }
});

test('a slow read keeps the notebook, a slow edit also blocks repeats until it is resolved', async () => {
  const { service, session, call, connect } = fixture();
  try {
    const worker = await connect();
    const read = await call('get_cells');
    assert.equal(read.success, false); assert.match(text(read), /vẫn giữ nguyên/);
    const edit = await call('add_code_cell');
    assert.match(text(edit), /Đã gửi add_code_cell.*chưa rõ kết quả/);
    assert.match(text(await call('add_code_cell')), /Chưa gửi add_code_cell/);
    assert.match(text(await call('run_code_cell')), /Chưa gửi run_code_cell/);
    assert.equal(worker.sent.filter(item => item.name !== 'get_cells').length, 1);
    assert.equal(session.connected, true);
    worker.sent.find(item => item.name === 'add_code_cell').resolve({ content: [] });
    await settle();
    const next = call('add_code_cell'); await settle();
    worker.sent.at(-1).resolve({ content: [] });
    assert.equal((await next).success, true);
  } finally { await service.close(); }
});

test('calls queued too long behind a cell are never sent', async () => {
  const { service, call, connect } = fixture({ queue: 10 });
  try {
    const worker = await connect();
    const [run, read, edit] = await Promise.all([call('run_code_cell'), call('get_cells'), call('add_code_cell')]);
    assert.match(text(run), /vẫn đang chạy/);
    for (const result of [read, edit]) { assert.equal(result.success, false); assert.match(text(result), /Chưa gửi/); }
    assert.deepEqual(worker.sent.map(item => item.name), ['run_code_cell']);
  } finally { await service.close(); }
});

test('discovery delayed by a long cell reuses the tools of this connection', async () => {
  const { service, session, call, connect } = fixture({ execution: 1000, getCells: 500 });
  try {
    const worker = await connect();
    worker.muteDiscovery = true;
    session.toolCache = null;
    const read = call('get_cells');
    await new Promise(resolve => setTimeout(resolve, 60));
    worker.sent.find(item => item.name === 'get_cells').resolve({ content: [{ type: 'text', text: 'cells' }] });
    assert.equal(text(await read), 'cells');
    assert.equal((await service.status(session)).connected, true);
    await assert.rejects(service.listTools(session, { refresh: true }), { code: 'COLAB_BUSY' });
  } finally { await service.close(); }
});

test('connecting again replaces a notebook that stopped answering', async () => {
  const hung = fixture();
  try {
    const owner = {}, worker = await hung.connect(owner);
    worker.muteDiscovery = true;
    await hung.connect(owner);
    assert.equal(worker.closed, true); assert.equal(hung.workers.length, 2); assert.equal(hung.session.connected, true);
  } finally { await hung.service.close(); }
  const stuck = fixture();
  try {
    const owner = {}, worker = await stuck.connect(owner);
    await stuck.call('run_code_cell');
    await stuck.connect(owner);
    assert.equal(worker.closed, true); assert.equal(stuck.workers.length, 2);
  } finally { await stuck.service.close(); }
});

test('Stop ends the wait for a cell, keeps the notebook and keeps the result', async () => {
  const { service, session, call, connect } = fixture({ execution: 60_000 });
  try {
    const worker = await connect();
    session.busy = true; session.turnId = 'turn';
    const run = call('run_code_cell'); await settle();
    assert.equal(session.pendingTools, 1);
    await service.interrupt(session);
    assert.match(text(await run), /vẫn đang chạy/);
    assert.equal(session.pendingTools, 0);
    assert.equal(session.connected, true);
    session.busy = false; session.turnId = null; session.stoppingTurn = null;
    worker.sent[0].resolve({ content: [{ type: 'text', text: 'finished' }] });
    assert.equal((await call('wait_for_running_cell')).contentItems.at(-1).text, 'finished');
  } finally { await service.close(); }
});

test('a late policy notice locks the notebook and a late disconnect closes it', async () => {
  const blocked = fixture();
  try {
    const worker = await blocked.connect();
    await blocked.call('run_code_cell');
    worker.sent[0].resolve({ isError: true, content: [{ type: 'text', text: 'This account has been blocked from accessing Colab runtimes.' }] });
    await settle();
    assert.equal(blocked.session.accessError.code, 'COLAB_ACCESS_BLOCKED');
    assert.equal(blocked.session.allowExecution, false);
    assert.equal(worker.closed, true);
  } finally { await blocked.service.close(); }
  const lost = fixture();
  try {
    const worker = await lost.connect();
    await lost.call('run_code_cell');
    worker.sent[0].reject(Object.assign(new Error('gone'), { code: 'COLAB_DISCONNECTED' }));
    await settle();
    assert.equal(worker.closed, true);
    assert.equal(lost.session.connected, false);
    assert.equal(lost.session.allowExecution, false);
    assert.match(text(await lost.call('get_cells')), /Bấm "Kết nối notebook"/);
    assert.equal(lost.workers.length, 1, 'only the user may open a new connection');
  } finally { await lost.service.close(); }
});

test('a timeout reported by Colab keeps the notebook and requires a read before repeating', async () => {
  const { service, session, call, connect } = fixture();
  try {
    const worker = await connect();
    const run = call('run_code_cell'); await settle();
    worker.sent[0].resolve({ isError: true, content: [{ type: 'text', text: 'MCP error -32001: Timed out while waiting for a response to ClientRequest.' }] });
    assert.match(text(await run), /Colab báo hết thời gian chờ.*MCP error -32001.*vẫn giữ nguyên/);
    assert.equal(session.connected, true); assert.equal(session.allowExecution, true);
    assert.match(text(await call('run_code_cell')), /Chưa gửi run_code_cell/);
    assert.equal(worker.sent.length, 1);
    const read = call('get_cells'); await settle();
    worker.sent[1].resolve({ content: [{ type: 'text', text: 'cells' }] }); await read;
    const again = call('run_code_cell'); await settle();
    worker.sent[2].resolve({ content: [{ type: 'text', text: 'ran' }] });
    assert.equal(text(await again), 'ran');
  } finally { await service.close(); }
});

test('a wait that arrives after Stop does not hold the chat', async () => {
  const { service, session, call, connect } = fixture();
  try {
    await connect(); await call('run_code_cell');
    session.turnId = session.stoppingTurn = 'turn';
    const waited = await call('wait_for_running_cell');
    assert.equal(waited.success, false); assert.match(text(waited), /đã kết thúc/);
  } finally { await service.close(); }
});

test('an oversized reply fails alone', async () => {
  const { service, session, call, connect } = fixture();
  try {
    const worker = await connect();
    const read = call('get_cells'); await settle();
    worker.sent[0].reject(Object.assign(new Error('large'), { code: 'COLAB_OUTPUT_TOO_LARGE' }));
    assert.match(text(await read), /8 MiB.*vẫn giữ nguyên/);
    const run = call('run_code_cell'); await settle();
    worker.sent[1].reject(Object.assign(new Error('large'), { code: 'COLAB_OUTPUT_TOO_LARGE' }));
    assert.match(text(await run), /Cell đã chạy xong, không chạy lại/);
    assert.equal(session.connected, true); assert.equal(worker.closed, undefined);
  } finally { await service.close(); }
});

test('a dropped sidebar gets its notebook back, another sidebar or a late return does not', async () => {
  const panel = { panelId: 'panel-one-0123456789' };
  const { service, session, workers, call, connect } = fixture();
  try {
    const worker = await connect(panel);
    service.holdConnection(session, panel, 1000);
    assert.equal(worker.closed, undefined);
    assert.match(text(await call('run_code_cell')), /sidebar đang nối lại/);
    assert.equal(worker.sent.length, 0);
    service.adoptConnection(session, { panelId: 'panel-two-0123456789' });
    assert.equal(session.connectionOwner, panel);
    const returned = { panelId: panel.panelId };
    service.adoptConnection(session, returned);
    assert.equal(session.connectionOwner, returned);
    assert.equal(session.connectionHold, null);
    assert.equal(session.allowExecution, true);
    service.release(session, panel);
    assert.equal(session.connected, true, 'the replaced socket no longer owns the notebook');

    service.holdConnection(session, returned, 10);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(session.connected, false); assert.equal(worker.closed, true);
    assert.equal(workers.length, 1);
  } finally { await service.close(); }
  const old = fixture();
  try {
    const owner = {}, worker = await old.connect(owner);
    old.service.holdConnection(old.session, owner);
    assert.equal(worker.closed, true, 'an older extension without a panel ID is released at once');
  } finally { await old.service.close(); }
});
