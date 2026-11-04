export function encodeWork(event, streams) {
  const message = event.message;
  const previous = streams.get(message.id);
  const fingerprints = new Map(message.entries.map(entry => [entry.id, entry.revision ?? JSON.stringify(entry)]));
  streams.delete(message.id);
  streams.set(message.id, { revision: message.revision, fingerprints, order: message.entries.map(entry => entry.id) });
  if (streams.size > 16) streams.delete(streams.keys().next().value);
  if (!previous || message.revision <= previous.revision) return event;
  const { entries, ...group } = message;
  const order = entries.map(entry => entry.id);
  return { key: event.key, threadId: event.threadId, type: 'workDelta', groupId: message.id,
    chatId: event.chatId, chatGeneration: event.chatGeneration,
    baseRevision: previous.revision, revision: message.revision, group,
    upsert: entries.filter(entry => fingerprints.get(entry.id) !== previous.fingerprints.get(entry.id)),
    remove: previous.order.filter(id => !fingerprints.has(id)),
    ...(order.length !== previous.order.length || order.some((id, index) => id !== previous.order[index]) ? { order } : {}) };
}

export function sendBounded(socket, serialized, maxBytes = 8 * 1024 * 1024) {
  if (socket.readyState !== 1) return false;
  if (socket.bufferedAmount + Buffer.byteLength(serialized) > maxBytes) {
    socket.close(1013, 'Client queue full. Reconnect to refresh state.');
    return false;
  }
  socket.send(serialized);
  return true;
}
