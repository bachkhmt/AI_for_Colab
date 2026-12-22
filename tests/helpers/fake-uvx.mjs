#!/usr/bin/env node
// Stands in for uvx and the Python worker: a notebook that connects at once.
import { createInterface } from 'node:readline';
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
emit({ method: 'ready', params: {} });
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  emit({ id, result: method === 'tools/list' ? { tools: [{ name: 'get_cells' }] } : { content: [] } });
}).on('close', () => process.exit(0));
