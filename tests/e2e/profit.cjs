// Profit screen end-to-end on a running server with DEMO data: a real fill, a station cost price proposed by admin 1 and approved by admin 2,
// then the Profit screen (desktop + phone) is checked for the right numbers, overflow and access control.
//   BASE_URL=http://localhost:3939 DEMO_PASSWORD=... SHOTS_DIR=... node tests/e2e/profit.cjs
const BASE = process.env.BASE_URL || 'http://localhost:3939';
const PASS = process.env.DEMO_PASSWORD; if (!PASS) { console.error('Set DEMO_PASSWORD'); process.exit(2); }
const OUT = process.env.SHOTS_DIR || require('os').tmpdir();
const crypto = require('crypto');
const { chromium, devices } = require('playwright');
const fails = []; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
async function api(method, url, token, body) { const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; }
const login = async (u, uid, app = 'staff', pw = PASS) => (await api('POST', '/api/auth/login', null, { username: u, password: pw, deviceUid: uid, app })).body.token;
(async () => {
  const adm = await login('demo_admin', 'profit-e2e-admin-0001');
  const stations = (await api('GET', '/api/stations', adm)).body, ref = (await api('GET', '/api/ref', adm)).body;
  const krb = stations.find((s) => s.code === 'ST-KRB'), gas = ref.fuelTypes.find((f) => f.code === 'GASOLINE_IMPROVED');
  // a real fill (40 L) at Karbala
  const veh = (await api('GET', '/api/vehicles', adm)).body.find((v) => v.plate_no === 'DEMO-KRB-100'); const qr = (await api('GET', `/api/vehicles/${veh.id}/qr`, adm)).body.manualCode;
  const drv = (await api('GET', '/api/drivers', adm)).body.find((d) => d.username === 'demo_driver_krb');
  const wk = await login('demo_krb_w1', 'profit-e2e-worker-0001');
  const pump = (await api('GET', '/api/pumps', wk)).body.find((p) => p.station_id === krb.id && p.fuel_code === 'GASOLINE_IMPROVED');
  const a = await api('POST', '/api/fuel/authorize', wk, { qrToken: qr, driverId: drv.id, liters: '40' }); ok(a.status === 200, 'authorize ' + (a.body.error || ''));
  const txId = crypto.randomUUID(); const before = Number(pump.current_reading ?? 0);
  const cf = await api('POST', '/api/fuel/confirm', wk, { requestId: a.body.request.id, txId, liters: '40', pumpId: pump.id, pumpBefore: String(before), pumpAfter: String(before + 40), odometer: '10100', evidence: [{ kind: 'pump_photo', sha256: crypto.createHash('sha256').update(txId).digest('hex') }] });
  ok(cf.status === 200, 'confirm ' + (cf.body.error || ''));
  const dt = await login('demo_driver_krb', 'profit-e2e-driver-0001', 'driver'); const code = (await api('GET', '/api/driver/pending', dt)).body[0]?.code;
  ok((await api('POST', `/api/fuel/${txId}/verify-otp`, wk, { code })).status === 200, 'OTP verified → fill approved');
  // cost price 600 vs selling 650, approved by a second admin
  const pr = await api('POST', '/api/profit/costs', adm, { stationId: krb.id, fuelTypeId: gas.id, price: '600', effectiveFrom: new Date(Date.now() - 864e5).toISOString() }); ok(pr.status === 200, 'cost price proposed');
  const a2name = 'admin_two_' + Math.random().toString(36).slice(2, 6), a2pw = 'Admin-Two-Passw0rd!x';
  ok((await api('POST', '/api/users', adm, { username: a2name, password: a2pw, fullName: 'Second Admin', roleCodes: ['super_admin'] })).status === 200, 'second admin created');
  const b = await chromium.launch();
  // second admin must change the temporary password first: do it through the real UI, then approve through the Profit screen
  const ctx2 = await b.newContext({ viewport: { width: 1366, height: 800 }, locale: 'ar' }); const p2 = await ctx2.newPage();
  await p2.goto(BASE + '/'); await p2.waitForSelector('.login input'); let i = await p2.$$('.login input'); await i[0].fill(a2name); await i[1].fill(a2pw); await p2.click('.login button.pri');
  await p2.waitForFunction(() => document.querySelectorAll('input[type=password]').length === 3, null, { timeout: 15000 });
  const pw = await p2.$$('input[type=password]'); await pw[0].fill(a2pw); await pw[1].fill(a2pw + 'z9'); await pw[2].fill(a2pw + 'z9'); await p2.click('form button.pri');
  await p2.waitForSelector('#view', { timeout: 15000 });
  await p2.evaluate(() => { location.hash = '#/profit'; }); await p2.waitForSelector('button.pri', { timeout: 10000 });
  ok(await p2.evaluate(() => /DEMO|ST-KRB/.test(document.querySelector('#view').innerText)), 'pending station price visible to the second admin');
  await p2.click('table button.pri'); await p2.waitForTimeout(1200);
  await p2.evaluate(() => { location.hash = '#/profit'; }); await p2.waitForTimeout(500); await p2.evaluate(() => window.__refresh && window.__refresh()); await p2.waitForTimeout(1200);
  const txt = await p2.$eval('#view', (e) => e.innerText);
  ok(/26,000/.test(txt) && /24,000/.test(txt) && /2,000/.test(txt), 'screen shows sold 26,000 − cost 24,000 = profit 2,000');
  ok(/7\.69%/.test(txt), 'margin 7.69%');
  ok(await p2.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no overflow (desktop)');
  await p2.screenshot({ path: OUT + '/profit-d.jpg', type: 'jpeg', quality: 80, fullPage: true });
  await ctx2.close();
  // phone view
  const ctx3 = await b.newContext({ ...devices['iPhone 13'], locale: 'ar' }); const p3 = await ctx3.newPage();
  await p3.goto(BASE + '/'); await p3.waitForSelector('.login input'); i = await p3.$$('.login input'); await i[0].fill('demo_admin'); await i[1].fill(PASS); await p3.click('.login button.pri'); await p3.waitForSelector('#view');
  await p3.evaluate(() => { location.hash = '#/profit'; }); await p3.waitForTimeout(1500);
  ok(await p3.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no overflow (phone)');
  await p3.screenshot({ path: OUT + '/profit-m.jpg', type: 'jpeg', quality: 80 });
  await ctx3.close();
  // everyone else is refused, in the UI too
  const fin = await b.newContext({ viewport: { width: 1000, height: 700 }, locale: 'ar' }); const pf = await fin.newPage();
  await pf.goto(BASE + '/'); await pf.waitForSelector('.login input'); i = await pf.$$('.login input'); await i[0].fill('demo_fin'); await i[1].fill(PASS); await pf.click('.login button.pri'); await pf.waitForSelector('#view');
  const links = await pf.$$eval('nav a', (a) => a.map((x) => x.getAttribute('href'))); ok(!links.includes('#/profit'), 'finance manager: no Profit menu');
  await pf.evaluate(() => { location.hash = '#/profit'; }); await pf.waitForTimeout(500); ok(await pf.evaluate(() => /ليست لديك صلاحية/.test(document.querySelector('#view').innerText)), 'finance manager: Profit screen refused by URL');
  await b.close();
  if (fails.length) { console.log('\nFAILED: ' + fails.join('; ')); process.exit(1); }
  console.log('\nPROFIT E2E OK');
})().catch((e) => { console.error(e); process.exit(1); });
