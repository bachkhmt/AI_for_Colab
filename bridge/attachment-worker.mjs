import { parentPort } from 'node:worker_threads';
import { attachmentInput } from './attachments.mjs';

parentPort.on('message', async ({ id, files }) => {
  try {
    const result = await attachmentInput(files.map(file => ({ ...file,
      bytes: Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength) })));
    parentPort.postMessage({ id, result });
  } catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
