import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scrypt as _scrypt,
  sign as nodeSign, verify as nodeVerify, timingSafeEqual, KeyObject, createCipheriv, createDecipheriv } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';

const scrypt = (pw: string, salt: Buffer, len: number, opts: object) =>
  new Promise<Buffer>((res, rej) => _scrypt(pw, salt, len, opts, (e, k) => (e ? rej(e) : res(k))));

export const sha256 = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
export const randomToken = (n = 32) => randomBytes(n).toString('base64url');

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const k = await scrypt(pw, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${k.toString('base64')}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const k = await scrypt(pw, Buffer.from(salt, 'base64'), 64, { N: +N, r: +r, p: +p });
  const h = Buffer.from(hash, 'base64');
  return h.length === k.length && timingSafeEqual(h, k);
}

export const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex');
export const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Deterministic canonical JSON (sorted keys) so signatures are reproducible on server and device. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return '{' + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ':' + canonical((v as any)[k])).join(',') + '}';
  return JSON.stringify(v);
}

// ---------- RFC 6238 TOTP (SHA-1, 6 digits, 30 s) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string {
  const b = randomBytes(20); let bits = '', out = '';
  for (const x of b) bits += x.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function b32decode(s: string): Buffer {
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totpAt(secret: string, t = Date.now()): string {
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = createHmac('sha1', b32decode(secret)).update(ctr).digest();
  const o = h[h.length - 1] & 15;
  const code = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000;
  return String(code).padStart(6, '0');
}
export function totpVerify(secret: string, code: string, t = Date.now()): boolean {
  return [-1, 0, 1].some((w) => safeEqual(totpAt(secret, t + w * 30000), String(code).trim()));
}
export const totpUri = (secret: string, account: string, issuer = 'Al Marsaa Al Thahabia') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;

// ---------- Offline authorization signing (ECDSA P-256, IEEE-P1363 so browsers can verify with WebCrypto) ----------
export class Signer {
  private priv: KeyObject; readonly pub: KeyObject;
  constructor(cfg: Config) {
    const f = join(cfg.dataDir, 'keys', 'offline-signing.pem');
    let pem = cfg.offlineKeyPem;
    if (!pem && existsSync(f)) pem = readFileSync(f, 'utf8');
    if (!pem) {
      if (cfg.production) throw new Error('OFFLINE_SIGNING_KEY_PEM is required in production');
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      writeFileSync(f, pem, { mode: 0o600 });
    }
    this.priv = createPrivateKey(pem);
    this.pub = createPublicKey(this.priv);
  }
  sign(payload: unknown): string {
    return nodeSign('sha256', Buffer.from(canonical(payload)), { key: this.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  }
  verify(payload: unknown, sig: string): boolean {
    try {
      return nodeVerify('sha256', Buffer.from(canonical(payload)), { key: this.pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
    } catch { return false; }
  }
  publicJwk() { return this.pub.export({ format: 'jwk' }); }
}

// ---------- Attachment encryption at rest (AES-256-GCM) ----------
export function encryptBuf(key: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}
export function decryptBuf(key: Buffer, data: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  d.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([d.update(data.subarray(28)), d.final()]);
}
