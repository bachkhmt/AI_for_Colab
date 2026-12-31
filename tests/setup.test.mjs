import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { protectInstallation } from '../bridge/private-files.mjs';
import { SPEC_MARKER_FILE, colabEnvSpec, normalizeSpec, venvPythonPath } from '../bridge/python-env.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const mode = async file => ((await stat(file)).mode & 0o777).toString(8);

// setup.mjs writes next to itself, so it only ever runs in a copy.
test('setup closes the pairing key and state to other accounts, also when the files already exist', async t => {
  const copy = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sidebar-setup-')));
  t.after(() => rm(copy, { recursive: true, force: true }));
  await cp(path.join(root, 'bridge'), path.join(copy, 'bridge'), { recursive: true });
  await mkdir(path.join(copy, 'scripts'));
  await cp(path.join(root, 'scripts/setup.mjs'), path.join(copy, 'scripts/setup.mjs'));
  const state = path.join(copy, '.state'), venv = path.join(state, 'venv-colab');
  const config = path.join(state, 'config.json'), pairing = path.join(copy, 'extension/local-config.js'), mcp = path.join(copy, '.agents/mcp_config.json');
  for (const directory of [path.dirname(pairing), path.dirname(mcp), path.dirname(venvPythonPath(venv))]) await mkdir(directory, { recursive: true });
  const token = 'fixture-pairing-key';
  await writeFile(config, JSON.stringify({ port: 8766, token }));
  await writeFile(pairing, 'old');
  await writeFile(mcp, JSON.stringify({ mcpServers: { other: { command: 'kept' } } }));
  // A ready environment, so that nothing is downloaded.
  await writeFile(venvPythonPath(venv), '#!/bin/sh\n', { mode: 0o755 });
  await writeFile(path.join(venv, SPEC_MARKER_FILE), JSON.stringify(normalizeSpec(colabEnvSpec(), { venvDir: venv })));
  if (!windows) { await chmod(state, 0o755); for (const file of [config, pairing, mcp]) await chmod(file, 0o644); }

  const env = { ...process.env, UV_BINARY: path.join(copy, 'must-not-run') };
  delete env.COLAB_CODEX_STATE_DIR; delete env.COLAB_CODEX_SKIP_VENV;
  await promisify(execFile)(process.execPath, [path.join(copy, 'scripts/setup.mjs')], { env });

  assert.match(await readFile(pairing, 'utf8'), new RegExp(token), 'the pairing key is kept');
  const servers = JSON.parse(await readFile(mcp, 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(servers), ['other', 'colab-mcp']);
  if (windows) return;
  assert.equal(await mode(state), '700');
  for (const file of [config, pairing, mcp]) assert.equal(await mode(file), '600', file);
});

test('the bridge closes files of an installation made before setup did', { skip: windows }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sidebar-private-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateDir = path.join(directory, '.state'), pairing = path.join(directory, 'extension/local-config.js');
  await mkdir(stateDir); await mkdir(path.dirname(pairing));
  await writeFile(pairing, 'key'); await chmod(pairing, 0o644); await chmod(stateDir, 0o755);
  // config.json and .agents are absent, which must not be an error.
  assert.deepEqual(await protectInstallation(directory, stateDir), []);
  assert.deepEqual([await mode(pairing), await mode(stateDir)], ['600', '700']);
});
