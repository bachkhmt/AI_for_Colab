import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
await mkdir(path.join(root, '.state'), { recursive: true, mode: 0o700 });
let config;
try { config = JSON.parse(await readFile(path.join(root, '.state/config.json'), 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  config = { port: 8766, token: randomBytes(32).toString('hex') };
  await writeFile(path.join(root, '.state/config.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
}
await writeFile(path.join(root, 'extension/local-config.js'), `// Generated locally; contains a bridge pairing secret, never an OpenAI token.\nwindow.COLAB_CODEX_CONFIG = ${JSON.stringify({ port: config.port, token: config.token })};\n`, { mode: 0o600 });
console.log('Setup complete. Extension folder: ' + path.join(root, 'extension'));
console.log(process.platform === 'win32' ? 'Start the local bridge with npm.cmd start (or double-click Start Codex Sidebar.cmd).' : 'Start the local bridge with npm start.');
