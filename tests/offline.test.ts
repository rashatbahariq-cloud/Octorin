import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, sha, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

const q = async (sql: string, p: any[] = []) => (await c.db.query<any>(sql, p)).rows;
const krbVeh = () => c.world.vehicles.find((v) => v.gov === 'KRB')!;
const krbDrv = () => c.world.drivers.find((d) => d.username === 'demo_driver_krb')!;
const hours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();

async function issue(deviceUid: string, over: Record<string, unknown> = {}) {
  const ops = await login(c, 'demo_ops');
  return ops.call('POST', '/api/offline/issue', {
    vehicleId: krbVeh().id, driverIds: [krbDrv().id], stationId: c.world.stations['ST-KRB'], fuelTypeId: c.world.fuel.gasoline,
    maxLiters: '40', maxUses: 1, validFrom: hours(0), validTo: hours(2), deviceUid, ...over,
  });
}
const item = (authNo: string, pumpId: string, before: number, liters: number, over: Record<string, unknown> = {}) => ({
  clientUuid: uid(), kind: 'offline_fill',
  payload: { authNo, driverId: krbDrv().id, liters: String(liters), pumpId, pumpBefore: String(before), pumpAfter: String(before + liters), odometer: '10200', occurredAt: hours(0), evidence: [{ kind: 'pump_photo', sha256: sha(uid()) }], ...over },
});

test('offline permit is signed, device-bound; sync is accepted, then needs the driver’s retro-confirmation before posting', async () => {
  const dev = 'dev-krb-offline-A';
  const worker = await login(c, 'demo_krb_w1', dev);
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const pk = await c.app.inject({ method: 'GET', url: '/api/offline/public-key' });
  assert.equal(pk.json().alg, 'ES256');

  const iss = await issue(dev);
  assert.equal(iss.status, 200, JSON.stringify(iss.body));
  assert.ok(c.signer.verify(iss.body.payload, iss.body.signature), 'device can verify the signature offline with the public key');
  const tampered = { ...iss.body.payload, max_liters: '400' };
  assert.equal(c.signer.verify(tampered, iss.body.signature), false, 'tampering is detectable');

  const it = item(iss.body.payload.auth_no, pump.id, 1000, 30);
  const s1 = await worker.call('POST', '/api/sync', { items: [it] });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  assert.equal(s1.body.results[0].status, 'accepted', JSON.stringify(s1.body));
  // replay of the same client uuid → duplicate, no second record
  const s2 = await worker.call('POST', '/api/sync', { items: [it] });
  assert.equal(s2.body.results[0].status, 'duplicate');
  assert.equal((await q('SELECT count(*)::int n FROM fuel_transactions WHERE id=$1', [it.clientUuid]))[0].n, 1);
  // not posted until the driver confirms
  assert.equal((await q('SELECT count(*)::int n FROM fuel_ledger WHERE transaction_id=$1', [it.clientUuid]))[0].n, 0);

  const driver = await login(c, 'demo_driver_krb', 'dev-drv-off', 'driver');
  const pend = await driver.call('GET', '/api/driver/pending');
  const row = pend.body.find((x: any) => x.id === it.clientUuid);
  assert.ok(row);
  assert.equal(row.code, null, 'offline operations are confirmed by an explicit approve action, not a code');
  const dec = await driver.call('POST', `/api/driver/${it.clientUuid}/decision`, { decision: 'approve' });
  assert.equal(dec.status, 200, JSON.stringify(dec.body));
  assert.equal((await q('SELECT status FROM fuel_transactions WHERE id=$1', [it.clientUuid]))[0].status, 'approved');
  const led = await q('SELECT connectivity FROM fuel_ledger WHERE transaction_id=$1', [it.clientUuid]);
  assert.equal(led.length, 1);
  assert.equal(led[0].connectivity, 'offline_synced');

  // same meter movement under a new client id is a replayed fill
  const replay = item(iss.body.payload.auth_no, pump.id, 1000, 30);
  const s3 = await worker.call('POST', '/api/sync', { items: [replay] });
  assert.notEqual(s3.body.results[0].status, 'accepted');
});

test('expired permit, exhausted permit and wrong device are rejected into the conflict queue', async () => {
  const devA = 'dev-krb-offline-B';
  const worker = await login(c, 'demo_krb_w1', devA);
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const iss = await issue(devA);
  assert.equal(iss.status, 200, JSON.stringify(iss.body));
  const no = iss.body.payload.auth_no;
  const base = Number((await q('SELECT coalesce(max(pump_after),1000) m FROM fuel_transactions WHERE pump_id=$1', [pump.id]))[0].m);

  const late = await worker.call('POST', '/api/sync', { items: [item(no, pump.id, base, 10, { occurredAt: hours(5) })] });
  assert.equal(late.body.results[0].status, 'conflict');
  assert.equal(late.body.results[0].reason, 'PERMIT_EXPIRED');

  const over = await worker.call('POST', '/api/sync', { items: [item(no, pump.id, base, 41)] });
  assert.equal(over.body.results[0].reason, 'QUANTITY_EXCEEDS_PERMIT');

  const ok = await worker.call('POST', '/api/sync', { items: [item(no, pump.id, base, 12)] });
  assert.equal(ok.body.results[0].status, 'accepted', JSON.stringify(ok.body));
  const again = await worker.call('POST', '/api/sync', { items: [item(no, pump.id, base + 12, 12)] });
  assert.equal(again.body.results[0].reason, 'PERMIT_REUSED', 'max_uses=1 → second use conflicts');

  // second device (another phone at the same station) presenting this permit
  const other = await login(c, 'demo_krb_w1', 'dev-krb-offline-C');
  const pump2 = (await other.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const wrongDev = await other.call('POST', '/api/sync', { items: [item(no, pump2.id, base + 99, 5)] });
  assert.equal(wrongDev.body.results[0].reason, 'DEVICE_MISMATCH');

  assert.ok((await q(`SELECT count(*)::int n FROM sync_conflicts WHERE status='open'`))[0].n >= 4);
  assert.ok((await q(`SELECT count(*)::int n FROM alerts WHERE rule_code LIKE 'OFFLINE_%'`))[0].n >= 4);

  const ops = await login(c, 'demo_ops');
  const conflicts = await ops.call('GET', '/api/sync/conflicts');
  assert.equal(conflicts.status, 200);
  const res = await ops.call('POST', `/api/sync/conflicts/${conflicts.body[0].id}/resolve`, { resolution: 'Reviewed with station manager, no fuel dispensed' });
  assert.equal(res.status, 200);
});

test('forged permit signature and revoked permit are refused', async () => {
  const dev = 'dev-krb-offline-D';
  const worker = await login(c, 'demo_krb_w1', dev);
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const iss = await issue(dev, { maxUses: 3 });
  const no = iss.body.payload.auth_no;
  const f = item(no, pump.id, 5000, 5); (f.payload as any).authSignature = 'forged' + iss.body.signature.slice(6);
  assert.equal((await worker.call('POST', '/api/sync', { items: [f] })).body.results[0].reason, 'SIGNATURE_MISMATCH');
  const ops = await login(c, 'demo_ops');
  const id = (await q('SELECT id FROM offline_authorizations WHERE auth_no=$1', [no]))[0].id;
  assert.equal((await ops.call('POST', `/api/offline/${id}/revoke`)).status, 200);
  assert.equal((await worker.call('POST', '/api/sync', { items: [item(no, pump.id, 5100, 5)] })).body.results[0].reason, 'PERMIT_REVOKED');
  // a worker can never mint a permit
  assert.equal((await worker.call('POST', '/api/offline/issue', {})).status, 403);
});

test('connection cut during fueling: unconfirmed authorization expires and the reservation is released', async () => {
  const worker = await login(c, 'demo_krb_w2');
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: krbVeh().qr, driverId: krbDrv().id, liters: '20' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const rsv = async () => Number((await q(`SELECT reserved_liters FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2`, [c.world.stations['ST-KRB'], c.world.fuel.gasoline]))[0].reserved_liters);
  assert.equal(await rsv(), 20);
  // while an authorization is open the same vehicle cannot be authorised twice
  assert.equal((await worker.call('POST', '/api/fuel/authorize', { qrToken: krbVeh().qr, driverId: krbDrv().id, liters: '10' })).status, 409);
  await c.db.query(`UPDATE fuel_requests SET expires_at = now() - interval '1 minute' WHERE id=$1`, [a.body.request.id]);
  const b = await worker.call('POST', '/api/fuel/authorize', { qrToken: krbVeh().qr, driverId: krbDrv().id, liters: '15' });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal((await q('SELECT status FROM fuel_requests WHERE id=$1', [a.body.request.id]))[0].status, 'expired');
  assert.equal(await rsv(), 15, 'only the new reservation remains');
});

test('OTP: three wrong attempts lock the challenge and raise an alert', async () => {
  const worker = await login(c, 'demo_krb_w2');
  // finish/cancel any open request first
  await c.db.query(`UPDATE fuel_requests SET expires_at = now() - interval '1 minute' WHERE status='authorized'`);
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: krbVeh().qr, driverId: krbDrv().id, liters: '10' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const base = Number((await q('SELECT coalesce(max(pump_after),1000) m FROM fuel_transactions WHERE pump_id=$1', [pump.id]))[0].m);
  const txId = uid();
  const cf = await worker.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters: '10', pumpId: pump.id, pumpBefore: String(base), pumpAfter: String(base + 10), evidence: [{ kind: 'pump_photo', sha256: sha(uid()) }] });
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  const driver = await login(c, 'demo_driver_krb', 'dev-drv-otp', 'driver');
  const code = (await driver.call('GET', '/api/driver/pending')).body.find((x: any) => x.id === txId).code;
  const wrong = code === '123456' ? '654321' : '123456';
  for (let i = 0; i < 3; i++) assert.ok((await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code: wrong })).status >= 400);
  const late = await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
  assert.ok(late.status >= 400, 'locked challenge rejects even the right code');
  assert.equal((await q(`SELECT count(*)::int n FROM alerts WHERE transaction_id=$1 AND rule_code='OTP_FAILED'`, [txId]))[0].n, 1);
  assert.notEqual((await q('SELECT status FROM fuel_transactions WHERE id=$1', [txId]))[0].status, 'approved');
});

// Scenario 16 — two devices that never saw each other's offline activity sync the same vehicle's fills.
test('two devices: the same physical fill recorded twice becomes one transaction + a conflict; combined fills over the daily limit are flagged', async () => {
  const devA = 'dev-krb-twin-A', devB = 'dev-krb-twin-B';
  const wA = await login(c, 'demo_krb_w1', devA);
  const wB = await login(c, 'demo_krb_w2', devB);
  const pump = (await wA.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const permA = await issue(devA, { maxUses: 3, maxLiters: '60' });
  const permB = await issue(devB, { maxUses: 3, maxLiters: '60' });
  assert.equal(permA.status, 200, JSON.stringify(permA.body));
  assert.equal(permB.status, 200, JSON.stringify(permB.body));

  // Part 1 — both phones recorded the SAME dispensing event (same pump, same meter movement).
  const a1 = item(permA.body.payload.auth_no, pump.id, 3000, 20);
  const b1 = item(permB.body.payload.auth_no, pump.id, 3000, 20);
  const rA = await wA.call('POST', '/api/sync', { items: [a1] });
  const rB = await wB.call('POST', '/api/sync', { items: [b1] });
  assert.equal(rA.body.results[0].status, 'accepted', JSON.stringify(rA.body));
  assert.equal(rB.body.results[0].status, 'conflict', JSON.stringify(rB.body));
  assert.equal(rB.body.results[0].reason, 'DUPLICATE_FILL');
  assert.equal((await q(`SELECT count(*)::int n FROM fuel_transactions WHERE pump_id=$1 AND pump_before=3000 AND pump_after=3020`, [pump.id]))[0].n, 1, 'only one transaction exists for the physical fill');
  assert.equal((await q('SELECT count(*)::int n FROM fuel_transactions WHERE id=$1', [b1.clientUuid]))[0].n, 0, 'the second device never created a transaction');
  const cf = await q(`SELECT id, status FROM sync_conflicts WHERE auth_no=$1 AND reason='DUPLICATE_FILL'`, [permB.body.payload.auth_no]);
  assert.equal(cf.length, 1); assert.equal(cf[0].status, 'open');
  assert.ok((await q(`SELECT 1 FROM alerts WHERE rule_code='OFFLINE_DUPLICATE_FILL'`)).length >= 1, 'a human is alerted');
  assert.equal((await q(`SELECT uses_count FROM offline_authorizations WHERE auth_no=$1`, [permB.body.payload.auth_no]))[0].uses_count, 0, 'a conflict does not consume the permit');

  // A human reviews and closes the conflict with a note; it can only be resolved once.
  const ops = await login(c, 'demo_ops');
  const res = await ops.call('POST', `/api/sync/conflicts/${cf[0].id}/resolve`, { resolution: 'Same fill recorded on both phones; kept device A record.' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await ops.call('POST', `/api/sync/conflicts/${cf[0].id}/resolve`, { resolution: 'again, should fail' })).status, 404);

  // Part 2 — two DIFFERENT fills (non-overlapping meter ranges) whose total exceeds the vehicle's daily limit (100 L).
  const a2 = item(permA.body.payload.auth_no, pump.id, 5000, 55);
  const b2 = item(permB.body.payload.auth_no, pump.id, 5055, 55);
  const sA = await wA.call('POST', '/api/sync', { items: [a2] });
  const sB = await wB.call('POST', '/api/sync', { items: [b2] });
  assert.equal(sA.body.results[0].status, 'accepted', JSON.stringify(sA.body));
  assert.equal(sB.body.results[0].status, 'accepted', JSON.stringify(sB.body));
  const flagged = await q(`SELECT DISTINCT transaction_id FROM alerts WHERE rule_code='OFFLINE_DAILY_LIMIT' AND transaction_id = ANY($1::uuid[])`, [[a2.clientUuid, b2.clientUuid]]);
  assert.ok(flagged.length >= 1, 'combined consumption over the daily limit is flagged for review');
  // nothing is posted to the ledger until each driver confirms
  assert.equal((await q(`SELECT count(*)::int n FROM fuel_ledger WHERE transaction_id = ANY($1::uuid[])`, [[a2.clientUuid, b2.clientUuid]]))[0].n, 0);
});

test('permit management: operations manager can list and revoke issued permits; station workers cannot', async () => {
  const dev = 'dev-krb-permit-list';
  await login(c, 'demo_krb_w1', dev);               // registers the device
  const iss = await issue(dev, { maxUses: 2 });
  assert.equal(iss.status, 200, JSON.stringify(iss.body));

  const ops = await login(c, 'demo_ops');
  const list = await ops.call('GET', '/api/offline/authorizations');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const row = list.body.find((r: any) => r.auth_no === iss.body.payload.auth_no);
  assert.ok(row, 'issued permit is listed');
  assert.equal(row.plate_no, krbVeh().plate); assert.equal(row.status, 'active'); assert.equal(row.uses_count, 0);
  assert.equal(row.signature, undefined, 'the signed blob is not exposed in the management list');

  const worker = await login(c, 'demo_krb_w1', dev);
  assert.equal((await worker.call('GET', '/api/offline/authorizations')).status, 403);

  assert.equal((await ops.call('POST', `/api/offline/${row.id}/revoke`)).status, 200);
  assert.equal((await ops.call('GET', '/api/offline/authorizations')).body.find((r: any) => r.id === row.id).status, 'revoked');
});
