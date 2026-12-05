// Local PIN vault: cached offline permits are stored encrypted (PBKDF2-SHA256 → AES-256-GCM). A lost phone exposes nothing without the PIN,
// and the server can additionally revoke the device and every permit bound to it.
import { kv } from './idb.js';
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u))); const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function key(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function seal(pin, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(pin, salt), enc.encode(JSON.stringify(obj)));
  await kv.set('vault', { salt: b64(salt), iv: b64(iv), ct: b64(ct) });
}
export async function unseal(pin) {
  const v = await kv.get('vault'); if (!v) return null;
  try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, await key(pin, unb64(v.salt)), unb64(v.ct)))); } catch { throw new Error('PIN'); }
}
export const hasVault = async () => !!(await kv.get('vault'));
export const wipe = () => kv.del('vault');
