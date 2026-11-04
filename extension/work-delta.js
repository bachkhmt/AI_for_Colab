export function applyWorkDelta(current, event) {
  if (!current || current.id !== event.groupId) return { needsSnapshot: true };
  if (event.revision <= current.revision) return { ignored: true };
  if (event.baseRevision !== current.revision || !Array.isArray(event.upsert) || event.upsert.length > 100) return { needsSnapshot: true };
  const entries = new Map(current.entries.map(entry => [entry.id, entry]));
  for (const id of event.remove || []) entries.delete(id);
  for (const entry of event.upsert) entries.set(entry.id, entry);
  const order = event.order || [...entries.keys()];
  if (order.length > 100 || new Set(order).size !== order.length || order.some(id => !entries.has(id))) return { needsSnapshot: true };
  return { message: { ...current, ...event.group, entries: order.map(id => entries.get(id)) } };
}
