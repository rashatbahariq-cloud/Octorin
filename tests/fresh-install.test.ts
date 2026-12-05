// A brand-new production-style install: NO demo data. Only the bootstrap super admin exists.
// Everything below is done through the same API the admin screens use, proving the system can be set up and run from empty.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgDb, pgliteDb, type Db } from '../src/server/db.ts';
import { migrate } from '../src/server/migrate.ts';
import { buildApp } from '../src/server/app.ts';
import { createUser } from '../src/server/services/auth.ts';
import { dayIn } from '../src/server/config.ts';
import { sha, uid } from './helpers.ts';

let db: Db, app: Awaited<ReturnType<typeof buildApp>>['app'], tz = 'Asia/Baghdad';
before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  db = url ? pgDb(url) : await pgliteDb();
  if (url) await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const built = await buildApp(db, { dataDir: mkdtempSync(join(tmpdir(), 'fuel-fresh-')), enforceMfa: false });
  app = built.app; tz = built.cfg.timezone;
  await createUser(db, { roles: ['bootstrap'] }, { username: 'owner', password: 'Owner-Temp-Passw0rd!', fullName: 'System Owner', roleCodes: ['super_admin'], mustChange: true });
});
after(async () => { await app.close(); await db.close(); });

type Sess = { token: string; call: (m: string, u: string, p?: unknown) => Promise<{ status: number; body: any }> };
const PW = 'Final-Passw0rd!2026';
async function signIn(username: string, password: string, appName: 'staff' | 'driver' = 'staff'): Promise<Sess> {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, deviceUid: `fresh-${username}-device`, app: appName } });
  assert.equal(r.statusCode, 200, `${username}: ${r.body}`);
  const token = r.json().token as string;
  const call = async (method: string, url: string, payload?: unknown) => { const x = await app.inject({ method: method as any, url, payload: payload as any, headers: { authorization: `Bearer ${token}` } }); let b: any; try { b = x.json(); } catch { b = x.body; } return { status: x.statusCode, body: b }; };
  if (r.json().mustChangePassword) { const ch = await call('POST', '/api/auth/password', { current: password, next: PW }); assert.equal(ch.status, 200, JSON.stringify(ch.body)); }
  return { token, call };
}

test('fresh install: empty system → admin builds everything from the UI API → a full fueling operation posts to the ledger', async () => {
  // reference data ships with the product; there is no operational data
  assert.equal(Number((await db.query<any>('SELECT count(*)::int n FROM vehicles')).rows[0].n), 0);
  assert.equal(Number((await db.query<any>('SELECT count(*)::int n FROM drivers')).rows[0].n), 0);
  assert.equal(Number((await db.query<any>('SELECT count(*)::int n FROM stations')).rows[0].n), 4);
  assert.equal(Number((await db.query<any>(`SELECT count(*)::int n FROM users WHERE is_demo`)).rows[0].n), 0);

  const owner = await signIn('owner', 'Owner-Temp-Passw0rd!');
  const ref = (await owner.call('GET', '/api/ref')).body;
  const fuel = ref.fuelTypes.find((f: any) => f.code === 'DIESEL').id as string;
  const stations = (await owner.call('GET', '/api/stations')).body as any[];
  const krb = stations.find((s) => s.code.includes('KRB'));
  assert.ok(krb, 'seeded Karbala station');

  // 1. the owner adds staff (each must change the temporary password at first sign-in)
  const mk = (username: string, roleCodes: string[], extra: Record<string, unknown> = {}) =>
    owner.call('POST', '/api/users', { username, password: 'Temp-Passw0rd!xx', fullName: 'Staff ' + username, roleCodes, ...extra });
  for (const [u, r, x] of [['ops1', ['operations_manager'], {}], ['acc1', ['accountant'], {}], ['fin1', ['financial_manager'], {}], ['pump1', ['station_employee'], { stationId: krb.id }]] as const) {
    const res = await mk(u, [...r], x as any); assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  const [ops, acc, fin, pumpMan] = await Promise.all([signIn('ops1', 'Temp-Passw0rd!xx'), signIn('acc1', 'Temp-Passw0rd!xx'), signIn('fin1', 'Temp-Passw0rd!xx'), signIn('pump1', 'Temp-Passw0rd!xx')]);

  // 2. physical setup: a pump and a tank at the station
  const pump = await ops.call('POST', '/api/pumps', { stationId: krb.id, fuelTypeId: fuel, pumpNo: 'P1', serialNo: 'SN-1', initialReading: '1000' });
  assert.equal(pump.status, 200, JSON.stringify(pump.body));
  assert.equal((await ops.call('POST', '/api/tanks', { stationId: krb.id, fuelTypeId: fuel, tankNo: 'T1', capacityLiters: '20000', currentLevelLiters: '15000' })).status, 200);

  // 3. money: price and wallet model (maker → checker), operational cycle, funding (maker → checker)
  const price = await acc.call('POST', '/api/prices', { fuelTypeId: fuel, price: '650', effectiveFrom: new Date(Date.now() - 3600e3).toISOString() });
  assert.equal(price.status, 200, JSON.stringify(price.body));
  assert.equal((await acc.call('POST', `/api/prices/${price.body.id}/decision`, { approve: true })).status, 403, 'the maker cannot approve');
  assert.equal((await fin.call('POST', `/api/prices/${price.body.id}/decision`, { approve: true })).status, 200);
  const wallet = await acc.call('POST', '/api/wallets/contract', { stationId: krb.id, fuelTypeId: fuel, model: 'amount' });
  assert.equal(wallet.status, 200, JSON.stringify(wallet.body));
  const walletId = ((await acc.call('GET', '/api/wallets')).body as any[]).find((w) => w.station_id === krb.id && w.fuel_type_id === fuel).id;
  assert.equal((await fin.call('POST', `/api/wallets/${walletId}/contract-decision`, { approve: true })).status, 200);
  assert.equal((await ops.call('POST', '/api/cycles', {})).status, 200);
  const fund = await acc.call('POST', '/api/funding', { funder: 'Initial funding', stationId: krb.id, fuelTypeId: fuel, amount: '1000000', fundedAt: dayIn(tz) });
  assert.equal(fund.status, 200, JSON.stringify(fund.body));
  assert.equal((await fin.call('POST', `/api/funding/${fund.body.id}/decision`, { approve: true })).status, 200);

  // 4. the people and vehicles arrive later, from the admin screens
  const veh = await ops.call('POST', '/api/vehicles', { plateNo: 'KRB-0001', fuelTypeId: fuel, homeGovernorateId: krb.governorate_id, tankCapacityLiters: '200', perFillLimitLiters: '150', dailyLimitLiters: '300', monthlyLimitLiters: '3000' });
  assert.equal(veh.status, 200, JSON.stringify(veh.body));
  const drv = await owner.call('POST', '/api/drivers', { username: 'driver1', password: 'Temp-Passw0rd!xx', fullName: 'First Driver', phone: '07701234567', governorateId: krb.governorate_id });
  assert.equal(drv.status, 200, JSON.stringify(drv.body));
  const day = 864e5;
  assert.equal((await ops.call('POST', '/api/driver-authorizations', { driverId: drv.body.id, vehicleId: veh.body.id, validFrom: new Date(Date.now() - day).toISOString(), validTo: new Date(Date.now() + 30 * day).toISOString() })).status, 200);

  // 5. a real fill at the pump: authorize → confirm → driver OTP → verify → ledger
  const a = await pumpMan.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh.body.qr_token}`, driverId: drv.body.id, liters: '40' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const txId = uid();
  const cf = await pumpMan.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters: '40', pumpId: pump.body.id, pumpBefore: '1000', pumpAfter: '1040', odometer: '12000', evidence: [{ kind: 'pump_photo', sha256: sha('fresh-photo-' + txId) }] });
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  const driver = await signIn('driver1', 'Temp-Passw0rd!xx', 'driver');
  const code = (await driver.call('GET', '/api/driver/pending')).body.find((x: any) => x.id === txId)?.code;
  assert.ok(code, 'driver sees the one-time code');
  const ver = await pumpMan.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
  assert.equal(ver.status, 200, JSON.stringify(ver.body));

  // 6. the books agree: ledger, wallet, report, audit chain
  const led = (await db.query<any>(`SELECT count(*)::int n, coalesce(sum(liters),0)::text l FROM fuel_ledger`)).rows[0];
  assert.ok(led.n >= 1);
  const w = (await db.query<any>(`SELECT financial_balance::text b FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2`, [krb.id, fuel])).rows[0];
  assert.equal(Number(w.b), 1000000 - 40 * 650, 'wallet debited by liters × approved price');
  const tx = (await owner.call('GET', '/api/fuel/transactions')).body as any[];
  assert.equal(tx.find((t) => t.id === txId)?.status, 'approved');
  const chain = (await owner.call('GET', '/api/audit/verify')).body;
  assert.equal(chain.ok, true, JSON.stringify(chain));
});
