import { readFile } from 'node:fs/promises';
import { WebSocket } from 'ws';

const config = JSON.parse(await readFile(new URL('../.state/config.json', import.meta.url), 'utf8'));
const socket = new WebSocket(`ws://127.0.0.1:${config.port}/bridge`);
const timeout = setTimeout(() => { console.error('Bridge did not respond.'); process.exitCode = 1; socket.terminate(); }, 5000);
socket.on('open', () => socket.send(JSON.stringify({ id: 1, method: 'auth', params: { token: config.token } })));
socket.on('message', raw => {
  const message = JSON.parse(raw);
  if (message.error) { console.error(message.error.message); process.exitCode = 1; socket.close(); return; }
  if (message.id === 1 && message.result) socket.send(JSON.stringify({ id: 2, method: 'shutdown' }));
  if (message.id === 2 && message.result) { console.log('Bridge stopped.'); socket.close(); }
});
socket.on('close', code => { clearTimeout(timeout); if (code === 1008) { console.error('Pairing key rejected.'); process.exitCode = 1; } });
socket.on('error', error => { clearTimeout(timeout); if (error.code === 'ECONNREFUSED') console.log('Bridge is not running.'); else { console.error(error.message); process.exitCode = 1; } });
