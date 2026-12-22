import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { SidebarService } from '../bridge/runtime.mjs';
import { ClaudeRuntime } from '../bridge/claude-runtime.mjs';
import { callHandoffTool, createHandoff, handoffContext, readHandoffPage } from '../bridge/handoff.mjs';

const url = 'https://colab.research.google.com/drive/handoff-test';
const helper = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url));
const bound = () => {};

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'colab-handoff-')));
  const stateDir = path.join(root, 'state'), configDir = path.join(root, 'claude');
  const previousConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  const services = [], runtimes = [], requests = [], replies = [], calls = [];
  const source = { items: [], outcomes: [], failInject: false, onRead: null };
  let sequence = 0;
  const create = async () => {
    const codex = new EventEmitter(); codex.close = () => {};
    codex.rpc = { reply: (id, result) => replies.push({ id, result }), rejectRequest: () => {} };
    codex.request = async (method, params) => {
      requests.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'codex-' + ++sequence } };
      if (method === 'thread/inject_items' && source.failInject) throw new Error('Could not inject');
      if (method === 'turn/start') return { turn: { id: 'turn-' + ++sequence } };
      if (method === 'thread/items/list') { await source.onRead?.(); return { data: source.items }; }
      if (method === 'thread/turns/list') return { data: source.outcomes };
      return {};
    };
    const worker = new EventEmitter(); worker.close = () => {}; worker.start = async () => worker;
    worker.request = async (method, params, { beforeDispatch } = {}) => {
      beforeDispatch?.();
      if (method === 'tools/list') return { tools: [{ name: 'list_cells', inputSchema: { type: 'object' } }] };
      calls.push(params.name); return { content: [{ type: 'text', text: 'Current notebook cell' }] };
    };
    const service = new SidebarService(root, { stateDir, codex, workerFactory: () => worker, claudeFactory: (cwd, extra) => {
      const runtime = new ClaudeRuntime(cwd, { ...extra, command: async () => ({ command: process.execPath, args: [helper] }) });
      runtimes.push(runtime); return runtime;
    } });
    services.push(service); await service.load(); return { service, session: await service.open({ url }), worker };
  };
  t.after(async () => {
    for (const service of services) await service.close();
    await Promise.all(runtimes.map(runtime => runtime.stopProcess()));
    if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousConfig;
    await rm(root, { recursive: true, force: true });
  });
  return { ...await create(), root, stateDir, configDir, create, requests, replies, source, calls };
}

async function sendClaude(service, session, text) {
  await service.send(session, text, 'big');
  await service.runtime(session).turnTask;
  await service.saveChain;
  return session.messages.filter(message => message.role === 'assistant').at(-1)?.text;
}
async function finishCodex(service, session, status = 'completed', error) {
  await service.onCodex({ method: 'turn/completed', params: { threadId: session.threadId, turn: { id: session.turnId, status, ...(error ? { error: { message: error } } : {}) } } });
}

async function saveClaudeNative(configDir, cwd, id) {
  const folder = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(folder, { recursive: true });
  const records = [];
  const add = (type, content, extra = {}) => records.push({ cwd, entrypoint: 'sdk-cli', uuid: 'r' + records.length,
    parentUuid: records.at(-1)?.uuid ?? null, type, message: { content }, ...extra });
  add('user', [{ type: 'text', text: 'read' }, { type: 'image', source: { data: 'IMAGE_SECRET_VALUE' } }]);
  add('assistant', [{ type: 'thinking', thinking: 'PRIVATE_THINKING' }, { type: 'text', text: 'Read progress' }, { type: 'tool_use', id: 'tool', name: 'mcp__notebook__colab_call_tool', input: { name: 'list_cells', arguments: { cellIndexStart: 2 } } }]);
  add('user', [{ type: 'tool_result', tool_use_id: 'tool', content: [{ type: 'text', text: 'Native full tool output' }] }]);
  add('assistant', [{ type: 'text', text: 'Finished reading' }]);
  add('user', 'limit');
  add('assistant', [{ type: 'text', text: 'Claude quota reached' }], { isApiErrorMessage: true });
  records.push({ type: 'assistant', uuid: 'side', parentUuid: 'r0', isSidechain: true, message: { content: [{ type: 'text', text: 'UNRELATED_BRANCH' }] } });
  await writeFile(path.join(folder, id + '.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n');
}

function latestInject(requests) { return requests.filter(request => request.method === 'thread/inject_items').at(-1).params.items[0].content[0].text; }

test('Claude quota handoff saves unfinished context, native results, actual progress, project and notebook without running a model', async t => {
  const { service, session, worker, root, stateDir, configDir, requests, replies, create, calls } = await fixture(t);
  const project = path.join(root, 'project'); await mkdir(project);
  await service.selectProvider(session, 'claude'); await service.openProjectChat(session, { directory: project }, bound);
  session.connected = true; session.worker = worker; session.allowExecution = true;
  assert.equal(await sendClaude(service, session, 'read'), 'Current notebook cell');
  await sendClaude(service, session, 'limit');
  const previousId = session.chatId, threadId = session.threadId, previous = structuredClone(session.messages);
  assert.equal(previous.at(-1).turnStatus, 'failed'); assert.match(previous.at(-1).turnError, /hit your limit/);
  await saveClaudeNative(configDir, service.chatWorkspace(session), threadId);
  worker.run = { settled: false, name: 'execute_cell' };
  const next = await service.handoffChat(session, 'codex', bound);
  assert.equal(next.provider, 'codex'); assert.equal(next.threadId, null); assert.notEqual(next.chatId, previousId);
  assert.equal(next.projectDir, project); assert.equal(next.connected, true); assert.equal(next.allowExecution, false);
  assert.equal(session.worker, worker); assert.equal(worker.run.settled, false);
  assert.equal(requests.length, 0, 'native Claude reads do not contact Codex');
  assert.deepEqual(calls, ['list_cells']);
  assert.deepEqual((await service.store.readChat(session.key, previousId)).messages, previous);
  assert.ok(next.messages.every(message => message.imported));
  assert.equal(next.handoff.sourceProvider, 'claude'); assert.equal(next.handoff.incomplete, false); assert.equal(next.handoff.pages, undefined);
  const all = session.handoff.pages.join('');
  for (const text of ['Native full tool output', 'Read progress', 'cellIndexStart', 'Claude quota reached', 'hit your limit', 'Recorded activity', 'still running']) assert.ok(all.includes(text), text);
  assert.doesNotMatch(all, /IMAGE_SECRET_VALUE|PRIVATE_THINKING|UNRELATED_BRANCH/);
  const targetId = session.chatId;
  assert.doesNotMatch(await readFile(path.join(stateDir, 'sessions-index.json'), 'utf8'), /Native full tool output|"pages"/);
  await service.close();
  const { service: restored, session: current } = await create();
  assert.equal(current.chatId, targetId); assert.equal(current.handoff.pages.join(''), all);
  const sentAt = Date.now();
  await restored.send(current, 'Continue unfinished work');
  const { busySince } = restored.snapshot(current); assert.ok(busySince >= sentAt && busySince <= Date.now());
  assert.deepEqual(requests.slice(-3).map(item => item.method), ['thread/start', 'thread/inject_items', 'turn/start']);
  const start = requests.find(item => item.method === 'thread/start').params;
  assert.equal(start.cwd, project); assert.ok(start.dynamicTools.some(tool => tool.name === 'handoff_read'));
  assert.match(latestInject(requests), /historical context only/); assert.match(latestInject(requests), /hit your limit/);
  const invoke = page => restored.onCodex({ id: 'handoff-' + page, method: 'item/tool/call', params: { threadId: current.threadId,
    turnId: current.turnId, tool: 'handoff_read', arguments: { page } } });
  await invoke(1); assert.equal(replies.at(-1).result.success, true); assert.match(replies.at(-1).result.contentItems[0].text, /Native full tool output/);
  await invoke(0); assert.equal(replies.at(-1).result.success, false);
  await finishCodex(restored, current); assert.equal(restored.snapshot(current).busySince, null);
  await restored.closeChat(current, previousId);
  assert.equal(current.handoff.pages.join(''), all, 'hiding an inactive tab preserves the active handoff');
  await restored.reset(current); assert.equal(current.handoff, undefined);
  await restored.send(current, 'Fresh Codex');
  assert.equal(requests.filter(request => request.method === 'thread/inject_items').length, 1);
  assert.equal(requests.filter(request => request.method === 'thread/start').at(-1).params.dynamicTools.some(tool => tool.name === 'handoff_read'), false);
  await finishCodex(restored, current);
});

test('Codex can hand off to Claude after a failure and hand back without duplicating inherited context', async t => {
  const { service, session, requests, source } = await fixture(t);
  await service.send(session, 'Initial task');
  await service.onCodex({ method: 'item/agentMessage/delta', params: { threadId: session.threadId, itemId: 'partial', delta: 'Partial progress' } });
  await finishCodex(service, session, 'failed', 'Quota depleted');
  source.items = [{ item: { type: 'dynamicToolCall', tool: 'colab_call_tool', status: 'completed', arguments: { name: 'update_cell' },
    contentItems: [{ type: 'inputText', text: 'Edited cell 4' }, { type: 'inputImage', imageUrl: 'NO_BASE64' }], success: true } },
  { item: { type: 'reasoning', content: ['PRIVATE_REASONING'] } }];
  source.outcomes = [{ status: 'failed', error: { message: 'Quota depleted' } }];
  const originalId = session.chatId;
  await service.handoffChat(session, 'claude', bound);
  assert.equal(session.provider, 'claude'); assert.equal(session.handoff.sourceProvider, 'codex');
  const pages = session.handoff.pages.join('');
  assert.match(pages, /Initial task|Partial progress/); assert.match(pages, /Edited cell 4/); assert.match(pages, /Quota depleted/);
  assert.doesNotMatch(pages, /NO_BASE64|PRIVATE_REASONING/);
  assert.equal(await sendClaude(service, session, 'tools'), 'colab_list_tools,colab_call_tool,handoff_search,handoff_read');
  const seen = await sendClaude(service, session, 'history');
  assert.match(seen, /historical context only/); assert.match(seen, /Partial progress/); assert.doesNotMatch(seen, /Edited cell 4/, 'tool results are looked up, not sent');
  const original = await service.store.readChat(session.key, originalId);
  assert.equal(original.handoff, undefined); assert.equal(original.messages.at(-1).text, 'Partial progress');
  const previousPages = session.handoff.pages;
  await service.handoffChat(session, 'codex', bound);
  assert.equal(session.provider, 'codex'); assert.equal(session.handoff.sourceProvider, 'claude');
  assert.deepEqual(session.handoff.pages.slice(0, previousPages.length), previousPages);
  await service.send(session, 'Second Codex turn');
  const injected = latestInject(requests);
  assert.match(injected, /history pages|History page/); await finishCodex(service, session);
  source.items = [{ item: { type: 'userMessage', content: [{ type: 'text', text: injected }] } },
    { item: { type: 'dynamicToolCall', tool: 'handoff_read', contentItems: [{ type: 'inputText', text: 'DUPLICATE_TOOL_PAGE' }] } },
    { item: { type: 'agentMessage', text: 'New distinct result' } }];
  const prior = session.handoff.pages;
  await service.handoffChat(session, 'claude', bound);
  assert.deepEqual(session.handoff.pages.slice(0, prior.length), prior);
  const newPages = session.handoff.pages.slice(prior.length).join('');
  assert.match(newPages, /New distinct result/); assert.doesNotMatch(newPages, /DUPLICATE_TOOL_PAGE|Provider handoff — historical context only/);
  await service.selectChat(session, originalId);
  assert.equal(session.handoff, undefined); assert.equal(session.provider, 'codex');
  await service.selectProvider(session, 'claude'); assert.equal(session.handoff, undefined); assert.deepEqual(session.messages, []);
});

test('handoff is scoped, waits for the old turn and preserves the snapshot on a failed Codex injection', async t => {
  const { service, session, source, requests } = await fixture(t);
  await assert.rejects(service.handoffChat(session, 'claude', bound), /chưa có ngữ cảnh/);
  await service.send(session, 'Working');
  await assert.rejects(service.handoffChat(session, 'claude', bound), /Dừng/);
  await finishCodex(service, session, 'interrupted');
  await assert.rejects(service.handoffChat(session, 'unknown', bound), /không được hỗ trợ/);
  const oldId = session.chatId; let valid = true;
  source.onRead = async () => { valid = false; };
  await assert.rejects(service.handoffChat(session, 'claude', () => { if (!valid) throw new Error('stale binding'); }), /stale binding/);
  assert.equal(session.chatId, oldId); assert.equal(service.provider(session), 'codex');
  source.onRead = null;
  await service.handoffChat(session, 'claude', bound);
  await service.handoffChat(session, 'codex', bound);
  const pages = [...session.handoff.pages]; source.failInject = true;
  await assert.rejects(service.send(session, 'Try again'), /Chưa nạp được ngữ cảnh/);
  assert.equal(session.threadId, null); assert.deepEqual(session.handoff.pages, pages);
  assert.equal(session.busy, false); assert.equal(requests.filter(item => item.method === 'thread/archive').length, 1);
  source.failInject = false; await service.send(session, 'Retry');
  assert.equal(requests.filter(item => item.method === 'thread/inject_items').length, 2);
  await finishCodex(service, session);
});

test('long history remains readable by bounded pages and short live context, including Unicode', async () => {
  const text = '🐣'.repeat(60_000);
  const handoff = await createHandoff({ messages: [{ role: 'user', text }, { role: 'assistant', text: 'Latest answer' }] }, 'claude', {});
  assert.ok(handoff.pages.length > 3);
  const all = handoff.pages.join(''); assert.match(all, /Latest answer/); assert.ok(all.includes(text));
  assert.ok(handoff.pages.every(page => page.length <= 8_000 && !/[\uD800-\uDBFF]$/.test(page)));
  assert.equal(readHandoffPage(handoff, { page: 1 }).text, handoff.pages[0]);
  assert.throws(() => readHandoffPage(handoff, { page: 1.5 }), /không hợp lệ/);
  assert.ok(handoffContext(handoff).length < 50_000); assert.match(handoffContext(handoff), /handoff_read/);
});

test('native history leaves out encoded images from cell outputs but keeps the text around them', async () => {
  const image = randomBytes(30_000).toString('base64'), wrapped = image.match(/.{1,76}/g).join('\n');
  const cells = JSON.stringify({ outputs: [{ data: { 'image/png': image, 'text/plain': ['<Figure size 640x480>'] } },
    { data: { 'image/jpeg': wrapped } }, { text: 'accuracy 0.91 ' + 'a'.repeat(3_000) }] });
  // Colab nests the notebook JSON as a string in the tool result.
  const text = JSON.stringify({ result: cells });
  const codex = { request: async method => method === 'thread/items/list' ? { data: [
    { type: 'dynamicToolCall', tool: 'colab_call_tool', arguments: { name: 'run_code_cell' }, status: 'completed', success: true,
      contentItems: [{ type: 'inputText', text }] }] } : { data: [] } };
  const handoff = await createHandoff({ threadId: 'thread', messages: [{ role: 'user', text: 'Plot it' }] }, 'codex', { request: codex.request });
  const all = handoff.pages.join('');
  assert.equal(handoff.pages.length, 1); assert.equal(handoff.incomplete, false);
  assert.equal(all.match(/Encoded image or file omitted/g).length, 2);
  assert.ok(!all.includes(image.slice(100, 170)) && !all.includes(image.slice(20_000, 20_060)));
  for (const kept of ['<Figure size 640x480>', 'accuracy 0.91', 'a'.repeat(3_000), 'run_code_cell']) assert.ok(all.includes(kept), kept.slice(0, 30));
});

test('a very large embedded file is left out without losing the rest of the native history', async () => {
  const file = randomBytes(7_500_000).toString('base64');
  for (const data of [file, file.match(/.{1,76}/g).join('\n')]) {
    const codex = { request: async method => method === 'thread/items/list' ? { data: [
      { type: 'dynamicToolCall', tool: 'colab_call_tool', arguments: {}, contentItems: [{ type: 'inputText', text: 'before ' + data + ' after' }] },
      { type: 'agentMessage', text: 'Native answer' }] } : { data: [] } };
    const handoff = await createHandoff({ threadId: 'thread', messages: [] }, 'codex', { request: codex.request });
    assert.equal(handoff.pages.length, 1); assert.equal(handoff.incomplete, false);
    assert.match(handoff.pages[0], /Native answer/); assert.match(handoff.pages[0], /before \[Encoded image or file omitted: \d{8} characters.*\].{0,80} after/);
  }
});

test('memory search finds old tool results by words, with or without accents, in a small answer', async () => {
  const records = Array.from({ length: 400 }, (_, index) => ({ role: 'assistant', text: `Bước ${index}: ` + 'nội dung khác '.repeat(60) }));
  records[37].text += ' Độ chính xác val_acc=0.913 của mô hình ResNet50 🐣'; records[320].text += ' val_acc=0.871 của mô hình khác';
  const handoff = await createHandoff({ messages: records }, 'claude', {}), search = query => callHandoffTool(handoff, 'handoff_search', { query });
  for (const query of ['do chinh xac resnet50', 'ĐỘ CHÍNH XÁC ResNet50', 'val_acc=0.913']) {
    const [best] = search(query).matches; assert.match(best.text, /val_acc=0\.913/, query);
    assert.match(callHandoffTool(handoff, 'handoff_read', { page: best.page }).text, /ResNet50/);
  }
  assert.match(search('val_acc').matches[0].text, /0\.871/, 'the newest of equal matches comes first');
  const common = search('nội dung'); assert.equal(common.matches.length, 6); assert.ok(common.totalMatches > 6); assert.ok(JSON.stringify(common).length < 5_000);
  assert.deepEqual(search('khôngcótừnày').matches, []); assert.match(search('khôngcótừnày').note, /No match/);
  const odd = { pages: ['İstanbul '.repeat(20) + 'VAL_ACC=0.9 İ', ...Array.from({ length: 8 }, () => 'needle ' + '"\\\n'.repeat(400))] };
  assert.match(callHandoffTool(odd, 'handoff_search', { query: 'val_acc' }).matches[0].text, /VAL_ACC=0\.9/);
  assert.ok(JSON.stringify(callHandoffTool(odd, 'handoff_search', { query: 'needle' })).length <= 5_000);
  for (const query of ['', '   ', undefined, 5]) assert.throws(() => search(query), /từ khóa/);
  const large = { pages: Array.from({ length: 1_050 }, (_, index) => ('Kết quả huấn luyện ' + index + ' ').repeat(500).slice(0, 8_000)) }, started = performance.now();
  callHandoffTool(large, 'handoff_search', { query: 'ket qua huan luyen 7' }); assert.ok(performance.now() - started < 2_000);
});

test('the brief always keeps the unfinished request and its error, however long the turn was', async () => {
  const turn = Array.from({ length: 20 }, (_, index) => [{ role: 'activity', entries: Array.from({ length: 8 }, () => ({ label: 'Chạy cell', detail: 'run_code_cell', status: 'completed' })) },
    { role: 'assistant', text: `Tiến độ ${index} ` + 'x'.repeat(400) }]).flat();
  const current = { role: 'user', text: 'CURRENT_REQUEST', turnStatus: 'failed', turnError: 'QUOTA_ERR' };
  for (const messages of [[{ role: 'user', text: 'OLD_GOAL' }, { role: 'assistant', text: 'Done' }, current, ...turn], [current, ...turn], [current, ...turn.slice(0, 2)]]) {
    const { brief } = await createHandoff({ messages, worker: { uncertain: {} } }, 'claude', {});
    assert.ok(brief.length <= 12_000, String(brief.length));
    for (const text of ['[User] CURRENT_REQUEST', 'was failed: QUOTA_ERR', messages.at(-1).text.slice(0, 12), 'uncertain outcome']) assert.ok(brief.includes(text), text);
    assert.equal(brief.split('CURRENT_REQUEST').length, 2, 'shown once'); assert.equal(brief.includes('OLD_GOAL'), messages[0].text === 'OLD_GOAL');
    assert.ok(brief.indexOf('CURRENT_REQUEST') < brief.indexOf('Tiến độ'));
  }
});

test('a long message keeps the shape of its code, its decisions and where the full text is', async () => {
  const filler = Array.from({ length: 200 }, (_, index) => `    value_${index} = compute(value_${index - 1})`).join('\n');
  const code = '```python\nBATCH_SIZE = 16\n' + filler + '\ndef train_middle(model, lam):\n' + filler + '\nclass MiddleNet(nn.Module):\n' + filler + '\n```';
  const talk = 'câu trả lời bình thường. '.repeat(90);
  const brief = async (...texts) => (await createHandoff({ messages: texts.map((text, index) => ({ role: index % 2 ? 'assistant' : 'user', text })) }, 'codex', {}));
  const fenced = await brief('Sửa hàm này\n' + code + '\nNhớ giữ nguyên seed');
  for (const text of ['Sửa hàm này', 'BATCH_SIZE = 16', 'def train_middle(model, lam):', 'class MiddleNet(nn.Module):', '[end of code]', 'Nhớ giữ nguyên seed']) assert.ok(fenced.brief.includes(text), text);
  assert.ok(fenced.brief.length < 3_200, String(fenced.brief.length)); assert.match(fenced.brief, /\[Code shortened: python, \d+ lines; full text in history page 1\]/);

  const plain = await brief(talk + '\n' + 'def pasted_without_fence(x):\n' + filler + '\nKết luận: dùng lambda 0,3 thay vì 1.\n' + talk);
  for (const text of ['def pasted_without_fence(x):', 'Kết luận: dùng lambda 0,3 thay vì 1.', 'full text in history page 1']) assert.ok(plain.brief.includes(text), text);
  assert.ok(plain.brief.length < 3_200, String(plain.brief.length));

  const small = 'Ngắn\n```js\nconst a = 1;\n```\nHết', kept = await brief(small);
  assert.equal(kept.brief, '[User] ' + small, 'short messages are not touched');
  for (const odd of ['```\n' + 'x'.repeat(20_000), '`'.repeat(20_000), '\n'.repeat(20_000), '🐣'.repeat(9_000), ('```\n' + 'def f():\n').repeat(3_000)]) {
    const { brief: result } = await brief(odd); assert.ok(result.length < 3_200, String(result.length)); assert.doesNotMatch(result, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  }
});

test('messages left out of the brief are listed with their page, decisions before progress reports', async () => {
  const messages = [{ role: 'user', text: 'FIRST_GOAL' }, { role: 'user', text: 'Hãy so sánh hai cách chia tập dữ liệu theo bệnh nhân nhé' },
    { role: 'assistant', text: 'Mình đã xem xong.\n**Quyết định:** dùng EARLY_CHOICE thay vì chia ngẫu nhiên, AUC 0,91.\nCảm ơn bạn.' },
    ...Array.from({ length: 150 }, (_, index) => [{ role: 'user', text: 'xong chưa' }, { role: 'assistant', text: `Đang chạy lượt ${index}. ` + 'bình thường '.repeat(60) }]).flat(),
    { role: 'user', text: 'LATEST_REQUEST' }];
  const started = performance.now(), handoff = await createHandoff({ messages }, 'codex', {}), { brief, pages } = handoff;
  assert.ok(performance.now() - started < 1_000); assert.ok(brief.length <= 12_000, String(brief.length));
  const [, page] = brief.match(/- p\.(\d+) Assistant: .*EARLY_CHOICE.*AUC 0,91/); assert.match(pages[page - 1], /EARLY_CHOICE/);
  assert.match(brief, /- p\.1 User: Hãy so sánh hai cách/); assert.doesNotMatch(brief, /- p\.\d+ User: xong chưa/); assert.ok(brief.includes('LATEST_REQUEST'));
  assert.equal(brief.split('FIRST_GOAL').length, 2, 'the goal is shown once'); assert.ok(brief.indexOf('EARLY_CHOICE') < brief.indexOf('LATEST_REQUEST'));

  // Copied messages are looked up in the pages of the transfer before.
  const again = await createHandoff({ messages: [...messages.map(message => ({ ...message, imported: true })), { role: 'assistant', text: 'NEXT' }], handoff }, 'claude', {});
  const [, second] = again.brief.match(/- p\.(\d+) Assistant: .*EARLY_CHOICE/); assert.match(again.pages[second - 1], /EARLY_CHOICE/);
  const few = await createHandoff({ messages: messages.slice(0, 4) }, 'codex', {}); assert.doesNotMatch(few.brief, /Older messages/);
});

test('only a brief goes along with the first message; tool results stay in the pages', async () => {
  const step = (label, extra = {}) => ({ label, detail: 'get_cells · cell 0–9', status: 'completed', ...extra });
  const output = 'TOOL_RESULT ' + 'row '.repeat(12_000);
  const request = async method => method === 'thread/items/list' ? { data: [{ type: 'dynamicToolCall', tool: 'colab_call_tool', arguments: {}, contentItems: [{ type: 'inputText', text: output }] }] } : { data: [] };
  const recent = [{ role: 'user', text: 'Vẽ biểu đồ', attachments: [{ name: 'data.csv', size: 1 }], turnStatus: 'failed', turnError: 'hit your limit' },
    { role: 'activity', omittedCount: 2, entries: [step('Đọc notebook'), step('Chạy cell', { status: 'failed', error: 'NameError: df' })] },
    { role: 'assistant', text: 'Đang làm dở' }];
  const worker = { run: { name: 'run_code_cell', settled: false } };
  const short = handoffContext(await createHandoff({ threadId: 'thread', messages: recent, worker }, 'codex', { request }));
  assert.ok(short.length < 2_500, String(short.length)); assert.doesNotMatch(short, /TOOL_RESULT/);
  for (const text of ['[User] Vẽ biểu đồ', '[Attached: data.csv]', 'was failed: hit your limit', '2 earlier; Đọc notebook', 'NameError: df', '[Assistant] Đang làm dở', 'still running', 'handoff_read']) assert.ok(short.includes(text), text);

  const messages = [{ role: 'user', text: 'FIRST_GOAL' }, ...Array.from({ length: 120 }, (_, index) => ({ role: index % 2 ? 'user' : 'assistant', text: `Message ${index} ` + '🐣'.repeat(400) })),
    { role: 'user', text: 'START ' + 'x'.repeat(9_000) + ' END' }];
  const long = await createHandoff({ threadId: 'thread', messages }, 'codex', { request }), context = handoffContext(long);
  assert.ok(context.length < 14_000, String(context.length)); assert.doesNotMatch(context, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  for (const text of ['[First request] FIRST_GOAL', 'Message 119', 'START xxx', 'xxx END', 'shortened']) assert.ok(context.includes(text), text);
  assert.ok(!context.includes('Message 5 ')); assert.ok(long.pages.join('').includes('TOOL_RESULT') && long.pages.join('').includes('Message 5 '));
  const { brief, ...saved } = long; assert.ok(brief); assert.match(handoffContext(saved), /\[History page/, 'a transfer saved by an older bridge still works');
});

test('Claude transcript skips inherited context wrapped in reminders and signals a broken parent chain', async t => {
  const { service, session, configDir } = await fixture(t);
  await service.selectProvider(session, 'claude'); await sendClaude(service, session, 'New prompt');
  const cwd = service.chatWorkspace(session), folder = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(folder, { recursive: true });
  const first = { uuid: 'first', parentUuid: null, cwd, entrypoint: 'sdk-cli', type: 'user', message: { content: 'Older abandoned prompt' } };
  const user = { uuid: 'new', parentUuid: 'missing-parent', cwd, type: 'user', message: { content: [
    { type: 'text', text: ' <system-reminder>Wrapper</system-reminder>\nProvider handoff — historical context only. OLD_DUPLICATE' },
    { type: 'text', text: 'New actual prompt' },
  ] } };
  const answer = { uuid: 'answer', parentUuid: 'new', cwd, type: 'assistant', message: { content: [{ type: 'text', text: 'New actual response' }] } };
  await writeFile(path.join(folder, session.threadId + '.jsonl'), [first, user, answer].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await service.handoffChat(session, 'codex', bound);
  assert.equal(session.handoff.incomplete, true);
  assert.match(session.handoff.pages.join(''), /New actual prompt/); assert.match(session.handoff.pages.join(''), /New actual response/);
  assert.doesNotMatch(session.handoff.pages.join(''), /OLD_DUPLICATE|Wrapper|Older abandoned prompt/);
});
