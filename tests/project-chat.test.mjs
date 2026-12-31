import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { projectDirectory, readProjectTool } from '../bridge/project-chat.mjs';

const url = 'https://colab.research.google.com/drive/project-chat';

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sidebar-project-')));
  const directory = path.join(root, 'repo');
  const stateDir = path.join(directory, '.state');
  await mkdir(stateDir, { recursive: true });
  const requests = [];
  const codex = new EventEmitter();
  codex.close = () => {};
  codex.request = async (method, params) => {
    requests.push({ method, params });
    if (method === 'thread/list') {
      const candidates = [{ id: 'source-chat', cwd: directory, name: 'Previous chat' }, { id: 'foreign-chat', cwd: root }];
      if (!params.currentAccountOnly) candidates.push({ id: 'other-account', cwd: directory });
      return { data: candidates.filter(thread => !params.includedThreadIds || params.includedThreadIds.includes(thread.id)) };
    }
    if (method === 'thread/read') return { thread: { id: params.threadId, cwd: params.threadId === 'foreign-chat' ? root : directory } };
    if (method === 'thread/turns/list') return { data: [{ id: 'running', status: 'inProgress' }, { id: 'complete', status: 'completed' }] };
    if (method === 'thread/items/list') {
      assert.deepEqual(params.deferOutput, { commandExecution: true, mcpToolCall: true });
      return { data: [
        { type: 'agentMessage', text: 'Earlier answer', phase: 'final_answer' },
        { type: 'commandExecution', output: 'Excluded output' },
        { type: 'userMessage', content: [{ type: 'text', text: 'Earlier question' }, { type: 'localImage', path: '/excluded' }] },
      ].map(item => ({ turnId: params.turnId, item })) };
    }
    if (method === 'thread/start') return { thread: { id: 'new-chat' } };
    if (method === 'turn/start') return { turn: { id: 'turn-one' } };
    return {};
  };
  const service = new SidebarService(root, { stateDir, codex });
  await service.load();
  const session = await service.open({ url });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  return { root, directory, stateDir, requests, codex, service, session };
}

test('project readers are bounded and refuse relative escapes, outer links, and bridge state', async t => {
  const { root, directory, stateDir } = await fixture(t);
  await writeFile(path.join(directory, 'README.md'), 'Project context');
  await writeFile(path.join(root, 'outside.txt'), 'outside');
  await writeFile(path.join(directory, 'large.txt'), 'a'.repeat(65537));
  await writeFile(path.join(stateDir, 'private.txt'), 'bridge state');
  await symlink(root, path.join(directory, 'outside-link'), 'junction');
  await assert.rejects(projectDirectory('repo'), /tuyệt đối/);
  await assert.rejects(projectDirectory(path.join(directory, 'README.md')), /Không mở/);
  assert.equal((await readProjectTool(directory, 'project_read_file', { path: 'README.md' })).text, 'Project context');
  for (const file of ['../outside.txt', 'outside-link/outside.txt']) {
    await assert.rejects(readProjectTool(directory, 'project_read_file', { path: file }), /ngoài dự án/);
  }
  await assert.rejects(readProjectTool(directory, 'project_read_file', { path: 'large.txt' }), /64 KiB/);
  await assert.rejects(readProjectTool(directory, 'project_read_file', { path: '.state/private.txt' }, [stateDir]), /riêng của bridge/);
  const { entries } = await readProjectTool(directory, 'project_list_files', { path: '.' }, [stateDir]);
  assert.deepEqual(entries.map(entry => entry.name).sort(), ['README.md', 'large.txt']);
});

test('project copy stays in its tab and starts with real cwd, Colab tools, and imported context', async t => {
  const { root, directory, stateDir, requests, codex, service, session } = await fixture(t);
  const initial = session.chatId;
  const checkBinding = () => {};
  const { chats } = await service.listProjectChats(session, { directory }, checkBinding);
  assert.deepEqual(chats, [{ id: 'source-chat', title: 'Previous chat' }, { id: 'other-account', title: 'Chat Codex', otherAccount: true }],
    'Chats from another sign-in are listed with a marker');
  await assert.rejects(service.openProjectChat(session, { directory, sourceThreadId: 'foreign-chat' }, checkBinding), /Không tìm thấy/);
  await assert.rejects(service.openProjectChat(session, { directory, sourceThreadId: 'missing-chat' }, checkBinding), /Không tìm thấy/);
  assert.equal(session.chatId, initial);
  assert.equal(requests.some(request => request.method === 'thread/read'), false);
  assert.equal(requests.some(request => request.method === 'thread/turns/list'), false);
  const project = await service.openProjectChat(session, { directory, sourceThreadId: 'source-chat' }, checkBinding);
  assert.equal(project.projectDir, directory);
  assert.deepEqual(project.messages.map(item => item.text), ['Earlier question', 'Earlier answer']);
  assert.equal(project.chatTabs.length, 1, 'a blank current tab receives the copy in place');
  assert.notEqual(project.chatId, initial);
  assert.equal(requests.some(request => request.method === 'thread/start'), false);
  await service.send(session, 'Use the project and notebook');
  const start = requests.find(request => request.method === 'thread/start').params;
  assert.equal(start.cwd, directory);
  assert.equal(start.sandbox, 'read-only');
  assert.equal(start.config.projects[directory].trust_level, 'untrusted');
  assert.ok(start.dynamicTools.some(tool => tool.name === 'project_read_file'));
  assert.ok(start.dynamicTools.some(tool => tool.name === 'colab_call_tool'));
  assert.deepEqual(requests.slice(-3).map(request => request.method), ['thread/start', 'thread/inject_items', 'turn/start']);
  const injected = requests.at(-2).params;
  assert.match(JSON.stringify(injected), /Earlier answer/);
  assert.doesNotMatch(JSON.stringify(injected), /Excluded output|excluded/);
  assert.equal(requests.some(request => request.params?.turnId === 'running'), false);
  assert.equal(requests.some(request => request.method === 'thread/resume' && request.params.threadId === 'source-chat'), false);
  await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { status: 'completed' } } });
  await service.close();
  const resumedService = new SidebarService(root, { stateDir, codex });
  try {
    await resumedService.load();
    const resumed = await resumedService.open({ url });
    assert.equal(resumed.projectDir, directory);
    await resumedService.ensureThread(resumed);
    const resume = requests.at(-1);
    assert.equal(resume.method, 'thread/resume');
    assert.equal(resume.params.cwd, directory);
    assert.deepEqual(resume.params.config, start.config);
  } finally { await resumedService.close(); }
});

test('an asynchronous import cannot commit after its notebook binding changes', async t => {
  const { directory, service, session, codex } = await fixture(t);
  const initial = session.chatId;
  const request = codex.request;
  let bound = true;
  codex.request = async (method, params) => {
    const result = await request(method, params);
    if (method === 'thread/items/list') bound = false;
    return result;
  };
  await assert.rejects(service.openProjectChat(session, { directory, sourceThreadId: 'source-chat' }, () => {
    if (!bound) throw new Error('Notebook changed');
  }), /Notebook changed/);
  assert.equal(session.chatId, initial);
  assert.equal(session.chatTabs.length, 1);
  const project = await service.openProjectChat(session, { directory }, () => {});
  assert.equal(project.chatTabs.length, 1, 'empty project chat lands in the blank current tab');
  session.messages.push({ id: 'seeded', role: 'user', text: 'Seeded content' });
  const openCode = await service.selectProvider(session, 'opencode');
  assert.equal(openCode.projectDir, null);
  assert.equal((await service.selectChat(session, project.chatId)).projectDir, directory);
});

test('secret files are refused for reading while listing and safe templates stay allowed', async t => {
  const { directory } = await fixture(t);
  const files = {
    '.env': 'SECRET=1', '.env.local': 'SECRET=1', 'cert.pem': 'pem', 'id_rsa': 'key', 'id_ed25519': 'key',
    'login.p12': 'x', 'net/.npmrc': 'x', '.ssh/config': 'x', '.aws/credentials': 'x', '.gnupg/pubring.kbx': 'x',
    '.env.example': 'SAFE=1', '.env.sample': 'SAFE=1', '.env.template': 'SAFE=1',
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), content);
  }
  for (const name of ['.env', '.env.local', 'cert.pem', 'id_rsa', 'id_ed25519', 'login.p12', 'net/.npmrc', '.ssh/config', '.aws/credentials', '.gnupg/pubring.kbx']) {
    await assert.rejects(readProjectTool(directory, 'project_read_file', { path: name }), /bí mật/, name);
  }
  for (const name of ['.env.example', '.env.sample', '.env.template']) {
    assert.equal((await readProjectTool(directory, 'project_read_file', { path: name })).text, 'SAFE=1', name);
  }
  const { entries } = await readProjectTool(directory, 'project_list_files', { path: '.ssh' });
  assert.deepEqual(entries.map(entry => entry.name), ['config'], 'listing names is fine');
  await assert.rejects(readProjectTool(directory, 'project_execute', { path: 'x' }), /không được hỗ trợ/);
  await assert.rejects(readProjectTool(directory, 'colab_call_tool', { path: 'x' }), /không được hỗ trợ/);
});

test('project list annotates chats bound to visible or hidden tabs', async t => {
  const { directory, service, session, codex } = await fixture(t);
  const checkBinding = () => {};
  await service.openProjectChat(session, { directory }, checkBinding);
  session.messages.push({ id: 'seeded', role: 'user', text: 'Project content' });
  session.threadId = 'source-chat';
  await service.save(session);
  const first = session.chatId;
  const { chats } = await service.listProjectChats(session, { directory }, checkBinding);
  assert.equal(chats[0].tabId, first);
  assert.equal(chats[0].tabTitle, 'Chat 1');
  await service.createChat(session);
  const hidden = await service.closeChat(session, first);
  assert.equal(hidden.hiddenChatTabs.at(-1).threadId, 'source-chat');
  const annotated = await service.listProjectChats(session, { directory }, checkBinding);
  assert.equal(annotated.chats[0].hidden, true);
  assert.equal(annotated.chats[0].tabId, first);
  assert.equal(annotated.chats[0].tabTitle, 'Chat 1');
});

test('opening a chat bound to a visible tab selects it without reading the transcript', async t => {
  const { directory, service, session, requests } = await fixture(t);
  const checkBinding = () => {};
  session.threadId = 'source-chat';
  session.messages.push({ id: 'seeded', role: 'user', text: 'Visible content' });
  await service.save(session);
  const boundId = session.chatId;
  await service.createChat(session);
  const before = requests.length;
  const result = await service.openProjectChat(session, { directory, sourceThreadId: 'source-chat' }, checkBinding);
  assert.equal(result.chatId, boundId, 'selects the bound tab');
  assert.equal(result.chatTabs.length, 2, 'no new tab');
  assert.deepEqual(result.messages.map(item => item.id), ['seeded']);
  assert.equal(requests.slice(before).some(request => ['thread/read', 'thread/turns/list', 'thread/items/list'].includes(request.method)), false);
});

test('opening a chat bound to a hidden tab restores it to the end of the strip', async t => {
  const { directory, service, session } = await fixture(t);
  const checkBinding = () => {};
  session.threadId = 'source-chat';
  session.messages.push({ id: 'seeded', role: 'user', text: 'Hidden content' });
  await service.save(session);
  const boundId = session.chatId;
  const boundTitle = session.chatTabs[0].title;
  await service.createChat(session);
  await service.closeChat(session, boundId);
  assert.equal(session.hiddenChatTabs.length, 1);
  const result = await service.openProjectChat(session, { directory, sourceThreadId: 'source-chat' }, checkBinding);
  assert.equal(result.chatId, boundId);
  assert.equal(result.chatTabs.at(-1).id, boundId);
  assert.equal(result.chatTabs.at(-1).title, boundTitle);
  assert.equal(result.hiddenChatTabs.length, 0);
  assert.deepEqual(result.messages.map(item => item.id), ['seeded']);
});

test('a foreign chat is copied into a new tab when the current one has content', async t => {
  const { directory, service, session } = await fixture(t);
  const checkBinding = () => {};
  session.messages.push({ id: 'seeded', role: 'user', text: 'Current content' });
  const currentId = session.chatId;
  const result = await service.openProjectChat(session, { directory, sourceThreadId: 'source-chat' }, checkBinding);
  assert.equal(result.chatTabs.length, 2, 'non-blank current tab is kept');
  assert.notEqual(result.chatId, currentId);
  assert.deepEqual(result.messages.map(item => item.text), ['Earlier question', 'Earlier answer']);
  assert.equal((await service.selectChat(session, currentId)).messages[0].id, 'seeded');
});

test('broad folders such as the filesystem root, home, or its ancestors are refused as projects', async () => {
  for (const folder of ['/', os.homedir(), path.dirname(os.homedir()), '~/']) {
    await assert.rejects(projectDirectory(folder), /quá rộng/, folder);
  }
});

test('common credential files are refused for reading', async t => {
  const { directory } = await fixture(t);
  const secrets = ['.git-credentials', '.codex/auth.json', '.kube/config', '.docker/config.json', '.config/gh/hosts.yml',
    'credentials.json', 'gcloud/application_default_credentials.json', 'prod.env', '.envrc', 'terraform.tfvars',
    'id_dsa', 'secrets.yaml', 'config/secrets.json', '.pgpass', 'keystore.jks'];
  for (const name of secrets) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), 'secret');
    await assert.rejects(readProjectTool(directory, 'project_read_file', { path: name }), /bí mật/, name);
  }
  for (const name of ['src/environment.ts', 'docs/secrets-handling.md', 'credentials.example.json', 'example.env.example']) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), 'safe');
    assert.equal((await readProjectTool(directory, 'project_read_file', { path: name })).text, 'safe', name);
  }
});

test('credential files common in data projects are refused, ordinary neighbours are not', async t => {
  const { directory } = await fixture(t);
  const write = async (name, content) => {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), content);
  };
  for (const name of ['kaggle.json', 'Kaggle.JSON', 'token.json', 'token.pickle', '.cache/huggingface/token', 'credentials',
    'client_secret_123.apps.googleusercontent.com.json', 'client_secrets.json', 'my-app-firebase-adminsdk-ab12.json',
    '.git/config', '.git/modules/lib/config', '.mcp.json', '.cursor/mcp.json', '.agents/mcp_config.json', '.claude.json',
    '.claude/settings.json', '.claude/settings.local.json', 'terraform.tfstate', 'terraform.tfstate.backup',
    '.env-prod', '.env_prod', 'env.local', '.vault-token', '.dockercfg', 'kubeconfig', 'secrets.py', '_netrc',
    'kaggle (1).json', 'credentials (2).json', 'token (1).json']) {
    await write(name, 'secret');
    await assert.rejects(readProjectTool(directory, 'project_read_file', { path: name }), /bí mật/, name);
  }
  for (const name of ['.env-example', '.env_sample', 'tokenizer.json', 'tokens.json', 'src/token.ts', 'locales/en/auth.json',
    'src/credentials/form.ts', '.gitignore', '.github/workflows/ci.yml', '.claude/plans/a.md', 'env.d.ts', 'config.json']) {
    await write(name, 'safe');
    assert.equal((await readProjectTool(directory, 'project_read_file', { path: name })).text, 'safe', name);
  }
});

test('a private key is refused whatever its file is called, text that only names one is not', async t => {
  const { directory } = await fixture(t);
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj'.repeat(3);
  const marker = kind => `-----BEGIN ${kind}PRIVATE KEY-----`;
  const keys = {
    'my-project-1a2b3c.json': JSON.stringify({ type: 'service_account', private_key: `${marker('')}\n${body}\n` }),
    'deploy.txt': `${marker('OPENSSH ')}\n${body}\n`,
    'locked.txt': `${marker('RSA ')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${body}\n`,
  };
  for (const [name, content] of Object.entries(keys)) {
    await writeFile(path.join(directory, name), content);
    await assert.rejects(readProjectTool(directory, 'project_read_file', { path: name }), /bí mật/, name);
  }
  // A commit ID close to the marker is not a key.
  await writeFile(path.join(directory, 'check.py'), `if key.startswith('${marker('')}'):  # since ${'0a'.repeat(20)}\n    raise ValueError('no keys')\n`);
  assert.match((await readProjectTool(directory, 'project_read_file', { path: 'check.py' })).text, /no keys/);
});

test('a credential folder cannot be the project itself, a Codex worktree can', async t => {
  const { root } = await fixture(t);
  for (const name of ['.ssh', '.aws', '.codex', '.Kube', '.config/gh', 'repo/.git', '.codex/worktrees/one/.codex']) {
    const folder = path.join(root, name);
    await mkdir(folder, { recursive: true });
    await assert.rejects(projectDirectory(folder), /thông tin đăng nhập/, name);
  }
  if (process.platform !== 'win32') {
    await symlink(path.join(root, '.ssh'), path.join(root, 'harmless'));
    await assert.rejects(projectDirectory(path.join(root, 'harmless')), /thông tin đăng nhập/);
  }
  // A parent such as ~/.config is allowed, but the pair is still recognised below it.
  await writeFile(path.join(root, '.config/gh/hosts.yml'), 'secret');
  await assert.rejects(readProjectTool(path.join(root, '.config'), 'project_read_file', { path: 'gh/hosts.yml' }), /bí mật/);
  const worktree = path.join(root, '.codex/worktrees/one');
  await writeFile(path.join(worktree, 'main.py'), 'safe');
  await writeFile(path.join(worktree, '.codex/auth.json'), 'secret');
  assert.equal((await readProjectTool(worktree, 'project_read_file', { path: 'main.py' })).text, 'safe');
  await assert.rejects(readProjectTool(worktree, 'project_read_file', { path: '.codex/auth.json' }), /bí mật/);
});

test('a secret inside an ordinary project file is hidden and the assistant is told', async t => {
  const { directory } = await fixture(t);
  await writeFile(path.join(directory, 'train.py'), 'password = "hunter2"\nepochs = 3\n');
  const result = await readProjectTool(directory, 'project_read_file', { path: 'train.py' });
  assert.equal(result.text, 'password = "[đã ẩn bí mật]"\nepochs = 3\n');
  assert.equal(result.hiddenSecrets, 1);
  await writeFile(path.join(directory, 'plain.py'), 'epochs = 3\n');
  assert.deepEqual(await readProjectTool(directory, 'project_read_file', { path: 'plain.py' }), { path: 'plain.py', text: 'epochs = 3\n' });
});
