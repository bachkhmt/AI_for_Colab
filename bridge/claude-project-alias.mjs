import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import path from 'node:path';

const exec = promisify(execFile);
const comparable = directory => process.platform === 'win32' ? directory.normalize('NFC').toLowerCase() : directory.normalize('NFC');
const sameDirectory = (left, right) => comparable(left) === comparable(right);

function defaultDesktopDirectory(env) {
  // A custom CLI config might contain sessions from a separate account/profile.
  if (env.CLAUDE_CONFIG_DIR && !sameDirectory(path.resolve(env.CLAUDE_CONFIG_DIR), path.join(homedir(), '.claude'))) return null;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'Claude');
  if (process.platform === 'win32') return env.APPDATA ? path.join(env.APPDATA, 'Claude') : null;
  return env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, 'Claude') : path.join(homedir(), '.config', 'Claude');
}

async function readMarker(file) {
  let handle;
  try {
    if (!(await lstat(file))?.isFile()) return null;
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = await handle.stat();
    if (!info.isFile() || info.size > 8_192) return null;
    return (await handle.readFile('utf8')).replace(/\r?\n$/, '');
  } catch { return null; }
  finally { await handle?.close(); }
}

async function gitOrigin(config) {
  try {
    const info = await lstat(config);
    if (!info.isFile() || info.size > 256 * 1024) return null;
    // Read only this local Git configuration. No includes, repository discovery,
    // network calls, or shell. Never expose its URL (which may contain credentials).
    const { stdout } = await exec('git', ['config', '--file', config, '--no-includes', '--get', 'remote.origin.url'],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 8192, windowsHide: true });
    return stdout.trim() || null;
  } catch { return null; }
}

async function missing(directory) {
  try { await lstat(directory); return false; }
  catch (error) { return error.code === 'ENOENT'; }
}

// Claude Desktop keeps a Git shadow per old common directory. If a local clone
// was renamed, its mutable remote config and shadow-of marker can still identify
// the former name. An origin is not an inode, so only offer a single, missing
// sibling as a possible old folder and label its chats before the user opens one.
export async function previousClaudeProjectDirectory(directory, { env = process.env, desktopDir = defaultDesktopDirectory(env) } = {}) {
  if (!desktopDir) return null;
  const gitDir = path.join(directory, '.git');
  if (!(await lstat(gitDir).catch(() => null))?.isDirectory()) return null;
  const origin = await gitOrigin(path.join(gitDir, 'config'));
  if (!origin) return null;
  const shadowRoot = path.join(desktopDir, 'git-shadow');
  if (!(await lstat(shadowRoot).catch(() => null))?.isDirectory()) return null;
  const shadows = await readdir(shadowRoot, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const shadow of shadows) {
    if (!shadow.isDirectory() || !/^[0-9a-f]{64}$/.test(shadow.name)) continue;
    const folder = path.join(shadowRoot, shadow.name);
    const oldGitDir = await readMarker(path.join(folder, 'shadow-of'));
    if (!oldGitDir || oldGitDir.includes('\0') || !path.isAbsolute(oldGitDir) ||
        path.resolve(oldGitDir) !== oldGitDir || path.basename(oldGitDir) !== '.git' ||
        createHash('sha256').update(oldGitDir).digest('hex') !== shadow.name) continue;
    const previous = path.dirname(oldGitDir);
    if (sameDirectory(previous, directory) || !sameDirectory(path.dirname(previous), path.dirname(directory)) || !await missing(previous)) continue;
    if (await gitOrigin(path.join(folder, 'config')) !== origin) continue;
    candidates.push(previous);
    if (candidates.length > 1) return null;
  }
  return candidates[0] || null;
}
