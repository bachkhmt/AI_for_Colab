import { createHash } from 'node:crypto';
import path from 'node:path';
import { WebSocket } from 'ws';

export const NATIVE_HOST = 'com.bachkhmt.colab_codex_sidebar';
export function projectIdentity(root) {
  let normalized = path.resolve(root);
  if (process.platform === 'win32') normalized = normalized.toLowerCase();
  return createHash('sha256').update(normalized).digest('hex');
}

// Authenticate before treating a listener as our bridge. A health response alone
// cannot establish that a process on this port belongs to this installation.
export function bridgeRequest(config, method, params = {}, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`, { maxPayload: 64 * 1024 });
    let settled = false;
    let authenticated = false;
    const finish = (error, value) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (socket.readyState === WebSocket.OPEN) socket.close(); else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Bridge control timeout')), timeoutMs);
    socket.on('open', () => socket.send(JSON.stringify({ id: 1, method: 'auth', params: { token: config.token } })));
    socket.on('error', error => finish(error));
    socket.on('close', code => finish(Object.assign(new Error(code === 1008 ? 'Bridge pairing key rejected. Không khởi động thêm phiên khác.' : 'Bridge closed before responding'),
      { code: code === 1001 && authenticated ? 'BRIDGE_STOPPING' : code })));
    socket.on('message', bytes => {
      try {
        const message = JSON.parse(bytes);
        if (message.error) return finish(new Error(message.error.message));
        if (message.id === 1) {
          if (!message.result?.bridgeControl) return finish(new Error('Bridge đang chạy là bản cũ. Khởi động lại bằng Start Codex Sidebar.cmd.'));
          authenticated = true;
          socket.send(JSON.stringify({ id: 2, method, params }));
        } else if (message.id === 2) finish(null, message.result);
      } catch (error) { finish(error); }
    });
  });
}
export async function probeBridge(config, root, options) {
  let status;
  try { status = await bridgeRequest(config, 'bridge/status', {}, options); }
  catch (error) {
    if (error.code === 'ECONNREFUSED') return null;
    // A resetting socket is not proof of a healthy bridge. Wait for it to become
    // authenticated or fully offline; never launch merely because it reset.
    // The WebSocket server refuses new connections with 503 while it closes.
    if (/server response: 503/.test(error.message)) return { stopping: true };
    if (['BRIDGE_STOPPING', 'ECONNRESET', 'EPIPE', 1001, 1006].includes(error.code)) return { stopping: true };
    throw error;
  }
  if (status.projectId !== projectIdentity(root)) throw new Error('Cổng bridge đang được dùng bởi bản cài khác. Không mở thêm bridge.');
  return status;
}
