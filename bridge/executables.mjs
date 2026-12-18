import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Finder-launched Chrome does not inherit a terminal's shell configuration.
// Add fixed local locations without running a login shell or sourcing profiles.
export function macosEnvironment({ env = process.env, home = homedir(), nodePath = process.execPath } = {}) {
  const directories = [
    ...(env.PATH || '').split(':').filter(directory => path.isAbsolute(directory)),
    path.dirname(nodePath), path.join(home, '.local/bin'), path.join(home, '.cargo/bin'),
    path.join(home, '.opencode/bin'), path.join(home, '.npm-global/bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ];
  return { ...env, PATH: [...new Set(directories)].join(':') };
}

export async function resolveMacExecutable(name, options = {}) {
  const env = macosEnvironment(options);
  for (const directory of env.PATH.split(':')) {
    const file = path.join(directory, name);
    try { await access(file, constants.X_OK); if ((await stat(file)).isFile()) return file; }
    catch { /* Continue to the next executable location. */ }
  }
  return name;
}
