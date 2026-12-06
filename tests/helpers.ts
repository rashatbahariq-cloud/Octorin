import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgDb, pgliteDb, type Db } from '../src/server/db.ts';
import { migrate } from '../src/server/migrate.ts';
import { buildApp } from '../src/server/app.ts';
import { seedDemo, type DemoWorld } from '../src/server/demo.ts';
import { createHash, randomUUID } from 'node:crypto';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const uid = () => randomUUID();

export interface Ctx { db: Db; world: DemoWorld; app: Awaited<ReturnType<typeof buildApp>>['app']; cfg: DemoWorld['cfg']; signer: Awaited<ReturnType<typeof buildApp>>['signer'] }

export async function setup(): Promise<Ctx> {
  const dataDir = mkdtempSync(join(tmpdir(), 'fuel-test-'));
  // Default: embedded PGlite. With TEST_DATABASE_URL the same suite runs against a real PostgreSQL (schema is reset first — use a scratch database only).
  const url = process.env.TEST_DATABASE_URL;
  const db = url ? pgDb(url) : await pgliteDb();
  if (url) await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const { app, cfg, signer } = await buildApp(db, { dataDir, enforceMfa: false });
  const world = await seedDemo(db, { password: 'Demo-Passw0rd!x', cfg: { dataDir, enforceMfa: false } });
  return { db, world, app, cfg, signer };
}

/** HTTP helper going through the real Fastify pipeline (auth, permissions, validation, error mapping). */
const sessions = new Map<string, { token: string; call: (m: string, u: string, p?: unknown) => Promise<{ status: number; body: any; raw: string }> }>();
export async function login(c: Ctx, username: string, deviceUid = `dev-${username}-0001`, appName: 'staff' | 'driver' = 'staff', password?: string) {
  const key = `${(c as any).db ? 'x' : ''}${username}|${deviceUid}|${appName}|${(c.db as any)._id ??= Math.random()}`;
  const hit = sessions.get(key); if (hit) return hit;
  const r = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: password ?? c.world.password, deviceUid, app: appName } });
  if (r.statusCode !== 200) throw new Error(`login ${username} failed: ${r.statusCode} ${r.body}`);
  const token = r.json().token as string;
  const call = async (method: string, url: string, payload?: unknown) => {
    const res = await c.app.inject({ method: method as any, url, payload: payload as any, headers: { authorization: `Bearer ${token}` } });
    let json: any; try { json = res.json(); } catch { json = res.body; }
    return { status: res.statusCode, body: json, raw: res.body };
  };
  const s = { token, call };
  sessions.set(key, s);
  return s;
}
