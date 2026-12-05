// Minimal IndexedDB wrapper: stores outbox (pending offline operations), permits cache, and the encrypted vault blob.
const DB = 'mrs-offline', VER = 1;
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['outbox', 'kv']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: s === 'outbox' ? 'clientUuid' : 'k' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
const tx = async (store, mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); }); };
export const outbox = {
  put: (item) => tx('outbox', 'readwrite', (s) => s.put(item)),
  all: () => tx('outbox', 'readonly', (s) => s.getAll()),
  del: (id) => tx('outbox', 'readwrite', (s) => s.delete(id)),
};
export const kv = {
  get: async (k) => (await tx('kv', 'readonly', (s) => s.get(k)))?.v,
  set: (k, v) => tx('kv', 'readwrite', (s) => s.put({ k, v })),
  del: (k) => tx('kv', 'readwrite', (s) => s.delete(k)),
};
