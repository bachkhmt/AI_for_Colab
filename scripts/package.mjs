import { spawnSync } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const extension = (await readdir(path.join(root, 'extension'), { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name !== 'local-config.js').map(entry => `extension/${entry.name}`);
const source = ['package.json', 'package-lock.json', 'README.md', 'THIRD_PARTY_NOTICES.md', 'Start Codex Sidebar.cmd', 'Stop Codex Sidebar.cmd',
  'Install Bridge Autostart.cmd', 'Uninstall Bridge Autostart.cmd',
  'bridge/bridge-control.mjs', 'bridge/process-lock.mjs', 'bridge/idle-shutdown.mjs', 'bridge/native-host.mjs', 'bridge/native-launcher.mjs', 'bridge/native-protocol.mjs',
  'bridge/server.mjs', 'bridge/runtime.mjs', 'bridge/opencode-runtime.mjs', 'bridge/opencode-v2-client.mjs', 'bridge/session-store.mjs', 'bridge/policy.mjs', 'bridge/protocol.mjs', 'bridge/colab_worker.py', 'bridge/attachments.mjs', 'bridge/attachment-processor.mjs', 'bridge/attachment-worker.mjs', 'bridge/activity.mjs', 'bridge/work-stream.mjs',
  'scripts', 'tests', 'docs', 'extension/vendor/highlightjs', ...extension];
const target = path.join(root, 'dist/colab-codex-sidebar.zip');
await mkdir(path.dirname(target), { recursive: true });
const tool = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
const result = spawnSync(tool, ['-a', '-cf', target, ...source], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.status !== 0) throw result.error || new Error('Could not create release archive');
console.log(target);
