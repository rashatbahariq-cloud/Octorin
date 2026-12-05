import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Config {
  port: number;
  dataDir: string;
  production: boolean;
  enforceMfa: boolean;
  appSecret: string;
  offlineKeyPem?: string;
  attachmentKey: Buffer;
  timezone: string;
}

/** Secrets come from the environment. In development only, missing secrets are generated into DATA_DIR (git-ignored). */
export function loadConfig(over: Partial<Config> = {}): Config {
  const production = process.env.NODE_ENV === 'production';
  const dataDir = over.dataDir ?? process.env.DATA_DIR ?? join(process.cwd(), 'data');
  mkdirSync(join(dataDir, 'keys'), { recursive: true });
  const devSecret = (name: string, bytes = 32): string => {
    const f = join(dataDir, 'keys', name);
    if (existsSync(f)) return readFileSync(f, 'utf8').trim();
    if (production) throw new Error(`Missing required secret ${name}; set it in the environment`);
    const v = randomBytes(bytes).toString('hex');
    writeFileSync(f, v, { mode: 0o600 });
    return v;
  };
  const appSecret = over.appSecret ?? process.env.APP_SECRET ?? devSecret('app.secret');
  const attHex = process.env.ATTACHMENT_KEY ?? devSecret('attachment.key');
  return {
    port: Number(process.env.PORT ?? 8080),
    dataDir,
    production,
    enforceMfa: process.env.MFA_ENFORCE !== 'false',
    appSecret,
    offlineKeyPem: process.env.OFFLINE_SIGNING_KEY_PEM ?? (process.env.OFFLINE_SIGNING_KEY_PEM_B64 ? Buffer.from(process.env.OFFLINE_SIGNING_KEY_PEM_B64, 'base64').toString('utf8') : undefined),
    attachmentKey: Buffer.from(attHex, 'hex').subarray(0, 32),
    timezone: process.env.APP_TIMEZONE ?? 'Asia/Baghdad',
    ...over,
  };
}

/** Calendar date (YYYY-MM-DD) of an instant in the business time zone. Day boundaries in every query use this zone, so "today" must too
 *  (computing it in UTC hides the first hours of each local day: e.g. 00:00–03:00 in Baghdad). */
export function dayIn(timezone: string, offsetDays = 0, now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now + offsetDays * 864e5));
}
