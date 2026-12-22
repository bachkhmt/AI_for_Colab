import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createOpenCodeV2Client } from '../bridge/opencode-v2-client.mjs';
import { OpenCodeRuntime } from '../bridge/opencode-runtime.mjs';

async function serverAt(t, handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Basic fixture');
      let body = ''; for await (const chunk of req) body += chunk;
      const request = { url: new URL(req.url, 'http://localhost'), method: req.method, body: body ? JSON.parse(body) : undefined };
      requests.push(request);
      const value = await handler(request, res);
      if (!res.headersSent) { res.writeHead(value === undefined ? 204 : 200, { 'Content-Type': 'application/json' }); res.end(value === undefined ? undefined : JSON.stringify(value)); }
    } catch (error) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: error.message })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { options: { baseUrl: `http://127.0.0.1:${server.address().port}`, directory: 'C:/private/notebook-workspace', headers: { Authorization: 'Basic fixture' } }, requests };
}

test('OpenCode v2 catalog translates enabled models, connected providers and variants', async t => {
  const { options, requests } = await serverAt(t, ({ url }) => {
    assert.equal(url.searchParams.get('location[directory]'), 'C:/private/notebook-workspace');
    if (url.pathname === '/api/provider') return { data: [{ id: 'ready', name: 'Ready', activation: 'enabled' }, { id: 'off', activation: 'disabled' }] };
    if (url.pathname === '/api/model/default') return { data: { id: 'family/model', providerID: 'ready' } };
    return { data: [
      { id: 'family/model', providerID: 'ready', enabled: true, capabilities: { tools: true }, variants: [{ id: 'high' }] },
      { id: 'hidden', providerID: 'ready', enabled: false, capabilities: { tools: true }, variants: [] },
    ] };
  });
  const client = createOpenCodeV2Client(options, {});
  const { data } = await client.provider.list();
  assert.deepEqual(data.connected, ['ready']);
  assert.deepEqual(Object.keys(data.all[0].models), ['family/model']);
  assert.equal(data.all[0].models['family/model'].capabilities.toolcall, true);
  assert.deepEqual(Object.keys(data.all[0].models['family/model'].variants), ['high']);
  assert.equal((await client.config.get()).data.model, 'ready/family/model');
  assert.equal(requests.length, 3);
});

test('OpenCode v2 prompt admits one message, preserves files and handles completion before HTTP acknowledgement', async t => {
  const runtime = { turn: {} };
  const { options, requests } = await serverAt(t, ({ url, body }) => {
    if (url.pathname === '/api/session') {
      assert.equal(body.agent, 'colab-sidebar');
      assert.deepEqual(body.permissions.map(rule => rule.action), ['*', 'notebook_colab_list_tools', 'notebook_colab_call_tool']);
      assert.equal(body.permissions[0].effect, 'deny');
      return { data: { id: 'session' } };
    }
    if (url.pathname.endsWith('/prompt')) { runtime.turn.completeV2(); return { data: { id: 'accepted' } }; }
  });
  const client = createOpenCodeV2Client(options, runtime);
  await client.session.create({ title: 'Notebook', permission: [{ permission: '*', pattern: '*', action: 'deny' },
    ...['notebook_colab_list_tools', 'notebook_colab_call_tool'].map(permission => ({ permission, pattern: '*', action: 'allow' }))] });
  await client.session.prompt({ sessionID: 'session', model: { providerID: 'ready', modelID: 'family/model' }, variant: 'high',
    parts: [{ type: 'text', text: 'Đọc notebook' }, { type: 'file', url: 'data:image/png;base64,YQ==' }] }, { signal: new AbortController().signal });
  assert.equal(requests.filter(request => request.url.pathname.endsWith('/prompt')).length, 1);
  assert.deepEqual(requests.at(-1).body, { text: 'Đọc notebook', files: [{ uri: 'data:image/png;base64,YQ==' }] });
  assert.deepEqual(requests.find(request => request.url.pathname.endsWith('/model')).body.model, { id: 'family/model', providerID: 'ready', variant: 'high' });
});

test('OpenCode v2 SSE decodes Unicode and double-encoded native events', async t => {
  const event = { type: 'session.text.delta', data: { sessionID: 'session', delta: 'Tiếng Việt' } };
  const { options } = await serverAt(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('event: message\r\ndata: ' + JSON.stringify(JSON.stringify(event)) + '\r\n\r\n');
  });
  const { stream } = await createOpenCodeV2Client(options, {}).event.subscribe({}, { signal: new AbortController().signal });
  const seen = []; for await (const item of stream) seen.push(item);
  assert.deepEqual(seen, [event]);
});

test('OpenCode v2 events stay scoped and reconcile final text without repeating streamed tokens', () => {
  const runtime = new OpenCodeRuntime('/unused'); runtime.apiVersion = 2; runtime.threadId = 'session';
  let completed = false;
  const turn = runtime.turn = { id: 'turn', texts: new Map(), completeV2: () => { completed = true; } };
  const events = []; runtime.on('message', event => events.push(event));
  for (const sessionID of ['foreign', 'session']) runtime.onEvent({ type: 'session.text.delta', data: { sessionID, assistantMessageID: 'answer', ordinal: 0, delta: 'Hello' } }, turn);
  runtime.onEvent({ type: 'session.text.ended', data: { sessionID: 'session', assistantMessageID: 'answer', ordinal: 0, text: 'Hello' } }, turn);
  runtime.onEvent({ type: 'session.execution.failed', data: { sessionID: 'session', error: { message: 'Provider failed' } } }, turn);
  assert.equal(events.filter(event => event.method === 'item/agentMessage/delta').length, 1);
  assert.equal(events.find(event => event.method === 'item/completed').params.item.text, 'Hello');
  assert.equal(completed, true); assert.equal(turn.error.message, 'Provider failed');
});
