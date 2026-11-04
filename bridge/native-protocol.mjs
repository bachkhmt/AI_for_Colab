const MAX_MESSAGE = 64 * 1024;

export function encodeNativeMessage(message) {
  const data = Buffer.from(JSON.stringify(message));
  const size = Buffer.alloc(4); size.writeUInt32LE(data.length);
  return Buffer.concat([size, data]);
}
export function readNativeMessage(stream, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => finish(new Error('Native message timeout')), timeoutMs);
    const finish = (error, value) => {
      clearTimeout(timer); stream.off('data', data); stream.off('end', end); stream.off('error', failure); stream.pause();
      if (error) reject(error); else resolve(value);
    };
    const data = chunk => {
      if (buffer.length + chunk.length > MAX_MESSAGE + 4) return finish(new Error('Native message too large'));
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;
      const size = buffer.readUInt32LE();
      if (!size || size > MAX_MESSAGE) return finish(new Error('Invalid native message size'));
      if (buffer.length < size + 4) return;
      try { finish(null, JSON.parse(buffer.subarray(4, size + 4).toString('utf8'))); }
      catch { finish(new Error('Invalid native message JSON')); }
    };
    const end = () => finish(new Error('Incomplete native message: input closed'));
    const failure = error => finish(error);
    stream.on('data', data); stream.once('end', end); stream.once('error', failure);
  });
}
export function validateNativeOrigin(origin, allowed) {
  if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin || '') || !allowed.includes(origin)) throw new Error('Forbidden native origin');
}
export function validateNativeRequest(request) {
  if (!request || Array.isArray(request) || Object.keys(request).length !== 1 || !['start', 'stop', 'status'].includes(request.action)) {
    throw new Error('Invalid native request action');
  }
  return request.action;
}
