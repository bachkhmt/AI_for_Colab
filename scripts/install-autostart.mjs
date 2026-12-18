import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { installedExtensionIds, writeNativeInstallation, registerNativeInstallation, unregisterNativeInstallation } from './native-installation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
try {
  if (process.argv.includes('--uninstall')) {
    const removed = await unregisterNativeInstallation(path.join(root, '.state/native-host.json'));
    console.log(removed ? 'Đã gỡ đăng ký tự khởi động. Lịch sử chat và đăng nhập Codex được giữ lại.' : 'Không có đăng ký tự khởi động của thư mục này.');
  } else {
    await import('./setup.mjs');
    const ids = await installedExtensionIds(path.join(root, 'extension'));
    for (let index = 2; index < process.argv.length; index++) if (process.argv[index] === '--extension-id') ids.push(process.argv[++index] || '');
    if (!ids.length && process.argv.includes('--interactive')) {
      const { createInterface } = await import('node:readline/promises');
      const input = createInterface({ input: process.stdin, output: process.stdout });
      try {
        console.log('Mở chrome://extensions, tìm Codex for Colab và chép ID của tiện ích.');
        ids.push((await input.question('Extension ID: ')).trim());
      } finally { input.close(); }
    }
    if (!ids.length) throw new Error(`Chưa tìm thấy tiện ích ở thư mục này. Nạp extension trong Chrome trước, hoặc chạy ${npm} run install:autostart -- --extension-id <ID trên chrome://extensions>.`);
    const { manifestPath } = await writeNativeInstallation(root, ids);
    await registerNativeInstallation(manifestPath);
    console.log('Đã cài tự khởi động cho ' + new Set(ids).size + ' ID tiện ích trên tài khoản ' + (process.platform === 'darwin' ? 'macOS' : 'Windows') + ' hiện tại.');
    console.log('Trong chrome://extensions, Reload Codex for Colab rồi mở sidebar. Không cần mở terminal.');
    console.log(process.platform === 'darwin' ? 'Không tạo Login Item/LaunchAgent và không cần sudo.' : 'Không thêm chương trình vào Windows Startup và không cần Administrator.');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
