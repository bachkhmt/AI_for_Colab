import { SessionStore } from '../../bridge/session-store.mjs';

export async function readStored(directory) {
  const store = new SessionStore(directory);
  const index = await store.load();
  return Promise.all(index.map(item => store.read(item.key)));
}
