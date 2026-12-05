import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

test('visitor vehicle: needs an approved permit (not self-approved), respects its cap, and is refused after rejection', async () => {
  const ops = await login(c, 'demo_ops'), exec = await login(c, 'demo_exec'), worker = await login(c, 'demo_krb_w1');
  const day = 864e5, from = new Date(Date.now() - day).toISOString(), to = new Date(Date.now() + day).toISOString();
  const plate = 'VIS-' + uid().slice(0, 6).toUpperCase();
  const driver = c.world.drivers.find((d) => d.username === 'demo_driver_krb')!;

  const mk = await ops.call('POST', '/api/visitors', { classification: 'visitor_permit', plateNo: plate, fuelTypeId: c.world.fuel.gasoline, orgName: 'DEMO Visiting Org',
    reason: 'Demo delegation visit', maxLiters: '30', validFrom: from, validTo: to, stationId: c.world.stations['ST-KRB'] });
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  const permit = mk.body.permit, vehicleId = mk.body.vehicleId as string;
  assert.equal(permit.status, 'pending');
  const qr = (await c.db.query<any>('SELECT qr_token FROM vehicles WHERE id=$1', [vehicleId])).rows[0].qr_token as string;

  // the driver must hold an authorization for the vehicle (applies to visitors too)
  assert.equal((await ops.call('POST', '/api/driver-authorizations', { driverId: driver.id, vehicleId, validFrom: from, validTo: to })).status, 200);
  const authz = (liters: string) => worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${qr}`, driverId: driver.id, liters });

  // pending permit → refused; the creator cannot approve their own permit
  assert.equal((await authz('10')).body.error, 'VISITOR_NOT_PERMITTED');
  const self = await ops.call('POST', `/api/visitors/${permit.id}/decision`, { approve: true });
  assert.equal(self.status, 403); assert.equal(self.body.error, 'SEGREGATION_OF_DUTIES');

  // approved by someone else → allowed up to the cap, refused above it
  assert.equal((await exec.call('POST', `/api/visitors/${permit.id}/decision`, { approve: true })).body.status, 'approved');
  assert.equal((await exec.call('POST', `/api/visitors/${permit.id}/decision`, { approve: true })).body.error, 'NOT_PENDING', 'a decision is final');
  assert.equal((await authz('31')).body.error, 'PERMIT_LIMIT');
  assert.equal((await authz('10')).status, 200);

  // a registered fleet plate cannot be re-registered as a visitor
  const fleet = c.world.vehicles[0];
  const dup = await ops.call('POST', '/api/visitors', { classification: 'visitor_permit', plateNo: fleet.plate, fuelTypeId: c.world.fuel.gasoline, orgName: 'X org', reason: 'duplicate test', maxLiters: '10', validFrom: from, validTo: to });
  assert.equal(dup.status, 409); assert.equal(dup.body.error, 'FLEET_VEHICLE');

  // a second, rejected permit never allows fueling
  const plate2 = 'VIS-' + uid().slice(0, 6).toUpperCase();
  const mk2 = await ops.call('POST', '/api/visitors', { classification: 'visitor_permit', plateNo: plate2, fuelTypeId: c.world.fuel.gasoline, orgName: 'DEMO Org 2', reason: 'will be rejected', maxLiters: '20', validFrom: from, validTo: to });
  assert.equal((await exec.call('POST', `/api/visitors/${mk2.body.permit.id}/decision`, { approve: false })).body.status, 'rejected');
  const qr2 = (await c.db.query<any>('SELECT qr_token FROM vehicles WHERE id=$1', [mk2.body.vehicleId])).rows[0].qr_token as string;
  await ops.call('POST', '/api/driver-authorizations', { driverId: driver.id, vehicleId: mk2.body.vehicleId, validFrom: from, validTo: to });
  const r2 = await worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${qr2}`, driverId: driver.id, liters: '5' });
  assert.equal(r2.body.error, 'VISITOR_NOT_PERMITTED');
});
