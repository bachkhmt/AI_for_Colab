import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireProcessLock } from '../bridge/process-lock.mjs';
import {
  SPEC_MARKER_FILE,
  antigravityEnvSpec,
  colabEnvSpec,
  ensureAntigravityPythonEnv,
  ensureColabPythonEnv,
  ensurePythonEnv,
  findUvExecutable,
  venvExecutablePath,
  venvPythonPath,
} from '../bridge/python-env.mjs';
import { ColabWorker } from '../bridge/runtime.mjs';
import { resolveAntigravityCommand } from '../bridge/antigravity-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function makeTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'colab-python-env-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

async function createFakePython(venvDir, platform = process.platform) {
  const pythonPath = venvPythonPath(venvDir, platform);
  await mkdir(path.dirname(pythonPath), { recursive: true });
  await writeFile(pythonPath, platform === 'win32' ? 'fake-exe' : '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  return pythonPath;
}

test('venv path helpers support both Windows and macOS/Linux layouts', () => {
  assert.equal(venvPythonPath('/state/venv-colab', 'win32'), path.join('/state/venv-colab', 'Scripts', 'python.exe'));
  assert.equal(venvPythonPath('/state/venv-colab', 'darwin'), path.join('/state/venv-colab', 'bin', 'python'));
  assert.equal(venvPythonPath('/state/venv-colab', 'linux'), path.join('/state/venv-colab', 'bin', 'python'));
  assert.equal(venvExecutablePath('/state/venv-colab', 'colab-mcp', 'win32'), path.join('/state/venv-colab', 'Scripts', 'colab-mcp.exe'));
  assert.equal(venvExecutablePath('/state/venv-colab', 'colab-mcp', 'darwin'), path.join('/state/venv-colab', 'bin', 'colab-mcp'));
});

test('env specs ask uv for a Python the packages support, not whatever it finds first', () => {
  // A Mac with only Apple's Python would otherwise get 3.9, which neither package accepts.
  for (const platform of ['darwin', 'win32']) {
    assert.equal(colabEnvSpec({ platform }).python, '>=3.13,<3.15');
    assert.equal(antigravityEnvSpec({ platform }).python, '>=3.10');
  }
});

test('ensurePythonEnv provisions once with isolated uv cache, writes marker, and reuses without invoking uv', async t => {
  const stateDir = await makeTempDir(t);
  const venvDir = path.join(stateDir, 'venv-colab');
  const calls = [];
  const runCommand = async (command, args, { env }) => {
    calls.push({ command, args, env });
    if (args[0] === 'venv') await createFakePython(venvDir);
    return { stdout: '', stderr: '' };
  };

  const first = await ensureColabPythonEnv(stateDir, {
    uvBinary: '/fake/uv',
    runCommand,
    readPythonVersion: async () => '3.12.9',
    env: { UV_CACHE_DIR: 'C:\\Users\\Example\\AppData\\Local\\uv\\cache' },
  });

  assert.equal(first.created, true);
  assert.equal(first.pythonPath, venvPythonPath(venvDir));
  assert.equal(calls.length, 2, 'runs uv venv and uv pip install');
  assert.equal(calls[0].command, '/fake/uv');
  assert.equal(calls[0].args[0], 'venv');
  assert.ok(calls[0].args.includes('--no-cache'));
  assert.equal(calls[0].args[calls[0].args.indexOf('--python') + 1], '>=3.13,<3.15');
  assert.equal(calls[1].args[0], 'pip');
  assert.equal(calls[1].args[1], 'install');
  assert.ok(calls[1].args.includes('--no-cache'));
  // Must isolate UV_CACHE_DIR inside stateDir and never write to the global OS cache.
  assert.ok(calls[0].env.UV_CACHE_DIR.startsWith(stateDir));
  assert.ok(calls[1].env.UV_CACHE_DIR.startsWith(stateDir));
  assert.equal(calls[0].env.UV_NO_CACHE, '1');

  const marker = JSON.parse(await readFile(path.join(venvDir, SPEC_MARKER_FILE), 'utf8'));
  assert.equal(marker.pythonVersion, '3.12.9');
  assert.deepEqual(marker.packages, colabEnvSpec().packages);

  // Second call hits fast path with zero uv invocations.
  const second = await ensureColabPythonEnv(stateDir, {
    uvBinary: '/fake/uv',
    runCommand: async () => { throw new Error('Must not invoke uv on matching spec'); },
    readPythonVersion: async () => { throw new Error('Must not spawn python on fast path'); },
  });
  assert.equal(second.created, false);
  assert.equal(second.pythonPath, first.pythonPath);
});

test('ensurePythonEnv rebuilds when spec changes and leaves no marker on install failure', async t => {
  const stateDir = await makeTempDir(t);
  const venvDir = path.join(stateDir, 'venv-antigravity');
  let installs = 0;

  // Failing pip install must not leave a valid marker behind.
  await assert.rejects(ensureAntigravityPythonEnv(stateDir, {
    uvBinary: '/fake/uv',
    runCommand: async (_cmd, args) => {
      if (args[0] === 'venv') { await createFakePython(venvDir); return { stdout: '', stderr: '' }; }
      throw new Error('network failed');
    },
    readPythonVersion: async () => '3.12.9',
  }), /network failed/);

  await assert.rejects(readFile(path.join(venvDir, SPEC_MARKER_FILE), 'utf8'), { code: 'ENOENT' });

  // Retry succeeds.
  const created = await ensureAntigravityPythonEnv(stateDir, {
    uvBinary: '/fake/uv',
    runCommand: async (_cmd, args) => {
      if (args[0] === 'venv') await createFakePython(venvDir);
      if (args[0] === 'pip') installs++;
      return { stdout: '', stderr: '' };
    },
    readPythonVersion: async () => '3.12.9',
  });
  assert.equal(created.created, true);
  assert.equal(installs, 1);

  // Spec change triggers clean rebuild.
  const upgraded = await ensurePythonEnv({
    venvDir,
    stateDir,
    spec: { ...antigravityEnvSpec(), packages: ['google-antigravity==9.9.9'] },
    uvBinary: '/fake/uv',
    runCommand: async (_cmd, args) => {
      if (args[0] === 'venv') await createFakePython(venvDir);
      if (args[0] === 'pip') installs++;
      return { stdout: '', stderr: '' };
    },
    readPythonVersion: async () => '3.12.9',
  });
  assert.equal(upgraded.created, true);
  assert.equal(installs, 2);
});

test('concurrent in-process and cross-process ensurePythonEnv calls install only once', async t => {
  const stateDir = await makeTempDir(t);
  const venvDir = path.join(stateDir, 'venv-concurrent');
  let venvRuns = 0;

  const runCommand = async (_cmd, args) => {
    if (args[0] === 'venv') {
      venvRuns++;
      await new Promise(resolve => setTimeout(resolve, 60));
      await createFakePython(venvDir);
    }
    return { stdout: '', stderr: '' };
  };

  const results = await Promise.all([
    ensurePythonEnv({ venvDir, stateDir, spec: colabEnvSpec(), uvBinary: '/fake/uv', runCommand, readPythonVersion: async () => '3.12.9' }),
    ensurePythonEnv({ venvDir, stateDir, spec: colabEnvSpec(), uvBinary: '/fake/uv', runCommand, readPythonVersion: async () => '3.12.9' }),
    ensurePythonEnv({ venvDir, stateDir, spec: colabEnvSpec(), uvBinary: '/fake/uv', runCommand, readPythonVersion: async () => '3.12.9' }),
  ]);
  assert.equal(venvRuns, 1);
  assert.equal(new Set(results.map(item => item.pythonPath)).size, 1);

  // Cross-process lock simulation: holder finishes installing while waiter is blocked on lock.
  const venvDir2 = path.join(stateDir, 'venv-crossproc');
  const lock = await acquireProcessLock(`${venvDir2}.lock`);
  assert.ok(lock);
  let waiterInvokedUv = false;
  const waiter = ensurePythonEnv({
    venvDir: venvDir2,
    stateDir,
    spec: colabEnvSpec(),
    uvBinary: '/fake/uv',
    runCommand: async () => { waiterInvokedUv = true; return { stdout: '', stderr: '' }; },
    readPythonVersion: async () => '3.12.9',
  });
  await new Promise(resolve => setTimeout(resolve, 80));
  await createFakePython(venvDir2);
  await writeFile(path.join(venvDir2, SPEC_MARKER_FILE), JSON.stringify({
    schemaVersion: 1,
    name: 'colab',
    ...colabEnvSpec(),
    venvDir: path.resolve(venvDir2),
    pythonVersion: '3.12.9',
  }));
  await lock.release();

  const waiterResult = await waiter;
  assert.equal(waiterInvokedUv, false, 'waiter re-checks marker after acquiring lock');
  assert.equal(waiterResult.created, false);
});

test('moving or renaming a venv directory triggers a clean rebuild instead of reusing stale launcher paths', async t => {
  const stateDir = await makeTempDir(t);
  const movedVenvDir = path.join(stateDir, 'venv-moved');
  await createFakePython(movedVenvDir);
  await writeFile(path.join(movedVenvDir, SPEC_MARKER_FILE), JSON.stringify({
    schemaVersion: 1,
    name: 'colab',
    ...colabEnvSpec(),
    venvDir: path.join(stateDir, 'old-location-venv'),
    pythonVersion: '3.12.9',
  }));

  let rebuilt = false;
  const result = await ensurePythonEnv({
    venvDir: movedVenvDir,
    stateDir,
    spec: colabEnvSpec(),
    uvBinary: '/fake/uv',
    runCommand: async (_cmd, args) => {
      if (args[0] === 'venv') { rebuilt = true; await createFakePython(movedVenvDir); }
      return { stdout: '', stderr: '' };
    },
    readPythonVersion: async () => '3.12.9',
  });
  assert.equal(rebuilt, true);
  assert.equal(result.created, true);
  const marker = JSON.parse(await readFile(path.join(movedVenvDir, SPEC_MARKER_FILE), 'utf8'));
  assert.equal(marker.venvDir, path.resolve(movedVenvDir));
});

test('findUvExecutable honors UV_BINARY, sibling uv next to UVX_BINARY, and macOS PATH lookup', async t => {
  const dir = await makeTempDir(t);
  assert.equal(await findUvExecutable({ env: { UV_BINARY: '/custom/uv' }, platform: 'win32' }), '/custom/uv');

  const uvFile = path.join(dir, process.platform === 'win32' ? 'uv.exe' : 'uv');
  const uvxFile = path.join(dir, process.platform === 'win32' ? 'uvx.exe' : 'uvx');
  await writeFile(uvFile, process.platform === 'win32' ? 'fake' : '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  assert.equal(await findUvExecutable({ env: { UVX_BINARY: uvxFile }, platform: process.platform }), uvFile);

  if (process.platform !== 'win32') {
    assert.equal(await findUvExecutable({ env: { PATH: `${dir}:/usr/bin:/bin` }, platform: 'darwin' }), uvFile);
  }
});

test('missing uv binary reports clear installation guidance and leaves no marker', async t => {
  const stateDir = await makeTempDir(t);
  const venvDir = path.join(stateDir, 'venv-missing-uv');
  await assert.rejects(
    ensurePythonEnv({
      venvDir,
      stateDir,
      spec: colabEnvSpec(),
      uvBinary: path.join(stateDir, 'definitely-missing-uv-binary'),
    }),
    /Chưa tìm thấy uv.*UV_BINARY/,
  );
  await assert.rejects(readFile(path.join(venvDir, SPEC_MARKER_FILE), 'utf8'), { code: 'ENOENT' });
});

test('ColabWorker supports command override and COLAB_PYTHON_BINARY env override without uvx', async () => {
  const worker = new ColabWorker(root, {
    command: async () => ({ command: process.execPath, args: [path.join(root, 'tests/helpers/fake-uvx.mjs')] }),
  });
  try {
    await worker.start();
    const { tools } = await worker.request('tools/list');
    assert.deepEqual(tools, [{ name: 'get_cells' }]);
  } finally {
    worker.close();
  }

  const prevPython = process.env.COLAB_PYTHON_BINARY;
  const prevScript = process.env.COLAB_WORKER_SCRIPT;
  process.env.COLAB_PYTHON_BINARY = process.execPath;
  process.env.COLAB_WORKER_SCRIPT = path.join(root, 'tests/helpers/fake-uvx.mjs');
  const envWorker = new ColabWorker(root);
  try {
    await envWorker.start();
    const { tools } = await envWorker.request('tools/list');
    assert.deepEqual(tools, [{ name: 'get_cells' }]);
  } finally {
    envWorker.close();
    if (prevPython === undefined) delete process.env.COLAB_PYTHON_BINARY; else process.env.COLAB_PYTHON_BINARY = prevPython;
    if (prevScript === undefined) delete process.env.COLAB_WORKER_SCRIPT; else process.env.COLAB_WORKER_SCRIPT = prevScript;
  }
});

test('resolveAntigravityCommand reuses pre-provisioned venv-antigravity without invoking uv', async t => {
  const stateDir = await makeTempDir(t);
  const venvDir = path.join(stateDir, 'venv-antigravity');
  const pythonPath = await createFakePython(venvDir);
  await writeFile(path.join(venvDir, SPEC_MARKER_FILE), JSON.stringify({
    schemaVersion: 1,
    name: 'antigravity',
    ...antigravityEnvSpec(),
    venvDir: path.resolve(venvDir),
    pythonVersion: '3.13.12',
  }));
  const resolved = await resolveAntigravityCommand(stateDir, { env: { UV_BINARY: '/must-not-be-called/uv' } });
  assert.equal(resolved.command, pythonPath);
  assert.equal(resolved.args.length, 1);
  assert.match(resolved.args[0], /antigravity_worker\.py$/);
});

test('the Antigravity SDK and its dependencies are pinned on every platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const spec = antigravityEnvSpec({ platform });
    assert.match(spec.packages[0], /^google-antigravity==\d+\.\d+\.\d+$/, platform);
    assert.match(spec.excludeNewer, /^\d{4}-\d{2}-\d{2}T/, platform);
  }
});
