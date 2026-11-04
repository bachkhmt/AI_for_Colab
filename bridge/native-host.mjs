import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { NativeLauncher } from './native-launcher.mjs';
import { encodeNativeMessage, readNativeMessage, validateNativeOrigin, validateNativeRequest } from './native-protocol.mjs';

// Chrome invokes this fixed file through the locally installed wrapper. No wire
// request may select an executable, arguments, environment, or project directory.
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  const manifest = JSON.parse(await readFile(path.join(root, '.state/native-host.json'), 'utf8'));
  validateNativeOrigin(process.argv[2], manifest.allowed_origins);
  const action = validateNativeRequest(await readNativeMessage(process.stdin));
  const result = await new NativeLauncher(root).execute(action);
  process.stdout.end(encodeNativeMessage({ ok: true, ...result }));
} catch (error) {
  process.stdout.end(encodeNativeMessage({ ok: false, error: error.message }));
  process.exitCode = 1;
} finally { process.stdin.pause(); }
