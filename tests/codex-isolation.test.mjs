import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodexRuntime } from '../bridge/runtime.mjs';
import { untrustedProjects } from '../bridge/project-chat.mjs';

const fake = fileURLToPath(new URL('./helpers/fake-codex.mjs', import.meta.url));

async function start(t, config) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-isolation-'));
  const log = path.join(directory, 'starts.log');
  Object.assign(process.env, { FAKE_CODEX_LOG: log, FAKE_CODEX_CONFIG: typeof config === 'string' ? config : config ? JSON.stringify(config) : '' });
  const codex = new CodexRuntime({ command: async () => ({ command: process.execPath, args: [fake] }) });
  const exits = [];
  codex.on('exit', code => exits.push(code));
  t.after(async () => {
    codex.close(); delete process.env.FAKE_CODEX_LOG; delete process.env.FAKE_CODEX_CONFIG;
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const starts = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).filter(arg => arg !== '-c'));
  return { codex, exits, starts };
}

test('every thread is opened with the MCP servers of that moment disabled', async t => {
  const { codex, exits, starts } = await start(t, { config: { mcp_servers: { plain: {}, 'with.dot': { command: 'x' }, 'quo"te': {} } } });
  const mcp_servers = { plain: { enabled: false }, 'with.dot': { enabled: false }, 'quo"te': { enabled: false } };
  for (const method of ['thread/start', 'thread/resume', 'thread/fork']) {
    assert.deepEqual(await codex.request(method, { config: { web_search: 'disabled' } }), { method, config: { web_search: 'disabled', mcp_servers } });
  }
  const [args, ...more] = await starts();
  assert.deepEqual(more, [], 'one Codex process is enough');
  for (const value of ['features.shell_tool=false', 'features.plugins=false', 'features.apps=false']) assert.ok(args.includes(value), value);
  assert.deepEqual(exits, []);
});

test('a chat is not opened when the MCP servers cannot be read, other requests still work', async t => {
  for (const config of [null, { unexpected: true }]) {
    const { codex } = await start(t, config);
    await assert.rejects(codex.request('thread/start', {}), error => /MCP/.test(error.message) && !/CONFIG_SENTINEL/.test(error.message));
    assert.equal((await codex.request('model/list', {})).method, 'model/list');
  }
});

test('a Codex that exits does not quote its output, which can repeat a line of config.toml', async t => {
  const { codex } = await start(t, 'broken');
  await assert.rejects(codex.request('model/list', {}), error => /config\.toml/.test(error.message) && !/CONFIG_SENTINEL/.test(error.message));
});

test('a crash while the MCP servers are read is reported as a crash', async t => {
  const { codex } = await start(t, 'exits on read');
  await assert.rejects(codex.request('thread/start', {}), /Codex đã thoát/);
});

test('the late exit of a replaced Codex does not disturb the new one', async t => {
  const { codex, exits, starts } = await start(t, { config: {} });
  await codex.request('model/list', {});
  const replaced = codex.rpc;
  const gone = new Promise(resolve => replaced.child.once('exit', resolve));
  replaced.close();
  await codex.request('model/list', {});
  await gone;
  await codex.request('model/list', {});
  assert.equal((await starts()).length, 2);
  assert.deepEqual(exits, []);
});

test('closing while the executable is still being located starts no process', async t => {
  const { codex, starts } = await start(t, { config: {} });
  const command = codex.command;
  let located;
  codex.command = () => new Promise(resolve => { located = () => resolve(command()); });
  const request = codex.request('model/list', {});
  codex.close(); located();
  await assert.rejects(request, /hủy/);
  await assert.rejects(starts(), { code: 'ENOENT' });
});

test('a folder and all its parents are untrusted', () => {
  const directory = path.resolve('/a/b');
  assert.deepEqual(Object.keys(untrustedProjects(directory)), [directory, path.dirname(directory), path.parse(directory).root]);
});
