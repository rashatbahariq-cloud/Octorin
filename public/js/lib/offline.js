// Offline outbox + permit cache. Operations created without a connection are stored in IndexedDB and replayed idempotently
// (clientUuid is the server-side idempotency key), so a retry after a dropped response can never double-post.
import { outbox, kv } from './idb.js';
import { seal, unseal } from './vault.js';
import { verifyPermit } from './sig.js';

export const count = async () => (await outbox.all()).filter((x) => x.state !== 'conflict').length;
export const list = () => outbox.all();
export async function queueFill(item) { await outbox.put({ ...item, state: 'queued', queuedAt: new Date().toISOString() }); }

export async function flush(api) {
  const all = (await outbox.all()).filter((x) => x.state === 'queued');
  let sent = 0, conflicts = 0;
  // Evidence photos captured offline are uploaded first (best effort); the sync record itself carries the SHA-256 that binds them.
  for (const it of all) if (it.photoB64) { try { await api.post('/api/attachments', { data: it.photoB64, mime: it.photoMime || 'image/jpeg' }); await outbox.put({ ...it, photoB64: undefined }); } catch (e) { if (e.offline) throw e; } }
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50);
    const r = await api.post('/api/sync', { items: batch.map(({ clientUuid, kind, payload }) => ({ clientUuid, kind, payload })) });
    for (const res of r.results) {
      const it = batch.find((b) => b.clientUuid === res.clientUuid); if (!it) continue;
      if (res.status === 'accepted' || res.status === 'duplicate') { await outbox.del(it.clientUuid); sent++; }
      else { await outbox.put({ ...it, state: 'conflict', reason: res.reason, at: new Date().toISOString() }); conflicts++; }
    }
  }
  return { sent, conflicts };
}

/** Download this device's permits + the server public key, verify every signature locally, and store them encrypted under the PIN. */
export async function refreshPermits(api, pin) {
  const [mine, pk] = await Promise.all([api.get('/api/offline/mine'), api.get('/api/offline/public-key')]);
  const good = []; const names = {};
  const pumps = await api.get('/api/pumps').catch(() => []);
  for (const vid of new Set(mine.map((p) => p.payload.vehicle_id))) for (const d of await api.get(`/api/vehicles/${vid}/drivers`).catch(() => [])) names[d.id] = d.full_name;
  for (const p of mine) if (await verifyPermit(pk.jwk, p.payload, p.signature)) good.push({ payload: p.payload, signature: p.signature, uses: p.uses_count });
  await seal(pin, { permits: good, jwk: pk.jwk, names, pumps: pumps.map((x) => ({ id: x.id, pump_no: x.pump_no, fuel_type_id: x.fuel_type_id, cumulative_reading: x.cumulative_reading })), savedAt: new Date().toISOString() });
  return good.length;
}
export async function loadPermits(pin) {
  const v = await unseal(pin); if (!v) return { permits: [], jwk: null, names: {}, pumps: [] };
  const now = Date.now();
  // Re-verify on every load: a tampered vault entry (or expired permit) is dropped before it can be used.
  const permits = [];
  for (const p of v.permits) if (new Date(p.payload.valid_to) > now && await verifyPermit(v.jwk, p.payload, p.signature)) permits.push(p);
  return { permits, jwk: v.jwk, names: v.names || {}, pumps: v.pumps || [] };
}
export { kv };
