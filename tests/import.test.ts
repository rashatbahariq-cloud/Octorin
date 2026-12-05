import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

const row = (plate: string, extra: Record<string, string> = {}) => ({ plate, vin: '', fuel: 'DIESEL', governorate: 'KRB', type: 'truck', tank: '200', perFill: '150', daily: '300', monthly: '3000', costCenter: 'CC-1', ...extra });

test('vehicle import: dry run writes nothing, any bad row blocks everything, a clean file imports atomically with QR tokens and audit', async () => {
  const acc = await login(c, 'demo_ops'), ro = await login(c, 'demo_ro');
  const tag = uid().slice(0, 5).toUpperCase();
  const count = async () => Number((await c.db.query<any>('SELECT count(*)::int n FROM vehicles')).rows[0].n);
  const before0 = await count();

  assert.equal((await ro.call('POST', '/api/vehicles/import', { rows: [row('X-' + tag)] })).status, 403);

  const bad = await acc.call('POST', '/api/vehicles/import', { dryRun: false, rows: [
    row(`A1-${tag}`), row(`A1-${tag}`), row(`A2-${tag}`, { fuel: 'WATER' }), row(`A3-${tag}`, { governorate: 'XXX' }), row(`A4-${tag}`, { tank: '12x' }), row('', {}), row(c.world.vehicles[0].plate),
  ] });
  assert.equal(bad.status, 200); assert.equal(bad.body.ok, false);
  const errs = bad.body.problems.map((p: any) => p.error).sort();
  assert.deepEqual(errs, ['DUPLICATE_IN_FILE', 'FUEL_UNKNOWN', 'GOVERNORATE_UNKNOWN', 'NUMBER_INVALID', 'PLATE_INVALID', 'VEHICLE_EXISTS'].sort());
  assert.equal(await count(), before0, 'a file with errors writes nothing, not even its good rows');

  const good = [row(`B1-${tag}`), row(`B2-${tag}`, { fuel: 'gasoline_improved', vin: 'VIN' + tag }), row(`B3-${tag}`, { governorate: '', tank: '' })];
  const dry = await acc.call('POST', '/api/vehicles/import', { rows: good });
  assert.equal(dry.body.ok, true); assert.equal(dry.body.dryRun, true); assert.equal(dry.body.valid, 3);
  assert.equal(await count(), before0, 'dry run is the default and writes nothing');

  const run = await acc.call('POST', '/api/vehicles/import', { rows: good, dryRun: false });
  assert.equal(run.body.imported, 3, JSON.stringify(run.body));
  assert.equal(await count(), before0 + 3);
  const qrs = (await c.db.query<any>(`SELECT qr_token FROM vehicles WHERE plate_no LIKE $1`, [`B_-${tag}`])).rows.map((r: any) => r.qr_token);
  assert.equal(new Set(qrs).size, 3); assert.ok(qrs.every((q: string) => q.length > 10));
  assert.ok((await c.db.query<any>(`SELECT 1 FROM audit_logs WHERE action='vehicle.import'`)).rowCount);

  assert.equal((await acc.call('POST', '/api/vehicles/import', { rows: good, dryRun: false })).body.ok, false, 're-importing the same file is refused (already registered)');
  assert.equal((await acc.call('POST', '/api/vehicles/import', { rows: Array.from({ length: 501 }, (_, i) => row('Z' + i)) })).body.error, 'IMPORT_TOO_LARGE');
});

test('driver import: atomic, generated temporary passwords work once and must be changed; authorizations import enables fueling', async () => {
  const ops = await login(c, 'demo_ops'), ro = await login(c, 'demo_ro');
  const tag = uid().slice(0, 5).toLowerCase();
  const d = (n: string, extra: Record<string, string> = {}) => ({ username: `imp.${n}.${tag}`, fullName: 'Imported ' + n, phone: '07701234567', employeeNo: 'E-' + n, governorate: 'KRB', language: 'ar', password: '', ...extra });
  const users = async () => Number((await c.db.query<any>('SELECT count(*)::int n FROM users')).rows[0].n);
  const u0 = await users();

  assert.equal((await ro.call('POST', '/api/drivers/import', { rows: [d('a')] })).status, 403);
  const bad = await ops.call('POST', '/api/drivers/import', { dryRun: false, rows: [d('a'), d('a'), d('b', { phone: 'abc' }), d('c', { governorate: 'XXX' }), d('d', { language: 'xx' }), d('e', { password: 'short' }), d('f', { username: 'demo_admin' }), d('g', { username: 'a b' })] });
  assert.deepEqual(bad.body.problems.map((p: any) => p.error).sort(), ['DUPLICATE_IN_FILE', 'GOVERNORATE_UNKNOWN', 'LANGUAGE_INVALID', 'PHONE_INVALID', 'USERNAME_INVALID', 'USERNAME_TAKEN', 'WEAK_PASSWORD'].sort());
  assert.equal(await users(), u0, 'errors write nothing');

  const rows = [d('one'), d('two', { password: 'My-Chosen-Passw0rd' })];
  assert.equal((await ops.call('POST', '/api/drivers/import', { rows })).body.valid, 2);
  assert.equal(await users(), u0, 'dry run writes nothing');
  const run = await ops.call('POST', '/api/drivers/import', { rows, dryRun: false });
  assert.equal(run.body.imported, 2, JSON.stringify(run.body));
  assert.equal(run.body.credentials.length, 1, 'only generated passwords are returned');
  assert.equal(await users(), u0 + 2);

  // the generated password signs in, but only to change it
  const cred = run.body.credentials[0];
  const lg = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: cred.username, password: cred.temporaryPassword, deviceUid: 'imp-dev-' + tag + '-001', app: 'driver' } });
  assert.equal(lg.statusCode, 200, lg.body); assert.equal(lg.json().mustChangePassword, true);
  const stored = (await c.db.query<any>(`SELECT password_hash FROM users WHERE username=$1`, [cred.username])).rows[0].password_hash as string;
  assert.ok(!stored.includes(cred.temporaryPassword), 'password is stored hashed');
  assert.equal((await ops.call('POST', '/api/drivers/import', { rows: [rows[0]], dryRun: false })).body.problems[0].error, 'USERNAME_TAKEN');

  // authorizations
  const veh = c.world.vehicles.find((v) => v.gov === 'KRB')!;
  const a = (extra: Record<string, string> = {}) => ({ driver: rows[0].username, plate: veh.plate, validFrom: '2026-01-01', validTo: '2027-12-31', ...extra });
  const badA = await ops.call('POST', '/api/driver-authorizations/import', { dryRun: false, rows: [a({ driver: 'nobody' }), a({ plate: 'NOPE-1' }), a({ validFrom: '31/12/2026' }), a({ validTo: '2025-01-01' })] });
  assert.deepEqual(badA.body.problems.map((p: any) => p.error), ['DRIVER_UNKNOWN', 'VEHICLE_UNKNOWN', 'DATE_INVALID', 'DATE_RANGE']);
  const okA = await ops.call('POST', '/api/driver-authorizations/import', { rows: [a()], dryRun: false });
  assert.equal(okA.body.imported, 1, JSON.stringify(okA.body));
  assert.equal((await ops.call('POST', '/api/driver-authorizations/import', { rows: [a({ validFrom: '2026-06-01' })] })).body.problems[0].error, 'ALREADY_AUTHORIZED');
  assert.equal((await ops.call('POST', '/api/driver-authorizations/import', { rows: [a(), a({ plate: veh.plate.toLowerCase(), validFrom: '2026-02-01' })] })).body.problems.map((p: any) => p.error).join(), 'ALREADY_AUTHORIZED,ALREADY_AUTHORIZED');

  // the imported driver can now fuel that vehicle
  const worker = await login(c, 'demo_krb_w1');
  const driverId = (await c.db.query<any>(`SELECT d.id FROM drivers d JOIN users u ON u.id=d.user_id WHERE u.username=$1`, [rows[0].username])).rows[0].id;
  const z = await worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh.qr}`, driverId, liters: '5' });
  assert.equal(z.status, 200, JSON.stringify(z.body));
});
