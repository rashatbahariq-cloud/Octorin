import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from '../config.js';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 1 << 15, r = 8, p = 1, KEYLEN = 64;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = await scrypt(pw, salt, KEYLEN, { N, r, p, maxmem: 128 * N * r * 2 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, rr, pp, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const dk = await scrypt(pw, Buffer.from(salt, 'base64'), KEYLEN, { N: +n, r: +rr, p: +pp, maxmem: 128 * +n * +rr * 2 });
  const expected = Buffer.from(hash, 'base64');
  return dk.length === expected.length && timingSafeEqual(dk, expected);
}

// Constant dummy hash so unknown users cost the same time as known ones (no user enumeration by timing).
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(pw: string) { dummy ??= hashPassword('dummy-password'); await verifyPassword(pw, await dummy); }

export function validatePasswordStrength(pw: string, username: string): string | null {
  if (pw.length < 8) return 'كلمة المرور يجب ألا تقل عن 8 أحرف';
  if (pw.toLowerCase().includes(username.toLowerCase())) return 'كلمة المرور لا يجوز أن تحتوي اسم المستخدم';
  if (/^(\d)\1+$/.test(pw) || ['12345678', 'password', '123456789'].includes(pw.toLowerCase())) return 'كلمة المرور ضعيفة جداً';
  return null;
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

// Encrypt small secrets (TOTP seeds) at rest with AES-256-GCM. Key from env, never in code.
function key(): Buffer { return createHash('sha256').update(config.mfaEncKey).digest(); }
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}
export function decryptSecret(stored: string): string {
  const [v, iv, tag, enc] = stored.split('.');
  if (v !== 'v1') throw new Error('unsupported secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}
