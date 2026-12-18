import test from 'node:test';
import assert from 'node:assert/strict';
import { COLAB_PACKAGE, colabWorkerArguments } from '../bridge/runtime.mjs';

test('macOS pins the Colab worker resolution so new releases do not rebuild native libraries', () => {
  const args = colabWorkerArguments('/root', { platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(args.slice(0, 2), ['--from', COLAB_PACKAGE]);
  const pin = args.indexOf('--exclude-newer');
  assert.ok(pin > 0 && /^\d{4}-\d{2}-\d{2}T/.test(args[pin + 1]));
  assert.ok(args.includes('cffi!=2.1.1'));
  assert.deepEqual(args.slice(-2), ['python', '/root/bridge/colab_worker.py']);
  assert.ok(colabWorkerArguments('/root', { platform: 'darwin', arch: 'x64' }).includes('--exclude-newer'));
});

test('other platforms keep the original worker command', () => {
  assert.deepEqual(colabWorkerArguments('/root', { platform: 'win32', arch: 'x64' }),
    ['--from', COLAB_PACKAGE, 'python', '/root/bridge/colab_worker.py']);
});
