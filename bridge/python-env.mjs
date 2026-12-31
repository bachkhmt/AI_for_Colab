import { spawn, execFile } from 'node:child_process';
import { access, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireProcessLock } from './process-lock.mjs';
import { resolveMacExecutable } from './executables.mjs';

export const COLAB_PACKAGE = 'git+https://github.com/googlecolab/colab-mcp@b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1';
// These native wheels failed to load on macOS arm64 with Python 3.14.
export const COLAB_MAC_ARM_CONSTRAINTS = [
  'pydantic-core!=2.50.5',
  'charset-normalizer!=3.5.3',
  'pyyaml!=6.0.4',
  'cffi!=2.1.1',
];
// Later releases, also of indirect dependencies, are ignored until this date is raised. They run with
// the user's notebook and API key. On macOS, Gatekeeper also re-checks every new native library.
export const PACKAGES_EXCLUDE_NEWER = '2026-12-18T00:00:00Z';
export const ANTIGRAVITY_PACKAGE = 'google-antigravity==0.1.24';
// Without a request, uv venv takes the first Python it finds, which on a Mac can be Apple's 3.9.
// colab-mcp needs 3.13+, and its pinned resolution predates 3.15. uv downloads one if none fits.
export const COLAB_PYTHON_REQUEST = '>=3.13,<3.15';
export const ANTIGRAVITY_PYTHON_REQUEST = '>=3.10';
export const SPEC_MARKER_FILE = '.installed-spec.json';
export const SPEC_SCHEMA_VERSION = 1;

const inFlight = new Map();

export function venvPythonPath(venvDir, platform = process.platform) {
  return platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
}

export function venvExecutablePath(venvDir, name, platform = process.platform) {
  return platform === 'win32'
    ? path.join(venvDir, 'Scripts', name.endsWith('.exe') ? name : `${name}.exe`)
    : path.join(venvDir, 'bin', name);
}

export function colabEnvSpec({ platform = process.platform, arch = process.arch } = {}) {
  return {
    name: 'colab',
    packages: [COLAB_PACKAGE],
    python: COLAB_PYTHON_REQUEST,
    constraints: platform === 'darwin' && arch === 'arm64' ? [...COLAB_MAC_ARM_CONSTRAINTS] : [],
    excludeNewer: PACKAGES_EXCLUDE_NEWER,
    platform,
    arch,
  };
}

export function antigravityEnvSpec({ platform = process.platform, arch = process.arch } = {}) {
  return {
    name: 'antigravity',
    packages: [ANTIGRAVITY_PACKAGE],
    python: ANTIGRAVITY_PYTHON_REQUEST,
    constraints: [],
    excludeNewer: PACKAGES_EXCLUDE_NEWER,
    platform,
    arch,
  };
}

export function buildUvVenvArgs(venvDir, { python = null, noCache = true } = {}) {
  return [
    'venv',
    '--clear',
    ...(noCache ? ['--no-cache'] : []),
    '--no-progress',
    ...(python ? ['--python', python] : []),
    venvDir,
  ];
}

export function buildUvPipInstallArgs(pythonPath, spec, { noCache = true } = {}) {
  return [
    'pip',
    'install',
    '--python',
    pythonPath,
    ...(noCache ? ['--no-cache'] : []),
    '--no-progress',
    ...(spec.excludeNewer ? ['--exclude-newer', spec.excludeNewer] : []),
    ...spec.packages,
    ...(spec.constraints || []),
  ];
}

export function normalizeSpec(spec, { platform = process.platform, arch = process.arch, venvDir = null } = {}) {
  return {
    schemaVersion: SPEC_SCHEMA_VERSION,
    name: spec.name || 'python',
    packages: [...(spec.packages || [])],
    constraints: [...(spec.constraints || [])],
    excludeNewer: spec.excludeNewer ?? null,
    python: spec.python ?? null,
    platform: spec.platform ?? platform,
    arch: spec.arch ?? arch,
    ...(venvDir ? { venvDir: path.resolve(venvDir) } : {}),
  };
}

export function specMatches(installed, expected) {
  if (!installed || typeof installed !== 'object') return false;
  if (installed.schemaVersion !== expected.schemaVersion) return false;
  if (installed.platform !== expected.platform || installed.arch !== expected.arch) return false;
  if ((installed.excludeNewer ?? null) !== (expected.excludeNewer ?? null)) return false;
  if ((installed.python ?? null) !== (expected.python ?? null)) return false;
  if (expected.venvDir && installed.venvDir !== expected.venvDir) return false;
  const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]);
  return sameList(installed.packages, expected.packages) && sameList(installed.constraints || [], expected.constraints || []);
}

async function isExecutableFile(file, platform = process.platform) {
  try {
    const info = await stat(file);
    if (!info.isFile()) return false;
    if (platform !== 'win32') await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findUvExecutable({ env = process.env, platform = process.platform } = {}) {
  if (env.UV_BINARY) return env.UV_BINARY;
  // Backwards compatibility: if an older setup pinned UVX_BINARY, prefer sibling uv in the same directory.
  if (env.UVX_BINARY) {
    const sibling = path.join(path.dirname(env.UVX_BINARY), platform === 'win32' ? 'uv.exe' : 'uv');
    if (await isExecutableFile(sibling, platform)) return sibling;
  }
  if (platform === 'darwin') return resolveMacExecutable('uv', { env });
  if (platform === 'win32') {
    const candidates = await new Promise(resolve =>
      execFile('where.exe', ['uv'], { windowsHide: true }, (error, stdout) =>
        resolve(error ? [] : stdout.trim().split(/\r?\n/).filter(Boolean))));
    const executable = candidates.find(item => /\.exe$/i.test(item));
    if (executable) return executable;
    const local = env.LOCALAPPDATA || path.join(homedir(), 'AppData/Local');
    const pythonRoot = path.join(local, 'Programs/Python');
    const subdirectories = await readdir(pythonRoot, { withFileTypes: true }).catch(() => []);
    const paths = [
      ...subdirectories.filter(item => item.isDirectory()).map(item => path.join(pythonRoot, item.name, 'Scripts/uv.exe')),
      path.join(homedir(), '.local/bin/uv.exe'),
      path.join(homedir(), '.cargo/bin/uv.exe'),
    ];
    const found = (await Promise.all(paths.map(async file => ({ file, time: (await stat(file).catch(() => null))?.mtimeMs })))).filter(item => item.time);
    if (found.length) return found.sort((a, b) => b.time - a.time)[0].file;
  }
  return 'uv';
}

function defaultRunCommand(command, args, { env, timeoutMs = 300_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-4000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Command timed out: ${command} ${args.join(' ')}`));
    }, timeoutMs);
    child.once('error', error => {
      clearTimeout(timer);
      if (error.code === 'ENOENT') {
        reject(new Error(`Chưa tìm thấy uv (${command}). Cài uv (https://docs.astral.sh/uv/) hoặc đặt UV_BINARY rồi thử lại.`));
      } else reject(error);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(command)} exited with code ${code}: ${(stderr || stdout).trim().slice(-1800)}`));
    });
  });
}

async function defaultReadPythonVersion(pythonPath, env) {
  try {
    const { stdout } = await defaultRunCommand(pythonPath, ['-c', 'import sys; print(sys.version.split()[0])'], { env, timeoutMs: 15_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function isReadyEnv(venvDir, expectedSpec, platform) {
  const pythonPath = venvPythonPath(venvDir, platform);
  if (!await isExecutableFile(pythonPath, platform)) return null;
  try {
    const installed = JSON.parse(await readFile(path.join(venvDir, SPEC_MARKER_FILE), 'utf8'));
    if (specMatches(installed, expectedSpec)) return { pythonPath, venvDir, spec: installed, created: false };
  } catch {
    return null;
  }
  return null;
}

async function waitForFileLock(lockFile, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const lock = await acquireProcessLock(lockFile);
    if (lock) return lock;
    if (Date.now() >= deadline) throw new Error(`Quá thời gian chờ khóa tạo môi trường Python: ${lockFile}`);
    await delay(150);
  }
}

export async function ensurePythonEnv({
  venvDir,
  stateDir = path.dirname(venvDir),
  spec,
  uvBinary,
  findUv = findUvExecutable,
  runCommand = defaultRunCommand,
  readPythonVersion = defaultReadPythonVersion,
  noCache = true,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  lockTimeoutMs = 300_000,
  installTimeoutMs = 300_000,
} = {}) {
  if (!venvDir) throw new Error('venvDir is required');
  const resolvedVenvDir = path.resolve(venvDir);
  const expectedSpec = normalizeSpec(spec, { platform, arch, venvDir: resolvedVenvDir });

  // Fast path: persistent venv already exists and matches spec -> no uv/uvx call.
  const ready = await isReadyEnv(resolvedVenvDir, expectedSpec, platform);
  if (ready) return ready;

  // Deduplicate concurrent provisioning in the same process.
  const inflightKey = `${resolvedVenvDir}\0${JSON.stringify(expectedSpec)}`;
  if (inFlight.has(inflightKey)) return inFlight.get(inflightKey);

  const task = (async () => {
    await mkdir(path.dirname(resolvedVenvDir), { recursive: true });
    const lockFile = `${resolvedVenvDir}.lock`;
    const lock = await waitForFileLock(lockFile, lockTimeoutMs);
    try {
      // Re-check after acquiring the cross-process lock in case another process finished installing.
      const rechecked = await isReadyEnv(resolvedVenvDir, expectedSpec, platform);
      if (rechecked) return rechecked;

      const markerPath = path.join(resolvedVenvDir, SPEC_MARKER_FILE);
      await unlink(markerPath).catch(error => { if (error.code !== 'ENOENT') throw error; });

      const uv = uvBinary || await findUv({ env, platform });
      const localCacheDir = path.join(stateDir, platform === 'darwin' ? 'uv-cache-macos' : 'uv-cache');
      const uvEnv = {
        ...env,
        // Isolate uv cache completely away from global OS cache (e.g. C:\Users\...\AppData\Local\uv\cache).
        UV_CACHE_DIR: localCacheDir,
        PYTHONUTF8: '1',
      };
      if (noCache) uvEnv.UV_NO_CACHE = '1';

      const pythonPath = venvPythonPath(resolvedVenvDir, platform);
      await runCommand(uv, buildUvVenvArgs(resolvedVenvDir, { python: expectedSpec.python, noCache }), { env: uvEnv, timeoutMs: installTimeoutMs });
      if (expectedSpec.packages.length > 0) {
        await runCommand(uv, buildUvPipInstallArgs(pythonPath, expectedSpec, { noCache }), { env: uvEnv, timeoutMs: installTimeoutMs });
      }
      if (!await isExecutableFile(pythonPath, platform)) {
        throw new Error(`Không tìm thấy Python trong môi trường vừa tạo: ${pythonPath}`);
      }

      const pythonVersion = await readPythonVersion(pythonPath, uvEnv);
      const record = { ...expectedSpec, pythonVersion, installedAt: new Date().toISOString() };
      const tempMarker = `${markerPath}.${process.pid}.tmp`;
      await writeFile(tempMarker, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
      await rename(tempMarker, markerPath);

      return { pythonPath, venvDir: resolvedVenvDir, spec: record, created: true };
    } finally {
      await lock.release();
    }
  })();

  inFlight.set(inflightKey, task);
  try { return await task; }
  finally { if (inFlight.get(inflightKey) === task) inFlight.delete(inflightKey); }
}

export function ensureColabPythonEnv(stateDir, options = {}) {
  const { platform = process.platform, arch = process.arch } = options;
  return ensurePythonEnv({
    venvDir: path.join(stateDir, 'venv-colab'),
    stateDir,
    spec: colabEnvSpec({ platform, arch }),
    ...options,
  });
}

export function ensureAntigravityPythonEnv(stateDir, options = {}) {
  const { platform = process.platform, arch = process.arch } = options;
  return ensurePythonEnv({
    venvDir: path.join(stateDir, 'venv-antigravity'),
    stateDir,
    spec: antigravityEnvSpec({ platform, arch }),
    ...options,
  });
}
