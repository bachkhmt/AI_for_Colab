const MAX_ENTRIES = 100;

export function describeTool(tool, argumentsValue) {
  let args = argumentsValue;
  try { if (typeof args === 'string') args = JSON.parse(args); } catch { args = null; }
  if (tool === 'handoff_search') return { kind: 'search', label: 'Tìm trong lịch sử chuyển tiếp', detail: String(args?.query || '').slice(0, 240) };
  if (tool === 'handoff_read') return { kind: 'context', label: 'Đọc lịch sử chuyển tiếp', detail: 'Trang ' + String(args?.page || '') };
  if (tool === 'project_list_files' || tool === 'project_read_file') {
    return { kind: 'file', label: tool === 'project_list_files' ? 'Liệt kê file dự án' : 'Đọc file dự án', detail: String(args?.path || '').slice(0, 240) };
  }
  const name = tool === 'colab_list_tools' ? tool : String(args?.name || tool).slice(0, 80);
  const labels = {
    colab_list_tools: 'Đọc danh sách công cụ', get_cells: 'Đọc notebook', list_cells: 'Đọc notebook',
    add_code_cell: 'Tạo cell code', add_text_cell: 'Tạo cell Markdown', update_cell: 'Sửa cell',
    delete_cell: 'Xóa cell', move_cell: 'Di chuyển cell', run_code_cell: 'Chạy cell', execute_cell: 'Chạy cell', wait_for_running_cell: 'Chờ cell chạy xong',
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

// A turn can hold several work groups, one between each pair of answer texts, so the chat
// reads in the order things happened. Groups never cross the user's message.
function turnGroups(session) {
  const groups = [];
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index];
    if (message.role === 'user') break;
    if (message.role === 'activity' && message.status === 'running' && message.turnId === session.turnId) groups.unshift(message);
  }
  return groups;
}
const isRunning = group => group.entries.some(entry => entry.status === 'running');
function closeGroup(group, status) { group.status = status; group.endedAt = Date.now(); group.revision++; }

export function startWork(session, id, descriptor) {
  const existing = turnGroups(session).find(item => item.entries.some(entry => entry.id === id));
  if (existing) return existing;
  let group = session.messages.find(message => message.id === session.workGroupId);
  if (!group || group.status !== 'running') {
    group = { id: crypto.randomUUID(), role: 'activity', text: '', turnId: session.turnId,
      startedAt: session.turnStartedAt ?? Date.now(), status: 'running', revision: 0, entries: [], omittedCount: 0 };
    session.workGroupId = group.id;
    // Later groups of this turn measure their own time.
    session.turnStartedAt = null;
    session.messages.push(group);
    if (session.messages.length > 300) session.messages.splice(0, session.messages.length - 300);
  }
  if (group.entries.length === MAX_ENTRIES) { group.entries.shift(); group.omittedCount++; }
  group.entries.push({ id, ...descriptor, status: 'running', startedAt: Date.now(), revision: 1 });
  group.revision++;
  return group;
}

// Called when answer text starts: later work belongs below that text.
// A group with a tool still running stays open until that tool finishes.
export function splitWork(session) {
  const group = session.messages.find(message => message.id === session.workGroupId);
  session.workGroupId = null;
  if (!group || group.status !== 'running' || isRunning(group)) return null;
  closeGroup(group, 'completed');
  return group;
}

export function finishWork(session, id, status, error, durationMs) {
  const group = turnGroups(session).find(item => item.entries.some(entry => entry.id === id));
  const entry = group?.entries.find(item => item.id === id);
  if (!entry || entry.status !== 'running') return null;
  entry.status = status;
  entry.revision = (entry.revision || 0) + 1;
  entry.durationMs = Math.max(0, durationMs ?? Date.now() - entry.startedAt);
  if (error) entry.error = String(error).slice(0, 240);
  if (group.id !== session.workGroupId && !isRunning(group)) closeGroup(group, 'completed');
  else group.revision++;
  return group;
}

// Returns every group that was still open, oldest first.
export function finishTurnWork(session, status) {
  const groups = turnGroups(session);
  for (const group of groups) {
    closeGroup(group, status);
    for (const entry of group.entries) {
      if (entry.status !== 'running') continue;
      entry.status = status === 'completed' ? 'interrupted' : status;
      entry.revision = (entry.revision || 0) + 1;
      entry.durationMs = Math.max(0, group.endedAt - entry.startedAt);
    }
  }
  return groups;
}
