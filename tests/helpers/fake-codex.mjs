#!/usr/bin/env node
// Stands in for `codex app-server`: reports the MCP servers of a fake config and logs how it was started.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const { FAKE_CODEX_LOG: log, FAKE_CODEX_CONFIG: config } = process.env;
appendFileSync(log, JSON.stringify(process.argv.slice(2)) + '\n');
if (config === 'broken') { process.stderr.write('config.toml: token = "CONFIG_SENTINEL"\n'); process.exit(1); }
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (config === 'exits on read' && method === 'config/read') process.exit(1);
  const reply = method === 'config/read' && !config ? { error: { code: -32601, message: 'unknown method; token=CONFIG_SENTINEL' } }
    : { result: method === 'config/read' ? JSON.parse(config) : { method, config: params?.config } };
  process.stdout.write(JSON.stringify({ id, ...reply }) + '\n');
}).on('close', () => process.exit(0));
