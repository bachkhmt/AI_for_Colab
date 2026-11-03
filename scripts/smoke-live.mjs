import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { ColabWorker, CodexRuntime } from '../bridge/runtime.mjs';
import { dynamicTools } from '../bridge/policy.mjs';
import { fakeColab } from '../tests/fake-colab.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const worker = new ColabWorker(root);
const codex = new CodexRuntime();
let frontend;
try {
  await Promise.all([worker.start(), codex.start()]);
  const before = await worker.request('tools/list');
  assert.deepEqual(before.tools.map(tool => tool.name), ['open_colab_browser_connection']);
  const open = once(worker, 'message');
  const connecting = worker.request('tools/call', { name: 'open_colab_browser_connection', arguments: {} });
  const [browserRequest] = await open;
  assert.equal(browserRequest.method, 'browser/open');
  frontend = await fakeColab(browserRequest.params.url);
  const connected = await connecting;
  assert.equal(connected.structuredContent?.result, true);
  const { tools } = await worker.request('tools/list');
  assert.ok(tools.some(tool => tool.name === 'list_cells'));
  const cells = await worker.request('tools/call', { name: 'list_cells', arguments: {} });
  assert.match(cells.content[0].text, /sidebar test/);
  console.log('PASS: Google Colab MCP proxy handshake, dynamic discovery, and read call (simulated Colab frontend).');

  const [account, models] = await Promise.all([codex.request('account/read', { refreshToken: false }), codex.request('model/list', {})]);
  assert.ok(account.account, 'Run codex login first');
  assert.ok(models.data.length);
  console.log(`PASS: Real Codex app-server initialized, signed in, ${models.data.length} models available.`);
  if (process.argv.includes('--turn')) {
    const { thread } = await codex.request('thread/start', {
      cwd: root, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
      developerInstructions: 'For this smoke test, call colab_list_tools, then use colab_call_tool to call list_cells with empty arguments. Include the exact cell text in the final answer. Only use the test notebook tools.',
      dynamicTools: dynamicTools(),
    });
    const seen = new Set();
    let responseText = '';
    const completed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Codex turn timed out')), 120_000);
      codex.on('message', async message => {
        const { method, id, params = {} } = message;
        try {
          if (method === 'item/tool/call') {
            seen.add(params.tool);
            const result = params.tool === 'colab_list_tools' ? await worker.request('tools/list') : await worker.request('tools/call', params.arguments);
            codex.rpc.reply(id, { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] });
          } else if (id !== undefined && method) codex.rpc.rejectRequest(id, 'Not supported in smoke test');
          if (method === 'item/agentMessage/delta') responseText += params.delta;
          if (method === 'turn/completed') { clearTimeout(timer); resolve(params.turn); }
        } catch (error) { clearTimeout(timer); reject(error); }
      });
    });
    await codex.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Read the test notebook. Return the exact content of cell 0.', text_elements: [] }] });
    const turn = await completed;
    assert.equal(turn.status, 'completed', JSON.stringify(turn.error));
    assert.ok(seen.has('colab_list_tools') && seen.has('colab_call_tool'), `Tools called: ${[...seen]}`);
    assert.match(responseText, /sidebar test/);
    console.log('PASS: Real Codex turn called both notebook tools and streamed the cell content back.');
  }
} finally {
  frontend?.socket.close(); worker.close(); codex.close();
}
