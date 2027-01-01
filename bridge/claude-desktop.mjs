import { spawn } from 'node:child_process';

export const claudeDesktopSupported = (platform = process.platform) => ['darwin', 'win32'].includes(platform);

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FAILED = 'Không mở được Claude desktop. Cài hoặc cập nhật ứng dụng Claude trên máy này rồi thử lại.';
// The link is always passed as data, never inside the script text.
const WINDOWS_SCRIPT = `$ErrorActionPreference = 'Stop'
Start-Process -FilePath $env:CLAUDE_SESSION_LINK`;

// "claude --desktop --resume" needs an interactive terminal, so this opens the link that the app handles itself.
export function claudeDesktopCommand(sessionId, platform = process.platform) {
  const link = `claude://resume?session=${sessionId}`;
  if (platform === 'darwin') return { command: '/usr/bin/open', args: [link] };
  return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
    env: { CLAUDE_SESSION_LINK: link } };
}

// Resolves when the system has passed the link on. Only the app knows whether it then shows the chat.
// The time limit stays below the one for stopping the bridge, which waits for this.
export async function openClaudeDesktop(sessionId, { platform = process.platform, command = claudeDesktopCommand, timeoutMs = 5000 } = {}) {
  if (!claudeDesktopSupported(platform)) throw new Error('Hệ điều hành này chưa hỗ trợ mở chat trong Claude desktop.');
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('Mã phiên Claude không hợp lệ.');
  const { command: file, args, env } = command(sessionId, platform);
  await new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, env: { ...process.env, ...env }, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const finish = failed => { clearTimeout(timer); failed ? reject(new Error(FAILED)) : resolve(); };
    child.once('error', () => finish(true));
    child.once('close', code => finish(code !== 0));
  });
}
