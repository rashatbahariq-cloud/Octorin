import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
const run = (pw: string, salt: Buffer) => new Promise<Buffer>((res, rej) => scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
export async function hashPassword(pw: string) {
  const salt = randomBytes(16); const k = await run(pw, salt);
  return `scrypt$${salt.toString('hex')}$${k.toString('hex')}`;
}
export async function verifyPassword(pw: string, stored: string) {
  const [alg, s, h] = stored.split('$'); if (alg !== 'scrypt') return false;
  const k = await run(pw, Buffer.from(s, 'hex')); const want = Buffer.from(h, 'hex');
  return k.length === want.length && timingSafeEqual(k, want);
}
