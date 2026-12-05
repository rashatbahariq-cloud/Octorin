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
    offlineKeyPem: process.env.OFFLINE_SIGNING_KEY_PEM,
    attachmentKey: Buffer.from(attHex, 'hex').subarray(0, 32),
    timezone: process.env.APP_TIMEZONE ?? 'Asia/Baghdad',
    ...over,
  };
}
