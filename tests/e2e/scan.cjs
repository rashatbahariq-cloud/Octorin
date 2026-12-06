// Camera-scan browser test: a REAL getUserMedia stream (Chromium fake camera fed with a recorded MJPEG of the vehicle label) read by the
// bundled jsQR decoder with BarcodeDetector removed (= iPhone Safari / Firefox), plus the "read from photo" path.
//   BASE_URL=http://localhost:3939 DEMO_PASSWORD=... node tests/e2e/scan.cjs
const BASE = process.env.BASE_URL || 'http://localhost:3939';
const PASS = process.env.DEMO_PASSWORD; if (!PASS) { console.error('Set DEMO_PASSWORD'); process.exit(2); }
const fs = require('fs'), os = require('os'), path = require('path');
const { chromium } = require('playwright');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
const fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };

async function api(method, url, token, body) {
  const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
(async () => {
  const adm = await api('POST', '/api/auth/login', null, { username: 'demo_admin', password: PASS, deviceUid: 'scan-test-admin-01', app: 'staff' });
  const vehicles = await api('GET', '/api/vehicles', adm.token);
  const v = vehicles.find((x) => x.status === 'active') || vehicles[0];
  const qr = await api('GET', `/api/vehicles/${v.id}/qr`, adm.token);
  ok(/^MRS1:/.test(qr.manualCode) && qr.svg.includes('<svg'), `vehicle ${v.plate_no}: QR payload ${qr.manualCode.slice(0, 12)}…`);

  // 1) render the label like a phone would see it and record 10 frames as MJPEG (concatenated JPEGs)
  const shot = await chromium.launch(); const sp = await shot.newPage({ viewport: { width: 640, height: 480 } });
  await sp.setContent(`<body style="margin:0;background:#ddd;display:flex;align-items:center;justify-content:center;height:100vh"><div style="width:300px;height:300px;background:#fff;padding:10px">${qr.svg.replace('<svg', '<svg width="300" height="300"')}</div>`);
  const frames = []; for (let i = 0; i < 10; i++) frames.push(await sp.screenshot({ type: 'jpeg', quality: 85 }));
  const photo = path.join(tmp, 'label.jpg'); fs.writeFileSync(photo, frames[0]);
  fs.writeFileSync(path.join(tmp, 'cam.mjpeg'), Buffer.concat(frames)); await shot.close();

  // 2) live camera path with BarcodeDetector removed -> jsQR
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${path.join(tmp, 'cam.mjpeg')}`] });
  const ctx = await b.newContext({ viewport: { width: 420, height: 860 }, locale: 'ar', permissions: ['camera'] });
  await ctx.addInitScript(() => { try { delete window.BarcodeDetector; } catch {} window.BarcodeDetector = undefined; });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(BASE + '/'); await p.waitForSelector('.login input');
  const inp = await p.$$('.login input'); await inp[0].fill('demo_krb_w1'); await inp[1].fill(PASS); await p.click('.login button.pri'); await p.waitForSelector('#view', { timeout: 15000 });
  await p.evaluate(() => { location.hash = '#/station'; }); await p.waitForSelector('button.gold', { timeout: 8000 });
  ok(await p.evaluate(() => !('BarcodeDetector' in window) || window.BarcodeDetector === undefined), 'BarcodeDetector unavailable (iPhone-like)');
  await p.click('button.gold');
  const t0 = Date.now();
  let found = false;
  try { await p.waitForFunction((plate) => document.querySelector('#view')?.innerText.includes(plate), v.plate_no, { timeout: 15000 }); found = true; } catch {}
  ok(found, `live camera → jsQR read the label and looked up ${v.plate_no} in ${Date.now() - t0} ms`);
  ok(await p.evaluate(() => !document.querySelector('video') || document.querySelector('video').classList.contains('hidden') || !document.querySelector('video').srcObject), 'camera stream released after the scan');

  // 3) read-from-photo path
  await p.evaluate(() => { location.hash = '#/account'; }); await p.waitForTimeout(300); await p.evaluate(() => { location.hash = '#/station'; }); await p.waitForSelector('input[type=file]', { state: 'attached', timeout: 8000 });
  await p.setInputFiles('input[type=file]', photo);
  let found2 = false; try { await p.waitForFunction((plate) => document.querySelector('#view')?.innerText.includes(plate), v.plate_no, { timeout: 8000 }); found2 = true; } catch {}
  ok(found2, 'read from photo → lookup succeeded');

  // 4) a photo with no QR gives a clear message, not a crash
  const blank = path.join(tmp, 'blank.jpg'); const bp = await b.newPage(); await bp.setContent('<body style="background:#888">x'); fs.writeFileSync(blank, await bp.screenshot({ type: 'jpeg' })); await bp.close();
  await p.evaluate(() => { location.hash = '#/account'; }); await p.waitForTimeout(300); await p.evaluate(() => { location.hash = '#/station'; }); await p.waitForSelector('input[type=file]', { state: 'attached' });
  await p.setInputFiles('input[type=file]', blank); await p.waitForTimeout(1200);
  ok(await p.evaluate(() => /QR/.test(document.body.innerText)), 'photo without a QR → friendly message');
  ok(errs.length === 0, 'no console/page errors' + (errs.length ? ': ' + errs[0] : ''));
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (fails.length) { console.log('\nFAILED: ' + fails.join('; ')); process.exit(1); }
  console.log('\nSCAN TESTS OK');
})().catch((e) => { console.error(e); process.exit(1); });
