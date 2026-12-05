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
