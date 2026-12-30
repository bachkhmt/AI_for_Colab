import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chooseFolder, folderDialogCommand } from '../bridge/folder-dialog.mjs';

const script = code => () => ({ command: process.execPath, args: ['-e', code] });
const run = (code, options) => chooseFolder(undefined, { platform: 'darwin', command: script(code), ...options });

test('folder dialog returns the chosen path, null for Cancel and a clear message for failures', async () => {
  assert.equal(await run("console.log('/Users/ban/Dự án/repo/')"), '/Users/ban/Dự án/repo');
  assert.equal(await run("console.log('/')"), '/');
  for (const platform of ['darwin', 'win32']) assert.equal(await run('console.log()', { platform }), null);
  await assert.rejects(run("console.error('boom'); process.exit(1)"), /Nhập đường dẫn trực tiếp/);
  await assert.rejects(chooseFolder(undefined, { platform: 'darwin', command: () => ({ command: '/missing/dialog', args: [] }) }), /Nhập đường dẫn trực tiếp/);
  await assert.rejects(chooseFolder(undefined, { platform: 'linux' }), /chưa hỗ trợ/);
});

test('only one folder dialog opens, and it closes with its sidebar or after the time limit', async () => {
  const wait = 'setInterval(() => {}, 1000)', closed = new AbortController();
  const first = run(wait, { signal: closed.signal });
  await assert.rejects(run(wait), /đang mở/);
  setTimeout(() => closed.abort(), 100); assert.equal(await first, null);
  assert.equal(await run(wait, { timeoutMs: 100 }), null);
});

test('the starting folder must exist and is never part of the script text', async t => {
  const prefix = process.platform === 'win32' ? "folder 'quote' $(x) " : 'folder "quote" $(x) ';
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix)); t.after(() => rm(directory, { recursive: true, force: true }));
  const starts = [], command = start => { starts.push(start); return script('')(); };
  for (const value of [directory, path.join(directory, 'missing'), 'relative', 'a\0b', undefined]) await chooseFolder(value, { platform: 'darwin', command });
  assert.deepEqual(starts, [directory, undefined, undefined, undefined, undefined]);
  const mac = folderDialogCommand(directory, 'darwin'), windows = folderDialogCommand(directory, 'win32');
  assert.equal(mac.args.at(-1), directory); assert.equal(mac.args.slice(0, -1).some(arg => arg.includes(directory)), false);
  assert.equal(windows.env.COLAB_FOLDER_START, directory); assert.equal(windows.args.some(arg => arg.includes(directory)), false);
});
