import { fileURLToPath } from 'node:url';
import { NativeLauncher } from '../bridge/native-launcher.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
try {
  const result = await new NativeLauncher(root).execute('restart');
  console.log('Bridge restarted. Open sidebars reconnect automatically. Instance: ' + result.instanceId);
} catch (error) { console.error(error.message); process.exitCode = 1; }
