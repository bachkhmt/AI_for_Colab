import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const folderDialogSupported = (platform = process.platform) => ['darwin', 'win32'].includes(platform);

const PROMPT = 'Chọn thư mục dự án';
// The starting folder is always passed as data (an argument or a variable), never inside the script text.
// AppleScript's own "choose folder" opens behind Chrome, so this uses a modal panel that stays on top.
const MAC_SCRIPT = `ObjC.import('AppKit');
function run(argv) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const panel = $.NSOpenPanel.openPanel;
  panel.canChooseFiles = false; panel.canChooseDirectories = true; panel.canCreateDirectories = true;
  panel.message = '${PROMPT}'; panel.prompt = 'Chọn';
  if (argv.length) panel.directoryURL = $.NSURL.fileURLWithPath(argv[0]);
  app.activateIgnoringOtherApps(true);
  // The scripting bridge returns this integer as a string.
  return Number(panel.runModal) === 1 ? ObjC.unwrap(panel.URL.path) : '';
}`;
const WINDOWS_SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '${PROMPT}'
if ($env:COLAB_FOLDER_START) { $dialog.SelectedPath = $env:COLAB_FOLDER_START }
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.SelectedPath) }`;

export function folderDialogCommand(directory, platform = process.platform) {
  if (platform === 'darwin') return { command: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', MAC_SCRIPT, ...(directory ? [directory] : [])] };
  // EncodedCommand avoids quoting rules and keeps the Vietnamese text intact.
  return { command: 'powershell.exe', args: ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
    env: { COLAB_FOLDER_START: directory || '' } };
}

async function startingFolder(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) return undefined;
  const input = value.trim(), directory = /^~[\\/]/.test(input) ? path.resolve(homedir(), input.slice(2)) : input;
  if (!path.isAbsolute(directory)) return undefined;
  return await stat(directory).then(info => info.isDirectory(), () => false) ? directory : undefined;
}

let open = false;
// Shows the system folder dialog and returns the chosen path, or null when it is cancelled.
export async function chooseFolder(directory, { signal, platform = process.platform, command = folderDialogCommand, timeoutMs = 300_000 } = {}) {
  if (!folderDialogSupported(platform)) throw new Error('Hệ điều hành này chưa hỗ trợ hộp thoại chọn thư mục. Nhập đường dẫn trực tiếp.');
  if (open) throw new Error('Cửa sổ chọn thư mục đang mở. Chọn hoặc đóng cửa sổ đó trước.');
  open = true;
  try {
    const dialog = command(await startingFolder(directory), platform);
    if (signal?.aborted) return null;
    return await new Promise((resolve, reject) => {
      const child = spawn(dialog.command, dialog.args, { windowsHide: true, env: { ...process.env, ...dialog.env }, stdio: ['ignore', 'pipe', 'ignore'] });
      let stdout = '', stopped = false;
      const stop = () => { stopped = true; child.kill(); };
      const timer = setTimeout(stop, timeoutMs);
      signal?.addEventListener('abort', stop, { once: true });
      child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
      const finish = (error, value) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); error ? reject(error) : resolve(value); };
      child.once('error', () => finish(new Error('Không mở được cửa sổ chọn thư mục. Nhập đường dẫn trực tiếp.')));
      child.once('close', code => {
        const chosen = stdout.replace(/[\r\n]+$/, '');
        // Both scripts exit normally without a path when the user cancels.
        if (stopped || (!code && !chosen)) finish(null, null);
        else if (code) finish(new Error('Không mở được cửa sổ chọn thư mục. Nhập đường dẫn trực tiếp.'));
        else finish(null, path.parse(chosen).root === chosen ? chosen : chosen.replace(/[\\/]$/, ''));
      });
    });
  } finally { open = false; }
}
