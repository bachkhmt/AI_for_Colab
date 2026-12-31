import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { COLAB_PACKAGE, colabEnvSpec, colabWorkerArguments } from '../bridge/runtime.mjs';
import { buildUvPipInstallArgs, buildUvVenvArgs } from '../bridge/python-env.mjs';

test('ColabWorker runs bridge/colab_worker.py directly with Python, not uvx', () => {
  const args = colabWorkerArguments('/root');
  assert.deepEqual(args, [path.join('/root', 'bridge/colab_worker.py')]);
});

test('macOS pins the Colab venv resolution so new releases do not rebuild native libraries', () => {
  const armSpec = colabEnvSpec({ platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(armSpec.packages, [COLAB_PACKAGE]);
  assert.match(armSpec.excludeNewer, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(armSpec.constraints.includes('cffi!=2.1.1'));
  assert.ok(armSpec.constraints.includes('pydantic-core!=2.50.5'));

  const pipArgs = buildUvPipInstallArgs('/state/venv-colab/bin/python', armSpec);
  assert.ok(pipArgs.includes('--no-cache'));
  assert.ok(pipArgs.includes('--exclude-newer'));
  assert.ok(pipArgs.includes(COLAB_PACKAGE));
  assert.ok(pipArgs.includes('cffi!=2.1.1'));

  const x64Spec = colabEnvSpec({ platform: 'darwin', arch: 'x64' });
  assert.match(x64Spec.excludeNewer, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(x64Spec.constraints, []);
});

test('other platforms install pinned COLAB_PACKAGE without macOS constraints', () => {
  const winSpec = colabEnvSpec({ platform: 'win32', arch: 'x64' });
  assert.deepEqual(winSpec.packages, [COLAB_PACKAGE]);
  assert.deepEqual(winSpec.constraints, []);
  assert.match(winSpec.excludeNewer, /^\d{4}-\d{2}-\d{2}T/, 'dependencies are fixed on every platform');
  assert.deepEqual(
    buildUvVenvArgs('C:\\state\\venv-colab'),
    ['venv', '--clear', '--no-cache', '--no-progress', 'C:\\state\\venv-colab'],
  );
  assert.deepEqual(
    buildUvPipInstallArgs('C:\\state\\venv-colab\\Scripts\\python.exe', winSpec),
    ['pip', 'install', '--python', 'C:\\state\\venv-colab\\Scripts\\python.exe', '--no-cache', '--no-progress', '--exclude-newer', winSpec.excludeNewer, COLAB_PACKAGE],
  );
});
