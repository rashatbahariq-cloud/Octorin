import pg from 'pg';
import { migrate } from '../src/db/migrate.js';
import { config } from '../src/config.js';
import { hashPassword } from '../src/auth/password.js';
import { buildApp } from '../src/app.js';
import { platformPool, closePools } from '../src/db/pool.js';
import { generateSync } from 'otplib';
import { decryptSecret } from '../src/auth/password.js';

export const TEST_DB = 'octorin_test';
export const ownerUrl = (db = TEST_DB) => config.ownerDatabaseUrl.replace(/\/[^/]+$/, `/${db}`);

/** Fresh database per test run so tests never touch dev data. */
export async function resetTestDb() {
  const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
  await admin.connect();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [TEST_DB]);
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();
  await migrate(ownerUrl());
}

export const owner = () => new pg.Client({ connectionString: ownerUrl() });

export async function provision(code: string, ownerUser = 'owner1', password = 'Str0ng-Pass!', extra: Record<string, unknown> = {}) {
  const hash = await hashPassword(password);
  const r = await platformPool.query(
    `SELECT app.provision_tenant($1,$2,$3,'IQ','IQD','Asia/Baghdad',$4,$5,$6,$7::jsonb,current_date,current_date + 365) AS id`,
    [code, `معمل ${code}`, `Factory ${code}`, ownerUser, `مالك ${code}`, hash,
     JSON.stringify({ currency: 'IQD', setup_fee: 1000, annual_license_fee: 500, monthly_maintenance_fee: 50, max_users: 50, ...extra })]);
  return r.rows[0].id as string;
}

export async function setupApp() {
  const app = await buildApp({ logger: process.env.TEST_LOG === '1', rateLimitMax: 100000 });
  return app;
}

export const totpNow = (secret: string) => generateSync({ secret });

/** Full real login incl. MFA enrolment (owners must have MFA). Returns tokens of a full-privilege session + the TOTP secret. */
export async function loginOwner(app: Awaited<ReturnType<typeof setupApp>>, tenant: string, username = 'owner1', password = 'Str0ng-Pass!') {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant, username, password } });
  if (res.statusCode !== 200) throw new Error('login failed ' + res.body);
  let t = res.json();
  if (!t.mfaSetupRequired) return { ...t, totpSecret: null as string | null };
  const h = { authorization: `Bearer ${t.accessToken}` };
  const setup = await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', headers: h });
  const secret = setup.json().secret as string;
  const en = await app.inject({ method: 'POST', url: '/v1/auth/mfa/enable', headers: h, payload: { code: totpNow(secret) } });
  if (en.statusCode !== 200) throw new Error('mfa enable failed ' + en.body);
  const rf = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: t.refreshToken } });
  const nt = rf.json();
  return { ...t, ...nt, totpSecret: secret };
}

export { closePools, platformPool, generateSync, decryptSecret };
