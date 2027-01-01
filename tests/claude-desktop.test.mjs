import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { ClaudeRuntime, claudeCommand } from '../bridge/claude-runtime.mjs';
import { claudeDesktopCommand, claudeDesktopSupported, openClaudeDesktop } from '../bridge/claude-desktop.mjs';

const url = 'https://colab.research.google.com/drive/claude-desktop';
const helper = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));
const id = '00000000-0000-4000-8000-000000000001';
const bound = () => {};

async function setup(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'claude-desktop-')));
  const directory = path.join(root, 'my-repo'), configDir = path.join(root, 'claude');
  let stateDir = path.join(root, 'state');
  await mkdir(directory); await mkdir(stateDir);
  const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = configDir;
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => { throw new Error('Codex must stay idle'); };
  const services = [], runtimes = [], opened = [];
  const options = { open: async sessionId => { opened.push({ sessionId, running: runtimes.some(runtime => runtime.process) }); } };
  // The real CLI keeps the transcript in its own store, under the folder where the chat started.
  const record = async (cwd, sessionId, title) => {
    const folder = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    const entry = (type, uuid, parentUuid, content) => JSON.stringify({ type, uuid, parentUuid, cwd, entrypoint: 'sdk-cli', isSidechain: false,
      message: { role: type, ...(type === 'assistant' ? { stop_reason: 'end_turn' } : {}), content } });
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, sessionId + '.jsonl');
    await writeFile(file, [...(title ? [JSON.stringify({ type: 'custom-title', customTitle: title, sessionId })] : []), entry('user', 'u1', null, 'Question kept by the CLI'),
      entry('assistant', 'a1', 'u1', [{ type: 'text', text: 'Answer kept by the CLI' }])].join('\n') + '\n');
    return file;
  };
  const start = async () => {
    const service = new SidebarService(path.join(root, 'unused'), { stateDir, codex, openDesktop: sessionId => options.open(sessionId), claudeFactory: (cwd, extra) => {
      const runtime = new ClaudeRuntime(cwd, { ...extra, command: async () => ({ command: process.execPath, args: [helper] }) });
      runtimes.push(runtime); return runtime;
    } });
    services.push(service); await service.load();
    const session = await service.open({ url }), errors = [];
    service.on('event', event => { if (event.type === 'error') errors.push(event.message); });
    if (service.provider(session) !== 'claude') await service.selectProvider(session, 'claude');
    const say = async text => {
      await service.send(session, text, 'big'); await service.runtime(session).turnTask;
      await new Promise(resolve => setImmediate(resolve)); await service.saveChain;
      return session.messages.filter(message => message.role === 'assistant').at(-1)?.text;
    };
    return { service, session, errors, say, workspace: path.resolve(service.chatWorkspace(session)) };
  };
  t.after(async () => {
    for (const service of services) await service.close();
    await Promise.all(runtimes.map(runtime => runtime.turnTask));
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { root, directory, opened, options, record, start, useState: value => { stateDir = value; }, stateDir };
}
const exists = file => access(file).then(() => true, () => false);
const launched = folder => exists(path.join(folder, 'launches.jsonl'));

test('a new Claude project chat runs in the project, and its private files stay out of it', async t => {
  const { directory, start } = await setup(t);
  const { service, session, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await say('hello');
  const workspace = path.resolve(service.chatWorkspace(session));
  assert.equal(await launched(directory), true); assert.equal(await launched(workspace), false);
  const [launch] = (await readFile(path.join(directory, 'launches.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const config = launch.args[launch.args.indexOf('--mcp-config') + 1];
  assert.equal(path.dirname(config), workspace, 'the file with the notebook token is never in the project');
  await service.runtime(session).stopProcess();
  assert.equal(await say('history'), 'hello|history', 'the next process finds the session again');
});

test('a Claude chat without a project keeps its private folder', async t => {
  const { start } = await setup(t);
  const { service, session, say } = await start();
  await say('hello');
  assert.equal(await launched(path.resolve(service.chatWorkspace(session))), true);
});

// A project chat from before chats ran in their project: its session is in the bridge's private folder.
async function oldChat({ directory, record, start }, { linked = value => value, title } = {}) {
  const sidebar = await start();
  await sidebar.service.openProjectChat(sidebar.session, { directory }, bound);
  sidebar.session.threadId = id;
  const workspace = linked(path.resolve(sidebar.service.chatWorkspace(sidebar.session)));
  await mkdir(workspace, { recursive: true }); // The CLI has run there.
  const file = await record(workspace, id, title);
  return { ...sidebar, workspace, file, before: await readFile(file, 'utf8') };
}
const launches = async folder => (await readFile(path.join(folder, 'launches.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).args);
const titles = async folder => (await readFile(path.join(folder, 'titles.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line).title);

test('the next message moves an older project chat into its project with its context', async t => {
  const setupResult = await setup(t), { directory, opened, record, start } = setupResult;
  await writeFile(path.join(directory, 'README.md'), 'Project context');
  const { service, session, errors, say, workspace, file, before } = await oldChat(setupResult);
  await assert.rejects(service.openClaudeDesktop(session, bound), /Gửi một tin nhắn để chuyển/, 'the app would file it under the wrong folder');
  const events = []; service.on('event', event => events.push(event));
  assert.match(await say('project README.md'), /Project context/, 'tools work in the turn that moves the chat');
  const moved = session.threadId, work = events.findIndex(event => event.type === 'work');
  assert.equal(events[work].threadId, moved);
  assert.ok(events.slice(0, work).some(event => event.type === 'state' && event.session.threadId === moved), 'the sidebar learns the new ID before the first activity');
  assert.notEqual(moved, id); assert.deepEqual(errors, []);
  assert.equal(await launched(workspace), false);
  const [args] = await launches(directory);
  assert.deepEqual([args[args.indexOf('--resume') + 1], args.includes('--fork-session'), args[args.indexOf('--session-id') + 1]], [file, true, moved]);
  assert.equal(await readFile(file, 'utf8'), before, 'the original stays as it was');
  assert.equal((await service.store.read(session.key)).threadId, moved);
  await service.close();
  const second = await start();
  assert.match(await second.say('history'), /Question kept by the CLI\|Answer kept by the CLI\|project README\.md\|history/);
  assert.equal(second.session.threadId, moved); assert.equal((await launches(directory)).at(-1).includes('--fork-session'), false, 'it moves only once');
  await record(directory, moved);
  await second.service.openClaudeDesktop(second.session, bound);
  assert.deepEqual(opened.map(item => item.sessionId), [moved]);
});

test('a move that is stopped before Claude answers keeps the old session for the next try', async t => {
  const setupResult = await setup(t), { directory } = setupResult;
  const { service, session, errors, say } = await oldChat(setupResult);
  await service.send(session, 'wait', 'big'); await service.interrupt(session); await service.runtime(session).turnTask;
  assert.equal(session.threadId, id);
  await service.runtime(session).stopProcess();
  assert.match(await say('history'), /Answer kept by the CLI/); assert.notEqual(session.threadId, id);
  assert.deepEqual(errors, []); assert.equal((await launches(directory)).at(-1).includes('--fork-session'), true);
});

test('a move whose original disappears starts once, not again after every restart', async t => {
  const setupResult = await setup(t), { directory } = setupResult;
  const { service, session, errors, say, file } = await oldChat(setupResult);
  await service.send(session, 'wait', 'big'); await service.interrupt(session); await service.runtime(session).turnTask;
  await service.runtime(session).stopProcess(); await rm(file);
  await say('fresh'); assert.match(errors.join(), /ngữ cảnh mới/); errors.length = 0;
  await service.runtime(session).stopProcess();
  assert.equal(await say('history'), 'fresh|history'); assert.deepEqual(errors, []);
  assert.equal((await launches(directory)).at(-1).includes('--fork-session'), false);
});

test('an unreadable Claude store still lets a chat move on with the sidebar history', async t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('needs POSIX permissions');
  const setupResult = await setup(t), { root } = setupResult;
  const { service, session, workspace } = await oldChat(setupResult);
  session.messages.push({ id: 'kept', role: 'user', text: 'Kept in the sidebar' });
  const folder = path.join(root, 'claude/projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await chmod(folder, 0);
  try { await service.handoffChat(session, 'claude', bound); } finally { await chmod(folder, 0o700); }
  assert.match(JSON.stringify(session.handoff), /Kept in the sidebar/);
});

test('an older project chat is also found through a linked state folder', async t => {
  const setupResult = await setup(t), { root, stateDir, useState } = setupResult;
  await symlink(stateDir, path.join(root, 'linked')); useState(path.join(root, 'linked'));
  const { say } = await oldChat(setupResult, { linked: value => value.replace(path.join(root, 'linked'), stateDir) });
  assert.match(await say('history'), /Answer kept by the CLI/);
});

test('a chat is named after its notebook and first message, and a name the user chose is kept', async t => {
  const setupResult = await setup(t), { directory, start } = setupResult;
  const { service, session, say } = await start();
  service.bind({ url, title: 'Knee MRI.ipynb - Colab' });
  await service.openProjectChat(session, { directory }, bound);
  await say('Vẽ  ảnh\nkhớp gối'); await say('second');
  await service.runtime(session).stopProcess(); await say('third');
  assert.deepEqual(await titles(directory), ['Knee MRI · Vẽ ảnh khớp gối'], 'once, also after the process restarts');
  assert.doesNotMatch(JSON.stringify(await launches(directory)), /khớp gối|Knee/, 'chat text never reaches the command line');
  await service.handoffChat(session, 'claude', bound);
  await say('Tiếp tục công việc đang dở');
  assert.equal((await titles(directory)).at(-1), 'Knee MRI · Vẽ ảnh khớp gối', 'a compact chat keeps the topic instead of the prepared message');
  await service.close();
});

test('moving an older chat names it unless the user already did', async t => {
  for (const title of [undefined, 'My own name']) {
    const setupResult = await setup(t), { directory } = setupResult;
    const { service, say } = await oldChat(setupResult, { title });
    await say('hello');
    assert.deepEqual(await titles(directory), title ? [] : ['Colab notebook · hello']);
    await service.close();
  }
});

test('moving a project chat to another provider reads the history kept for the project folder', async t => {
  const { directory, record, start } = await setup(t);
  const { service, session, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await say('hello'); await record(directory, session.threadId);
  await service.handoffChat(session, 'claude', bound);
  assert.match(JSON.stringify(session.handoff), /Answer kept by the CLI/);
});

test('a project folder that disappears is named in the error instead of a missing CLI', async t => {
  const { root, directory, start } = await setup(t);
  const { service, session, errors, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await say('hello'); await service.runtime(session).stopProcess();
  await rename(directory, path.join(root, 'renamed'));
  await say('again').catch(error => errors.push(error.message));
  assert.match(errors.join(), /thư mục dự án/); assert.doesNotMatch(errors.join(), /cài/i);
});

test('opening in Claude desktop ends the idle process first, and the sidebar continues the same session', async t => {
  const { directory, opened, options, record, start } = await setup(t);
  const { service, session, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await assert.rejects(service.openClaudeDesktop(session, bound), /Gửi một tin nhắn/);
  await say('hello'); await record(directory, session.threadId);
  const thread = session.threadId;
  let release; const held = new Promise(resolve => { release = resolve; });
  const open = options.open; options.open = async sessionId => { await open(sessionId); await held; };
  const opening = service.openClaudeDesktop(session, bound);
  await assert.rejects(service.send(session, 'too early', 'big'), /đang chuyển/, 'no turn may start while the app takes the session');
  await assert.rejects(service.openClaudeDesktop(session, bound), /đang chuyển|Chờ/);
  release(); await opening;
  assert.deepEqual(opened, [{ sessionId: thread, running: false }]);
  options.open = open;
  assert.equal(await say('history'), 'hello|history'); assert.equal(session.threadId, thread);
});

test('opening after a quick tab change waits for the previous process, and a changed tab stops it', async t => {
  const { root, opened, record, start } = await setup(t);
  await mkdir(path.join(root, 'state/workspace'), { recursive: true }); await writeFile(path.join(root, 'state/workspace/fake-mode'), 'slow-exit');
  const { service, session, say } = await start();
  await say('hello'); await record(path.resolve(service.chatWorkspace(session)), session.threadId);
  const chat = session.chatId, file = path.join(path.resolve(service.chatWorkspace(session)), `transcript-${session.threadId}.json`);
  await service.createChat(session); await service.selectChat(session, chat);
  await service.openClaudeDesktop(session, () => assert.match(readFileSync(file, 'utf8'), /flushed/, 'the old process has ended before the tab is checked again'));
  assert.equal(opened.length, 1);
});

test('a failed open stays with the sidebar that asked, and changes made meanwhile are saved', async t => {
  const { options, record, start } = await setup(t);
  const { service, session, say } = await start();
  await say('hello'); await record(path.resolve(service.chatWorkspace(session)), session.threadId);
  let fail, launching; const launched = new Promise(resolve => { launching = resolve; });
  options.open = () => new Promise((_, reject) => { fail = () => reject(new Error('Không mở được Claude desktop.')); launching(); });
  const opening = assert.rejects(service.openClaudeDesktop(session, bound), /Không mở được/);
  await launched;
  const other = service.open({ url, title: 'Renamed meanwhile' }, {});
  fail(); await opening;
  assert.equal(await other, session, 'another sidebar can still open the notebook');
  await say('again'); await service.saveChain;
  options.open = async () => { session.messages.at(-1).text = 'changed while opening'; service.markDirty(session); };
  await service.openClaudeDesktop(session, bound); await service.saveChain;
  assert.equal(service.dirtySessions.size, 0);
  assert.equal((await service.store.read(session.key)).messages.at(-1).text, 'changed while opening');
});

test('a project replaced by a link is not used for the next process', async t => {
  const { root, directory, start } = await setup(t);
  const { service, session, errors, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await say('hello'); await service.runtime(session).stopProcess();
  const other = path.join(root, 'other'); await mkdir(other); await rename(directory, path.join(root, 'moved')); await symlink(other, directory);
  await say('again').catch(error => errors.push(error.message));
  assert.match(errors.join(), /dự án đã đổi/); assert.equal(await launched(other), false);
});

test('an unreadable session is reported instead of starting a new one elsewhere', async t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('needs POSIX permissions');
  const { root, directory, record, start } = await setup(t);
  const { service, session, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  session.threadId = id;
  const workspace = path.resolve(service.chatWorkspace(session)); await record(workspace, id);
  const folder = path.join(root, 'claude/projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await chmod(folder, 0); t.after(() => chmod(folder, 0o700).catch(() => {}));
  await assert.rejects(say('again'), /Không đọc được phiên Claude/);
  await chmod(folder, 0o700);
  assert.equal(await launched(directory), false);
});

test('history kept through a linked state folder is still found when the chat moves on', async t => {
  const { root, stateDir, record, start, useState } = await setup(t);
  await symlink(stateDir, path.join(root, 'linked')); useState(path.join(root, 'linked'));
  const { service, session, say } = await start();
  await say('hello'); await record(await realpath(service.chatWorkspace(session)), session.threadId);
  await service.handoffChat(session, 'claude', bound);
  assert.match(JSON.stringify(session.handoff), /Answer kept by the CLI/);
});

test('Windows never falls back to a bare command name, which a project folder could supply', async () => {
  await assert.rejects(claudeCommand({ platform: 'win32', env: { PATH: '' }, home: path.join(os.tmpdir(), 'no-such-home') }), /Chưa tìm thấy Claude Code/);
});

test('opening in Claude desktop is refused while busy, for another provider and after the tab changed', async t => {
  const { opened, options, record, start } = await setup(t);
  const { service, session, say } = await start();
  await say('hello'); await record(path.resolve(service.chatWorkspace(session)), session.threadId);
  await service.send(session, 'wait', 'big');
  await assert.rejects(service.openClaudeDesktop(session, bound), /Chờ/);
  await service.interrupt(session); await service.runtime(session).turnTask;
  await assert.rejects(service.openClaudeDesktop(session, () => { throw new Error('Notebook đã đổi'); }), /Notebook đã đổi/);
  assert.deepEqual(opened, []);
  options.open = async () => { throw new Error('Không mở được Claude desktop.'); };
  await assert.rejects(service.openClaudeDesktop(session, bound), /Không mở được/);
  assert.match(await say('history'), /hello/, 'a failed open does not lock the chat');
  await service.selectProvider(session, 'codex');
  await assert.rejects(service.openClaudeDesktop(session, bound), /Claude/);
});

test('the desktop link only ever holds a session ID, and a failed launch says what to do', async () => {
  assert.deepEqual(['darwin', 'win32', 'linux'].map(claudeDesktopSupported), [true, true, false]);
  assert.deepEqual(claudeDesktopCommand(id, 'darwin'), { command: '/usr/bin/open', args: [`claude://resume?session=${id}`] });
  const windows = claudeDesktopCommand(id, 'win32');
  assert.equal(windows.command, 'powershell.exe'); assert.equal(windows.env.CLAUDE_SESSION_LINK, `claude://resume?session=${id}`);
  assert.doesNotMatch(Buffer.from(windows.args.at(-1), 'base64').toString('utf16le'), /claude:/, 'the link is data, not script text');
  const run = (code, platform = 'darwin') => openClaudeDesktop(id, { platform, command: () => ({ command: process.execPath, args: ['-e', code] }) });
  await run('process.exit(0)');
  await assert.rejects(run('process.exit(1)'), /Cài hoặc cập nhật/);
  await assert.rejects(run('', 'linux'), /chưa hỗ trợ/);
  for (const bad of [id + '&folder=/', '../x', '', undefined, '-a Calculator']) {
    await assert.rejects(openClaudeDesktop(bad, { platform: 'darwin', command: () => assert.fail('must not run') }), /không hợp lệ/);
  }
  await assert.rejects(openClaudeDesktop(id, { platform: 'darwin', timeoutMs: 50, command: () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }) }), /Cài hoặc cập nhật/);
});

test('a chat that was continued in Claude desktop is told that it has the notebook again', async t => {
  const { directory, record, start } = await setup(t);
  const { service, session, say } = await start();
  await service.openProjectChat(session, { directory }, bound);
  await say('hello');
  const restart = async () => { await service.runtime(session).stopProcess(); return say('history'); };
  const file = await record(directory, session.threadId);
  assert.doesNotMatch(await restart(), /system-reminder/, 'a chat that stayed in the sidebar needs no note');
  // The app adds its own guidance and tool list to the same session.
  await writeFile(file, (await readFile(file, 'utf8')) + JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: 'a1', cwd: directory, entrypoint: 'claude-desktop', message: { role: 'user', content: 'Asked in the app' } }) + '\n');
  const seen = await restart();
  assert.match(seen, /<system-reminder>\nThis conversation is back in the Colab sidebar[\s\S]*mcp__notebook__colab_call_tool[\s\S]*<\/system-reminder>\|history$/);
  assert.equal(await say('history'), seen + '|history', 'once for each process');
  assert.ok(!session.messages.some(message => message.role === 'user' && /system-reminder/.test(message.text)), 'the user does not see it');
});

test('a chat that moves into its project keeps the note about Claude desktop', async t => {
  const setupResult = await setup(t);
  const { file, before, say } = await oldChat(setupResult);
  await writeFile(file, before.replaceAll('"sdk-cli"', '"claude-desktop"'));
  assert.match(await say('history'), /back in the Colab sidebar[\s\S]*\|history$/);
});
