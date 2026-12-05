// Browser test (Playwright): the whole offline client path on a station device:
// PIN vault setup -> permit download -> network cut -> offline fill queued in IndexedDB -> reconnect -> automatic sync -> server holds the operation.
//   npm run cli -- seed-demo ; MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... node tests/e2e/offline-fill.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD'); process.exit(2); }
const J = { 'content-type': 'application/json' };
const api = async (method, url, token, body) => {
  const r = await fetch(BASE + url, { method, headers: { ...J, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const login = async (u, dev) => (await api('POST', '/api/auth/login', null, { username: u, password: PASS, deviceUid: dev, app: 'staff' })).body.token;
const png = () => Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), Buffer.from(String(Math.random()) + Date.now())]);
const countOutbox = (p) => p.evaluate(async () => {
  const dbs = await indexedDB.databases(); let n = 0;
  for (const d of dbs) {
    const db = await new Promise((r) => { const q = indexedDB.open(d.name); q.onsuccess = () => r(q.result); });
    for (const s of db.objectStoreNames) if (/outbox/i.test(s)) n += await new Promise((r) => { const q = db.transaction(s).objectStore(s).count(); q.onsuccess = () => r(q.result); });
  }
  return n;
});

(async () => {
  const problems = [], step = (m) => console.log('•', m);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push('pageerror ' + e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(BASE + '/'); await p.waitForSelector('.login input');
  const i = await p.$$('.login input'); await i[0].fill('demo_krb_w1'); await i[1].fill(PASS); await p.click('.login button.pri'); await p.waitForSelector('#view');
  const deviceUid = await p.evaluate(() => localStorage.getItem('mrs.device'));
  await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForTimeout(2000);

  // operations manager issues a permit for THIS device through the API
  const ops = await login('demo_ops', 'e2e-ops-dev-0001');
  const vehicles = (await api('GET', '/api/vehicles', ops)).body;
  const drivers = (await api('GET', '/api/drivers', ops)).body;
  const worker = await login('demo_krb_w1', deviceUid);
  const me = (await api('GET', '/api/auth/me', worker)).body;
  const veh = vehicles.find((v) => /KRB/.test(v.plate_no) && !v.is_visitor);
  const drv = drivers.find((d) => /krb/i.test(d.username || ''));
  if (!veh || !drv) { console.log('cannot pick vehicle/driver', !!veh, !!drv); process.exit(1); }
  const ref = (await api('GET', '/api/ref', ops)).body;
  const fuelTypeId = ref.fuelTypes.find((f) => f.code === veh.fuel_code).id;
  const now = new Date();
  const issue = await api('POST', '/api/offline/issue', ops, {
    deviceUid, vehicleId: veh.id, driverIds: [drv.id], stationId: me.stationId || (me.user && me.user.stationId), fuelTypeId,
    maxLiters: '40', maxUses: 2, validFrom: new Date(now - 60000).toISOString(), validTo: new Date(now.getTime() + 6 * 3600e3).toISOString() });
  step('permit issued: HTTP ' + issue.status + (issue.status === 200 ? '' : ' ' + JSON.stringify(issue.body)));
  if (issue.status !== 200) process.exit(1);

  // PIN vault + permit download (online)
  await p.evaluate(() => { location.hash = '#/offline'; }); await p.waitForSelector('#view input[type=password]');
  await p.fill('#view input[type=password]', '482915'); await p.click('#view button.pri'); await p.waitForTimeout(1500);
  step('after PIN setup: ' + (await p.innerText('#view')).replace(/\n+/g, ' | ').slice(0, 160));

  const plain = await p.evaluate(async () => {
    const dbs = await indexedDB.databases(); let hit = false;
    for (const d of dbs) {
      const db = await new Promise((r) => { const q = indexedDB.open(d.name); q.onsuccess = () => r(q.result); });
      for (const s of db.objectStoreNames) {
        const all = await new Promise((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
        if (JSON.stringify(all, (k, v) => (v instanceof ArrayBuffer ? '' : v)).includes('max_liters')) hit = true;
      }
    }
    return hit;
  });
  if (plain) problems.push('permit data is stored in plaintext in IndexedDB'); else step('vault holds no plaintext permit fields');

  // cut the network and fill
  await ctx.setOffline(true); step('network cut');
  await p.waitForSelector('#view input[type=number]');
  const nums = await p.$$('#view input[type=number]');
  await nums[0].fill('25'); await nums[1].fill('5000'); await nums[2].fill('5025');
  await p.setInputFiles('#view input[type=file]', { name: 'pump.png', mimeType: 'image/png', buffer: png() });
  const saveBtns = await p.$$('#view .card button.pri'); await saveBtns[saveBtns.length - 1].click(); await p.waitForTimeout(1500);
  step('after offline save: ' + (await p.innerText('#view')).replace(/\n+/g, ' | ').slice(-200));
  const outbox = await countOutbox(p); step('outbox rows while offline: ' + outbox);
  if (outbox < 1) problems.push('nothing queued in the outbox');

  // reconnect: automatic sync
  await ctx.setOffline(false); await p.evaluate(() => window.dispatchEvent(new Event('online'))); step('network restored');
  await p.waitForTimeout(5000);
  const outboxAfter = await countOutbox(p); step('outbox rows after reconnect: ' + outboxAfter);
  const tx = (await api('GET', '/api/fuel/transactions?q=' + encodeURIComponent(veh.plate_no), ops)).body;
  const list = Array.isArray(tx) ? tx : [];
  const mine = list.filter((t) => /offline/i.test(JSON.stringify(t)));
  step('server transactions for plate: ' + list.length + ', offline-flagged: ' + mine.length + ' ' + (mine[0] ? mine[0].status : ''));
  if (!mine.length) problems.push('server holds no offline transaction after reconnect');
  if (outboxAfter !== 0) problems.push('outbox not drained after reconnect');

  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'NO PROBLEMS');
})();
