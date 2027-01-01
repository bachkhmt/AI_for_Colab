import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { ClaudeRuntime } from '../bridge/claude-runtime.mjs';
import { listClaudeChats, readClaudeTranscript } from '../bridge/claude-history.mjs';

const url = 'https://colab.research.google.com/drive/claude-project';
const helper = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));
const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const folderName = directory => directory.replace(/[^a-zA-Z0-9]/g, '-');

// Builds transcript lines the way Claude Code links them: each entry points to its parent.
function transcript(cwd, extra = {}) {
  const lines = []; let parentUuid = null, count = 0;
  const add = (entry, parent = parentUuid) => { const id = `e${++count}`; lines.push({ uuid: id, parentUuid: parent, cwd, isSidechain: false, entrypoint: 'cli', ...extra, ...entry }); return parentUuid = id; };
  const assistant = (block, stop_reason = 'end_turn', more = {}) => add({ type: 'assistant', message: { role: 'assistant', stop_reason, content: [block] }, ...more });
  return { lines, add, assistant,
    user: (content, more = {}) => add({ type: 'user', message: { role: 'user', content }, ...more }),
    answer: (text, more) => assistant({ type: 'text', text }, 'end_turn', more),
    tool: (output = 'tool output') => { assistant({ type: 'tool_use', name: 'Bash' }, 'tool_use'); add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: output }] } }); } };
}

async function history(t, { autoRemove = true } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'claude-history-')));
  const directory = path.join(root, 'my-repo'), env = { CLAUDE_CONFIG_DIR: path.join(root, 'claude') };
  await mkdir(directory);
  if (autoRemove) t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const save = async (id, lines, { time, project = directory } = {}) => {
    const folder = path.join(env.CLAUDE_CONFIG_DIR, 'projects', folderName(project)), file = path.join(folder, uuid(id) + '.jsonl');
    await mkdir(folder, { recursive: true });
    await writeFile(file, lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n');
    if (time) await utimes(file, time, time);
    return file;
  };
  const read = async id => (await readClaudeTranscript(directory, uuid(id), { env })).map(({ role, text }) => [role, text]);
  return { root, directory, env, save, read };
}

const repoOrigin = 'https://example.invalid/team/project.git';
const remoteConfig = origin => '[remote "origin"]\n\turl = ' + origin + '\n';

async function gitDirectory(directory, origin = repoOrigin) {
  await mkdir(path.join(directory, '.git'), { recursive: true });
  await writeFile(path.join(directory, '.git', 'config'), remoteConfig(origin));
}

async function shadow(desktopDir, oldDirectory, { origin = repoOrigin, hash, linkedConfig } = {}) {
  const oldGit = path.join(oldDirectory, '.git');
  const folder = path.join(desktopDir, 'git-shadow', hash || createHash('sha256').update(oldGit).digest('hex'));
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'shadow-of'), oldGit);
  if (linkedConfig) await symlink(linkedConfig, path.join(folder, 'config'));
  else await writeFile(path.join(folder, 'config'), remoteConfig(origin));
  return folder;
}

test('a renamed Git project lists and imports older Claude conversations alongside new ones', async t => {
  const { root, directory: oldDirectory, env, save } = await history(t);
  const desktopDir = path.join(root, 'desktop'), directory = path.join(root, 'renamed-repo');
  await gitDirectory(oldDirectory);
  const old = transcript(oldDirectory); old.user('Before rename'); old.answer('Old answer');
  await save(1, old.lines, { time: 400 });
  await save(3, old.lines, { time: 100 });
  const wrong = transcript(path.join(root, 'my/repo')); wrong.user('Wrong folder with colliding encoding'); wrong.answer('Excluded');
  await save(4, wrong.lines, { time: 500 });
  const scripted = transcript(oldDirectory, { entrypoint: 'sdk-cli' }); scripted.user('SDK private workspace'); scripted.answer('Excluded');
  await save(5, scripted.lines, { time: 600 });
  const movedElsewhere = transcript(oldDirectory); movedElsewhere.user('Moved away'); movedElsewhere.answer('Excluded');
  await save(6, [...movedElsewhere.lines, { type: 'relocated', relocatedCwd: directory },
    { type: 'relocated', relocatedCwd: path.join(root, 'different-project') }], { time: 700 });
  await save(7, old.lines, { time: 100 });
  await shadow(desktopDir, oldDirectory); await rename(oldDirectory, directory);
  const current = transcript(directory); current.user('After rename'); current.answer('Current answer');
  await save(2, current.lines, { project: directory, time: 300 });
  // Duplicate session UUID: its most recent valid version is the one shown and opened.
  await save(1, current.lines, { project: directory, time: 200 });
  await save(3, current.lines, { project: directory, time: 350 });
  const unfinished = transcript(directory); unfinished.user('Newest unfinished turn');
  await save(7, unfinished.lines, { project: directory, time: 450 });
  const options = { env, desktopDir };
  const chats = await listClaudeChats(directory, options);
  assert.deepEqual(chats, [
    { id: uuid(7), title: 'Newest unfinished turn' },
    { id: uuid(1), title: 'Thư mục cũ my-repo · Before rename', renamedFrom: oldDirectory },
    { id: uuid(3), title: 'After rename' },
    { id: uuid(2), title: 'After rename' },
  ]);
  assert.deepEqual((await readClaudeTranscript(directory, uuid(1), options)).map(message => message.text), ['Before rename', 'Old answer']);
  assert.deepEqual((await readClaudeTranscript(directory, uuid(3), options)).map(message => message.text), ['After rename', 'Current answer']);
  await assert.rejects(readClaudeTranscript(directory, uuid(4), options), /Không tìm thấy/);
  await assert.rejects(readClaudeTranscript(directory, uuid(6), options), /Không tìm thấy/);
  await assert.rejects(readClaudeTranscript(directory, uuid(7), options), /chưa có tin nhắn/, 'never import the older duplicate instead');
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => { throw new Error('Codex must stay idle'); };
  const sidebar = new SidebarService(root, { stateDir: path.join(root, 'state'), codex, claudeHistoryOptions: options });
  t.after(() => sidebar.close());
  await sidebar.load(); const session = await sidebar.open({ url });
  await sidebar.selectProvider(session, 'claude');
  assert.deepEqual((await sidebar.listProjectChats(session, { directory }, () => {})).chats, chats);
  const opened = await sidebar.openProjectChat(session, { directory, sourceThreadId: uuid(1) }, () => {});
  assert.equal(opened.projectDir, directory);
  assert.deepEqual(opened.messages.map(message => message.text), ['Before rename', 'Old answer']);
});

test('a renamed folder alias requires a unique missing sibling with matching shadow and origin', async t => {
  const { root, directory: oldDirectory, env, save } = await history(t);
  const desktopDir = path.join(root, 'desktop'), directory = path.join(root, 'new');
  await gitDirectory(directory);
  const old = transcript(oldDirectory); old.user('Old'); old.answer('Response'); await save(1, old.lines);
  const options = { env, desktopDir };
  await shadow(desktopDir, oldDirectory);
  assert.deepEqual(await listClaudeChats(directory, options), [], 'a live separate clone is not associated');
  await rm(oldDirectory, { recursive: true });
  assert.equal((await listClaudeChats(directory, options)).length, 1);
  const competing = path.join(root, 'other-old');
  const second = transcript(competing); second.user('Other repo'); second.answer('Response'); await save(2, second.lines, { project: competing });
  const badHash = await shadow(desktopDir, competing, { hash: 'a'.repeat(64) });
  const badOrigin = await shadow(desktopDir, competing, { origin: 'https://example.invalid/team/different.git' });
  assert.equal((await listClaudeChats(directory, options)).length, 1, 'unverified marker and origin are skipped');
  await rm(badHash, { recursive: true }); await rm(badOrigin, { recursive: true });
  if (process.platform !== 'win32') {
    const linked = await shadow(desktopDir, competing, { linkedConfig: path.join(directory, '.git', 'config') });
    assert.equal((await listClaudeChats(directory, options)).length, 1, 'shadow config symlinks are skipped');
    await rm(linked, { recursive: true });
  }
  await shadow(desktopDir, competing);
  assert.deepEqual(await listClaudeChats(directory, options), [], 'ambiguous old names are not guessed');
  await assert.rejects(readClaudeTranscript(directory, uuid(1), options), /Không tìm thấy/);
});

test('Claude Code sessions of one project are listed newest first with their own titles', async t => {
  const { root, directory, env, save } = await history(t);
  assert.deepEqual(await listClaudeChats(directory, { env }), [], 'no history folder yet');
  const named = transcript(directory); named.user('First question'); named.answer('x'.repeat(400_000));
  await save(1, [...named.lines, { type: 'custom-title', customTitle: 'Old name' }, { type: 'custom-title', customTitle: 'Named chat' }], { time: 100 });
  const untitled = transcript(directory);
  untitled.user('<system-reminder>Private context</system-reminder>\nFix the\n parser'); untitled.answer('Done');
  await save(2, ['{broken', ...untitled.lines], { time: 200 });
  const image = transcript(directory);
  image.user([{ type: 'image', source: { data: 'a'.repeat(700_000) } }, { type: 'text', text: 'Look at this' }]);
  await save(3, image.lines, { time: 300 });
  const moved = transcript(root); moved.user('Moved here');
  await save(4, [...moved.lines, { type: 'relocated', relocatedCwd: directory }], { time: 50 });
  // Work continued in a worktree that may be gone; the chat still belongs to this project.
  const worktree = transcript(directory); worktree.user('Moved to a worktree'); worktree.answer('Done');
  await save(10, [...worktree.lines, { type: 'relocated', relocatedCwd: path.join(directory, '.claude/worktrees/x') }], { time: 40 });
  // Left out: another project with the same encoded name, scripted runs, links and other files.
  const other = transcript(path.join(root, 'my/repo')); other.user('Other project'); other.user('Moved', { cwd: directory }); await save(5, other.lines);
  const scripted = transcript(directory, { entrypoint: 'sdk-cli' }); scripted.user('Scripted'); await save(6, scripted.lines);
  const outside = path.join(root, 'outside.jsonl'); await writeFile(outside, untitled.lines.map(line => JSON.stringify(line)).join('\n'));
  const folder = path.join(env.CLAUDE_CONFIG_DIR, 'projects', folderName(directory));
  if (process.platform !== 'win32') await symlink(outside, path.join(folder, uuid(7) + '.jsonl'));
  await writeFile(path.join(folder, 'notes.jsonl'), '{}'); await writeFile(path.join(folder, uuid(8) + '.jsonl'), '');
  assert.deepEqual(await listClaudeChats(directory, { env }), [
    { id: uuid(3), title: 'Look at this' }, { id: uuid(2), title: 'Fix the parser' }, { id: uuid(1), title: 'Named chat' }, { id: uuid(4), title: 'Moved here' },
    { id: uuid(10), title: 'Moved to a worktree' }]);
  assert.equal((await readClaudeTranscript(directory, uuid(10), { env })).length, 2);
  if (process.platform !== 'win32') await assert.rejects(readClaudeTranscript(directory, uuid(7), { env }), /Không tìm thấy/);
  for (const id of [5, 6, 9]) await assert.rejects(readClaudeTranscript(directory, uuid(id), { env }), /Không tìm thấy/);
  for (const id of ['../outside', undefined, uuid(1) + '/x']) await assert.rejects(readClaudeTranscript(directory, id, { env }), /hợp lệ/);
  await assert.rejects(readClaudeTranscript(directory, uuid(3), { env }), /chưa có tin nhắn/);
});

test('a sidebar chat is listed by its name and copied without the text it was started with', async t => {
  const { directory, env, save, read } = await history(t);
  const chat = transcript(directory, { entrypoint: 'sdk-cli' });
  chat.user([{ type: 'text', text: 'Earlier user and assistant messages from a separate Claude chat, provided as historical context only:\n[]' }, { type: 'text', text: 'First question' }]); chat.answer('First answer');
  chat.user([{ type: 'text', text: '<system-reminder>\nBack in the sidebar\n</system-reminder>' }, { type: 'text', text: 'Next question' }], { entrypoint: 'claude-desktop' }); chat.answer('Next answer');
  await save(1, [...chat.lines, { type: 'custom-title', customTitle: 'Untitled2 · First question' }]);
  assert.deepEqual(await listClaudeChats(directory, { env }), [{ id: uuid(1), title: 'Untitled2 · First question' }]);
  assert.deepEqual(await read(1), [['user', 'First question'], ['assistant', 'First answer'], ['user', 'Next question'], ['assistant', 'Next answer']]);
});

test('the session list is limited to the most recent chats', async t => {
  const { directory, env, save } = await history(t);
  for (let i = 1; i <= 30; i++) { const chat = transcript(directory); chat.user('Chat ' + i); await save(i, chat.lines, { time: i * 10 }); }
  const chats = await listClaudeChats(directory, { env });
  assert.equal(chats.length, 24); assert.equal(chats[0].title, 'Chat 30');
});

test('very long project paths find their shortened history folder', async t => {
  const { root, env } = await history(t);
  const directory = path.join(root, 'a'.repeat(120), 'b'.repeat(120));
  const folder = path.join(env.CLAUDE_CONFIG_DIR, 'projects', folderName(directory).slice(0, 200) + '-hash');
  await mkdir(folder, { recursive: true });
  const chat = transcript(directory); chat.user('Deep'); chat.answer('Found');
  await writeFile(path.join(folder, uuid(1) + '.jsonl'), chat.lines.map(line => JSON.stringify(line)).join('\n'));
  assert.deepEqual(await listClaudeChats(directory, { env }), [{ id: uuid(1), title: 'Deep' }]);
  assert.equal((await readClaudeTranscript(directory, uuid(1), { env })).length, 2);
});

test('project names with decomposed accents match the composed names Claude Code records', async t => {
  const { root, env, save } = await history(t);
  const composed = path.join(root, 'Đồ án tiễn'), decomposed = composed.normalize('NFD');
  const chat = transcript(composed); chat.user('Câu hỏi'); chat.answer('Trả lời');
  await save(1, chat.lines, { project: composed });
  for (const directory of [composed, decomposed]) {
    assert.deepEqual(await listClaudeChats(directory, { env }), [{ id: uuid(1), title: 'Câu hỏi' }]);
    assert.equal((await readClaudeTranscript(directory, uuid(1), { env })).length, 2);
  }
});

test('messages sent during a turn are copied, app events and empty sessions are not', async t => {
  const { directory, env, save, read } = await history(t);
  const chat = transcript(directory);
  const queue = (prompt, more = {}) => chat.add({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt, origin: { kind: 'human' }, ...more } });
  chat.user('Build it'); chat.tool(); queue('Also add tests'); queue([{ type: 'text', text: 'And docs' }]);
  queue('Agent report', { isMeta: true }); queue('Peer', { origin: { kind: 'peer' } }); queue('<ci-monitor-event>Failed</ci-monitor-event>');
  chat.tool(); chat.answer('Built with tests');
  chat.user('<system-reminder>Context</system-reminder><ci-monitor-event>Build failed</ci-monitor-event>', { origin: { kind: 'human' } }); chat.answer('Fixed the build');
  await save(1, chat.lines);
  assert.deepEqual(await read(1), [['user', 'Build it\n\nAlso add tests\n\nAnd docs'], ['assistant', 'Built with tests'], ['assistant', 'Fixed the build']]);
  const empty = transcript(directory); empty.user('<local-command-stdout></local-command-stdout>');
  await save(2, [...empty.lines, { type: 'custom-title', customTitle: 'Nothing here' }]);
  assert.deepEqual((await listClaudeChats(directory, { env })).map(item => item.id), [uuid(1)]);
});

test('copied text never ends in half an emoji', async t => {
  const { directory, save, read } = await history(t);
  const chat = transcript(directory); chat.user('a'.repeat(119) + '😀'); chat.answer('b'.repeat(11_999) + '😀 tail');
  await save(1, chat.lines);
  const messages = await read(1); assert.equal(messages[1][1].length, 11_999); assert.ok(messages.every(([, text]) => text.isWellFormed()));
});

test('a copied session keeps prompts and final answers of finished turns only', async t => {
  const { directory, save, read, env } = await history(t);
  const chat = transcript(directory);
  chat.user('<system-reminder>Private context</system-reminder>Question one');
  chat.assistant({ type: 'thinking', thinking: 'Hidden thought' }, 'tool_use');
  chat.assistant({ type: 'text', text: 'Let me look' }, 'tool_use'); chat.tool('Secret output');
  chat.answer('Answer one'); chat.answer('Second paragraph');
  chat.user('Agent task done', { origin: { kind: 'task-notification' } }); chat.answer('Noted the task');
  chat.user('Skill body', { isMeta: true });
  chat.lines.push({ ...chat.lines[0], uuid: 'side', parentUuid: null, isSidechain: true });
  chat.user('Stopped question'); chat.assistant({ type: 'text', text: 'Partial' }, null); chat.user([{ type: 'text', text: '[Request interrupted by user]' }]);
  chat.add({ type: 'system', subtype: 'compact_boundary', logicalParentUuid: chat.lines.at(-1).uuid }, null);
  chat.user('Summary of everything', { isCompactSummary: true });
  chat.user('<command-message>review</command-message><command-name>/review</command-name><command-args>src</command-args>'); chat.answer('Reviewed');
  chat.user('Limited'); chat.answer('You have hit your limit', { isApiErrorMessage: true });
  chat.user('Running question'); chat.tool();
  const file = await save(1, [...chat.lines, '{"type":"assistant","uuid":"cut']), before = await readFile(file, 'utf8');
  assert.deepEqual(await read(1), [['user', 'Question one'], ['assistant', 'Answer one\n\nSecond paragraph'], ['assistant', 'Noted the task'],
    ['user', '/review src'], ['assistant', 'Reviewed']]);
  assert.equal(await readFile(file, 'utf8'), before, 'the original session is never changed');
  assert.ok((await readClaudeTranscript(directory, uuid(1), { env })).every(message => message.imported && message.id));
});

test('a copied session follows the current branch, even with entries out of order or in distant blocks', async t => {
  const { directory, save, read } = await history(t);
  const chat = transcript(directory);
  chat.user('Start'); const kept = chat.answer('Started');
  chat.user('Abandoned question'); chat.answer('Abandoned answer');
  chat.add({ type: 'user', message: { content: 'New question' } }, kept);
  chat.tool('Ký tự '.repeat(300_000)); chat.answer('New answer');
  const last = chat.lines.pop(); chat.lines.splice(1, 0, last);
  chat.add({ type: 'system', subtype: 'turn_duration' }, last.uuid);
  await save(1, chat.lines);
  assert.deepEqual(await read(1), [['user', 'Start'], ['assistant', 'Started'], ['user', 'New question'], ['assistant', 'New answer']]);
  const late = transcript(directory); late.user('Late question'); late.answer('Late answer');
  await save(3, late.lines.reverse()); assert.deepEqual(await read(3), [['user', 'Late question'], ['assistant', 'Late answer']], 'the last line may be a parent');
  const loop = transcript(directory); loop.user('Loop', { uuid: 'a', parentUuid: 'b' }); loop.answer('Looped', { uuid: 'b', parentUuid: 'a' });
  await save(2, loop.lines); assert.deepEqual(await read(2), [['user', 'Loop'], ['assistant', 'Looped']]);
});

test('copied text is limited to recent turns and characters', async t => {
  const { directory, save, read } = await history(t);
  const short = transcript(directory); for (let i = 1; i <= 20; i++) { short.user('Q' + i); short.answer('A' + i); }
  await save(1, short.lines); const messages = await read(1);
  assert.equal(messages.length, 24); assert.deepEqual([messages[0], messages.at(-1)], [['user', 'Q9'], ['assistant', 'A20']]);
  const long = transcript(directory); for (let i = 1; i <= 8; i++) { long.user('Q' + i); long.answer('a'.repeat(20_000)); }
  await save(2, long.lines); const texts = (await read(2)).map(([, text]) => text);
  assert.equal(Math.max(...texts.map(text => text.length)), 12_000);
  assert.equal(texts.reduce((total, text) => total + text.length, 0), 48_000);
});

async function service(t) {
  const files = await history(t, { autoRemove: false }), { root, directory, env } = files, stateDir = path.join(root, 'state');
  await mkdir(stateDir);
  const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  const codex = new EventEmitter(); codex.close = () => {}; codex.request = async () => { throw new Error('Codex must stay idle'); };
  const runtimes = [], services = [];
  const start = async () => {
    const created = new SidebarService(path.join(root, 'unused'), { stateDir, codex, claudeFactory: (cwd, extra) => {
      const runtime = new ClaudeRuntime(cwd, { ...extra, command: async () => ({ command: process.execPath, args: [helper] }) });
      runtimes.push(runtime); return runtime;
    } });
    services.push(created); await created.load();
    const session = await created.open({ url }), errors = [];
    created.on('event', event => { if (event.type === 'error') errors.push(event.message); });
    const finish = async () => { await created.runtime(session).turnTask; await new Promise(r => setImmediate(r)); await created.saveChain; };
    const say = async text => { await created.send(session, text, 'big'); await finish(); return session.messages.filter(message => message.role === 'assistant').at(-1)?.text; };
    return { service: created, session, errors, finish, say };
  };
  t.after(async () => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    for (const item of services) await item.close();
    await Promise.all(runtimes.map(runtime => runtime.turnTask));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const chat = transcript(directory); chat.user('Earlier question'); chat.answer('Earlier answer'); await files.save(1, chat.lines);
  return { ...files, stateDir, start };
}
const bound = () => {};
const occurrences = (text, part) => text.split(part).length - 1;

test('a Claude tab lists and copies Claude Code sessions, sends the copy once and reads project files', async t => {
  const { directory, env, start } = await service(t);
  await writeFile(path.join(directory, 'README.md'), 'Project context'); await writeFile(path.join(directory, '.env'), 'SECRET=1');
  await mkdir(path.join(directory, '.claude')); await writeFile(path.join(directory, '.claude/settings.local.json'), '{}'); await writeFile(path.join(directory, '.claude/CLAUDE.md'), 'Guidance');
  const { service: sidebar, session, say } = await start();
  await sidebar.selectProvider(session, 'claude');
  assert.equal(await say('tools'), 'colab_list_tools,colab_call_tool', 'no project tools without a project');
  assert.match(await say('project README.md'), /không còn hợp lệ/);
  const { chats, projectDir } = await sidebar.listProjectChats(session, { directory }, bound);
  assert.equal(projectDir, directory); assert.deepEqual(chats, [{ id: uuid(1), title: 'Earlier question' }]);
  const opened = await sidebar.openProjectChat(session, { directory, sourceThreadId: uuid(1) }, bound);
  assert.equal(opened.provider, 'claude'); assert.equal(opened.projectDir, directory);
  assert.deepEqual(opened.messages.map(message => message.text), ['Earlier question', 'Earlier answer']);
  assert.equal(await say('tools'), 'colab_list_tools,colab_call_tool,project_list_files,project_read_file');
  assert.match(await say('project README.md'), /Project context/);
  assert.match(await say('project .env'), /bí mật/); assert.match(await say('project .claude/settings.local.json'), /bí mật/);
  assert.match(await say('project .claude/CLAUDE.md'), /Guidance/); assert.match(await say('project ../claude/projects'), /ngoài dự án/);
  const seen = await say('history');
  assert.equal(occurrences(seen, 'Earlier answer'), 1, 'the copy is sent with the first message only');
  assert.match(seen, /historical context only/);
  const [launch] = (await readFile(path.join(directory, 'launches.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const value = name => launch.args[launch.args.indexOf(name) + 1];
  assert.match(value('--allowedTools'), /mcp__notebook__project_read_file/); assert.match(value('--system-prompt'), /CLAUDE\.md or AGENTS\.md/);
  assert.doesNotMatch(launch.args.join(' '), /Earlier/, 'chat text never reaches the command line');
  const store = path.join(env.CLAUDE_CONFIG_DIR, 'projects');
  await writeFile(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{}');
  await sidebar.openProjectChat(session, { directory: path.join(directory, '.claude') }, bound);
  assert.match(await say('project settings.local.json'), /bí mật/, 'also when the .claude folder is the project');
  await sidebar.openProjectChat(session, { directory: env.CLAUDE_CONFIG_DIR }, bound);
  assert.match(await say('project settings.json'), /dữ liệu riêng/);
  assert.match(await say('project ' + path.relative(env.CLAUDE_CONFIG_DIR, store)), /dữ liệu riêng/, 'saved sessions are not project files');
  await sidebar.reset(session);
  assert.doesNotMatch(await say('history'), /Earlier/);
});

test('a copied chat keeps its context across a bridge restart, a stop and a lost session', async t => {
  const { directory, start } = await service(t);
  const first = await start();
  await first.service.selectProvider(first.session, 'claude');
  await first.service.openProjectChat(first.session, { directory, sourceThreadId: uuid(1) }, bound);
  // Stopped before the prompt is sent: the session ID is stored, but the CLI has no such session.
  await first.service.send(first.session, 'never sent', 'big'); await first.service.interrupt(first.session); await first.finish();
  await first.service.close();
  const second = await start();
  assert.equal(occurrences(await second.say('history'), 'Earlier answer'), 1);
  assert.deepEqual(second.errors, [], 'nothing was lost, so no warning');
  assert.equal(occurrences(await second.say('history'), 'Earlier answer'), 1, 'the second message adds no copy');
  const runtime = second.service.runtime(second.session);
  await runtime.stopProcess(); await rm(path.join(directory, `transcript-${second.session.threadId}.json`));
  assert.equal(occurrences(await second.say('history'), 'Earlier answer'), 1);
  assert.match(second.errors.join(), /chỉ còn đọc được phần đã chép/);
});

test('closed Claude project chats reopen in their own tab, even before the first message', async t => {
  const { directory, root, start } = await service(t);
  const { service: sidebar, session, say } = await start();
  await sidebar.selectProvider(session, 'claude');
  const copied = await sidebar.openProjectChat(session, { directory, sourceThreadId: uuid(1) }, bound);
  await sidebar.closeChat(session, copied.chatId);
  let { chats } = await sidebar.listProjectChats(session, { directory }, bound);
  assert.deepEqual(chats[0], { id: copied.chatId, title: 'Earlier question', hidden: true, tabId: copied.chatId, tabTitle: 'Chat 1' });
  const elsewhere = path.join(root, 'elsewhere'); await mkdir(elsewhere);
  assert.deepEqual((await sidebar.listProjectChats(session, { directory: elsewhere }, bound)).chats, []);
  await assert.rejects(sidebar.openProjectChat(session, { directory: elsewhere, sourceThreadId: copied.chatId }, bound), /Không tìm thấy/);
  const reopened = await sidebar.openProjectChat(session, { directory, sourceThreadId: copied.chatId }, bound);
  assert.equal(reopened.chatId, copied.chatId); assert.equal(reopened.hiddenChatTabs?.length || 0, 0);
  assert.match(await say('history'), /Earlier answer/);
  // Closing it from another tab reads the archived provider and project.
  await sidebar.createChat(session); await sidebar.closeChat(session, copied.chatId);
  ({ chats } = await sidebar.listProjectChats(session, { directory }, bound));
  assert.equal(chats[0].id, copied.chatId); assert.equal(chats[0].title, 'history');
});

test('a sidebar chat continued in Claude desktop is found again from a new tab', async t => {
  const { directory, save, start } = await service(t);
  const { service: sidebar, session, say } = await start();
  await sidebar.selectProvider(session, 'claude');
  await sidebar.openProjectChat(session, { directory }, bound);
  await say('hello');
  const first = session.chatId, sessionId = session.threadId;
  const chat = transcript(directory, { entrypoint: 'sdk-cli' }); chat.user('hello'); chat.answer('Hello from Claude');
  const file = await save(2, [...chat.lines, { type: 'custom-title', customTitle: 'Notebook · hello' }]);
  await rename(file, path.join(path.dirname(file), sessionId + '.jsonl'));
  const listed = async () => (await sidebar.listProjectChats(session, { directory }, bound)).chats.filter(item => /hello/.test(item.title));
  const expected = { id: sessionId, title: 'Notebook · hello', tabId: first, tabTitle: 'Chat 1' };
  assert.deepEqual(await listed(), [expected], 'the open chat');
  await sidebar.createChat(session);
  assert.deepEqual(await listed(), [expected], 'another tab');
  assert.equal((await sidebar.openProjectChat(session, { directory, sourceThreadId: sessionId }, bound)).chatId, first, 'it opens its own tab, not a copy');
  await sidebar.closeChat(session, first);
  assert.deepEqual(await listed(), [{ id: first, title: 'hello', hidden: true, tabId: first, tabTitle: 'Chat 1' }], 'a closed chat is listed once');
});
