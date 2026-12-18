const MAX_ENTRIES = 100;

export function describeTool(tool, argumentsValue) {
  let args = argumentsValue;
  try { if (typeof args === 'string') args = JSON.parse(args); } catch { args = null; }
  if (tool === 'project_list_files' || tool === 'project_read_file') {
    return { kind: 'file', label: tool === 'project_list_files' ? 'Liệt kê file dự án' : 'Đọc file dự án', detail: String(args?.path || '').slice(0, 240) };
  }
  const name = tool === 'colab_list_tools' ? tool : String(args?.name || tool).slice(0, 80);
  const labels = {
    colab_list_tools: 'Đọc danh sách công cụ', get_cells: 'Đọc notebook', list_cells: 'Đọc notebook',
    add_code_cell: 'Tạo cell code', add_text_cell: 'Tạo cell Markdown', update_cell: 'Sửa cell',
    delete_cell: 'Xóa cell', move_cell: 'Di chuyển cell', run_code_cell: 'Chạy cell', execute_cell: 'Chạy cell',
  };
  const range = args?.arguments;
  const start = range?.cellIndexStart;
  const end = range?.cellIndexEnd;
  const detail = Number.isInteger(start) && Number.isInteger(end) ? `${name} · cell ${start}–${end}` : name;
  return { kind: 'notebook', label: labels[name] || 'Công cụ notebook', detail };
}

export function describeItem(item) {
  switch (item?.type) {
    case 'webSearch': return { kind: 'search', label: 'Tìm kiếm web', detail: String(item.query || item.action?.url || '').slice(0, 240) };
    case 'commandExecution': return { kind: 'command', label: 'Chạy lệnh', detail: String(item.command || '').slice(0, 240) };
    case 'mcpToolCall': return { kind: 'tool', label: 'Gọi công cụ', detail: [item.server, item.tool].filter(Boolean).join(' · ').slice(0, 240) };
    case 'fileChange': return { kind: 'file', label: 'Chỉnh sửa file', detail: `${item.changes?.length || 0} file` };
    case 'contextCompaction': return { kind: 'context', label: 'Thu gọn ngữ cảnh', detail: '' };
    default: return null;
  }
}

export function startWork(session, id, descriptor) {
  let group = session.messages.find(message => message.id === session.workGroupId);
  if (!group || group.status !== 'running') {
    group = { id: crypto.randomUUID(), role: 'activity', text: '', turnId: session.turnId,
      startedAt: session.turnStartedAt ?? Date.now(), status: 'running', revision: 0, entries: [], omittedCount: 0 };
    session.workGroupId = group.id;
    session.messages.push(group);
    if (session.messages.length > 300) session.messages.splice(0, session.messages.length - 300);
  }
  if (group.entries.some(entry => entry.id === id)) return group;
  if (group.entries.length === MAX_ENTRIES) { group.entries.shift(); group.omittedCount++; }
  group.entries.push({ id, ...descriptor, status: 'running', startedAt: Date.now(), revision: 1 });
  group.revision++;
  return group;
}

export function finishWork(session, id, status, error, durationMs) {
  const group = session.messages.find(message => message.id === session.workGroupId);
  if (!group || group.status !== 'running') return null;
  const entry = group.entries.find(item => item.id === id);
  if (!entry || entry.status !== 'running') return null;
  entry.status = status;
  entry.revision = (entry.revision || 0) + 1;
  entry.durationMs = Math.max(0, durationMs ?? Date.now() - entry.startedAt);
  if (error) entry.error = String(error).slice(0, 240);
  group.revision++;
  return group;
}

export function finishTurnWork(session, status) {
  const group = session.messages.find(message => message.id === session.workGroupId);
  if (!group || group.status !== 'running') return null;
  group.status = status;
  group.endedAt = Date.now();
  for (const entry of group.entries) {
    if (entry.status === 'running') {
      entry.status = status === 'completed' ? 'interrupted' : status;
      entry.revision = (entry.revision || 0) + 1;
      entry.durationMs = Math.max(0, group.endedAt - entry.startedAt);
    }
  }
  group.revision++;
  return group;
}
