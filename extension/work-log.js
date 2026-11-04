export function workDuration(milliseconds) {
  if (milliseconds > 0 && milliseconds < 1000) return '<1 giây';
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} phút${seconds % 60 ? ' ' + seconds % 60 + ' giây' : ''}` : `${seconds} giây`;
}

const states = { running: 'Đang chạy', completed: 'Hoàn tất', failed: 'Có lỗi', interrupted: 'Đã dừng' };
const icons = {
  notebook: 'M5 4h14v16H5zM9 4v16m3-11h4m-4 4h4',
  search: 'M21 21l-5-5m2-6a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  command: 'm5 7 4 5-4 5m7 0h7',
  file: 'M5 3h10l4 4v14H5zm9 0v5h5',
  tool: 'm8 4-5 8 5 8m8-16 5 8-5 8',
  context: 'M5 7h14M5 12h10M5 17h6',
};

function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[kind] || icons.tool);
  svg.append(path);
  return svg;
}

export function renderWorkLog(container, message) {
  let log = container.querySelector('.work-log');
  if (!log) {
    log = document.createElement('details');
    log.className = 'work-log';
    log.open = true;
    const summary = document.createElement('summary');
    summary.className = 'work-summary';
    const list = document.createElement('ol');
    list.className = 'work-entries';
    log.append(summary, list);
    container.append(log);
  }
  log.dataset.status = message.status;
  const duration = message.endedAt == null ? '' : workDuration(message.endedAt - message.startedAt);
  const label = message.status === 'running' ? 'Đang làm việc' :
    message.status === 'completed' ? 'Đã làm việc' : states[message.status] || 'Hoạt động';
  const count = message.entries.length + (message.omittedCount || 0);
  log.querySelector('summary').textContent = label + (duration ? ' trong ' + duration : '') + ' · ' + count + ' hoạt động';
  const rows = message.entries.map(entry => {
    const row = document.createElement('li');
    row.className = 'work-entry';
    row.dataset.status = entry.status;
    row.append(icon(entry.kind));
    const body = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'work-label';
    title.textContent = entry.label;
    const detail = document.createElement('div');
    detail.className = 'work-detail';
    detail.textContent = entry.error || entry.detail || '';
    detail.title = detail.textContent;
    body.append(title, detail);
    const status = document.createElement('span');
    status.className = 'work-status';
    status.textContent = entry.status === 'completed' && entry.durationMs != null ? workDuration(entry.durationMs) :
      states[entry.status] || '';
    status.setAttribute('aria-label', states[entry.status] || '');
    row.append(body, status);
    return row;
  });
  if (message.omittedCount) {
    const note = document.createElement('li');
    note.className = 'work-detail';
    note.textContent = 'Hiển thị 100 hoạt động gần nhất.';
    rows.unshift(note);
  }
  log.querySelector('ol').replaceChildren(...rows);
}
