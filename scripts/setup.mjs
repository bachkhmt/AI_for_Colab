import { mkdir, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ensureAntigravityPythonEnv, ensureColabPythonEnv, venvExecutablePath } from '../bridge/python-env.mjs';
import { protectInstallation, writePrivate } from '../bridge/private-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stateDir = process.env.COLAB_CODEX_STATE_DIR || path.join(root, '.state');
const args = new Set(process.argv.slice(2));
const skipVenv = args.has('--skip-venv') || process.env.COLAB_CODEX_SKIP_VENV === '1';
const includeAntigravity = args.has('--antigravity');

await mkdir(stateDir, { recursive: true, mode: 0o700 });
for (const error of await protectInstallation(root, stateDir)) console.warn('Could not restrict access: ' + error.message);
let config;
try { config = JSON.parse(await readFile(path.join(stateDir, 'config.json'), 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  config = { port: 8766, token: randomBytes(32).toString('hex') };
  await writePrivate(path.join(stateDir, 'config.json'), JSON.stringify(config, null, 2));
}
await writePrivate(path.join(root, 'extension/local-config.js'), `// Generated locally; contains a bridge pairing secret, never an OpenAI token.\nwindow.COLAB_CODEX_CONFIG = ${JSON.stringify({ port: config.port, token: config.token })};\n`);

if (!skipVenv) {
  console.log('Preparing persistent Colab Python virtualenv...');
  const colabEnv = await ensureColabPythonEnv(stateDir);
  console.log(`${colabEnv.created ? 'Created' : 'Reused'} Colab venv: ${colabEnv.venvDir}`);

  const colabMcpBinary = venvExecutablePath(colabEnv.venvDir, 'colab-mcp');
  const mcpConfigPath = path.join(root, '.agents', 'mcp_config.json');
  await mkdir(path.dirname(mcpConfigPath), { recursive: true });
  let mcpConfig = { mcpServers: {} };
  try {
    const existing = JSON.parse(await readFile(mcpConfigPath, 'utf8'));
    if (existing && typeof existing === 'object') mcpConfig = existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  mcpConfig.mcpServers = {
    ...(mcpConfig.mcpServers && typeof mcpConfig.mcpServers === 'object' ? mcpConfig.mcpServers : {}),
    'colab-mcp': {
      command: colabMcpBinary,
      args: [],
      timeout: 30000,
    },
  };
  await writePrivate(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n');
  console.log(`Updated MCP config: ${mcpConfigPath} -> ${colabMcpBinary}`);

  if (includeAntigravity) {
    console.log('Preparing persistent Antigravity Python virtualenv...');
    const agEnv = await ensureAntigravityPythonEnv(stateDir);
    console.log(`${agEnv.created ? 'Created' : 'Reused'} Antigravity venv: ${agEnv.venvDir}`);
  }
}

console.log('Setup complete. Extension folder: ' + path.join(root, 'extension'));
console.log(process.platform === 'win32' ? 'Start the local bridge with npm.cmd start (or double-click Start Codex Sidebar.cmd).' : 'Start the local bridge with npm start.');
