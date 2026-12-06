// A custom role created by an admin gets its own interface: lands on its configured screen and its menu shows only what its permissions allow.
//   BASE_URL=http://localhost:3939 DEMO_PASSWORD=... node tests/e2e/role-landing.cjs
const BASE = process.env.BASE_URL || 'http://localhost:3939';
const PASS = process.env.DEMO_PASSWORD; if (!PASS) { console.error('Set DEMO_PASSWORD'); process.exit(2); }
const { chromium, devices } = require('playwright');
const fails = []; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
async function api(method, url, token, body) { const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; }
(async () => {
  const adm = (await api('POST', '/api/auth/login', null, { username: 'demo_admin', password: PASS, deviceUid: 'role-landing-admin-01', app: 'staff' })).body.token;
  const code = 'clerk_' + Math.random().toString(36).slice(2, 7), user = code + '_u', pw = 'Clerk-Passw0rd!' + code;
  ok((await api('POST', '/api/roles', adm, { code, nameAr: 'كاتب أسعار', nameEn: 'Price clerk', landing: 'prices', permissions: ['master.read', 'prices.create'] })).status === 200, 'custom role created');
  const mk = await api('POST', '/api/users', adm, { username: user, password: pw, fullName: 'Clerk Test', roleCodes: [code] });
  ok(mk.status === 200, 'user with the custom role created');
  const b = await chromium.launch(); const ctx = await b.newContext({ ...devices['iPhone 13'], locale: 'ar' }); const p = await ctx.newPage();
  await p.goto(BASE + '/'); await p.waitForSelector('.login input');
  const i = await p.$$('.login input'); await i[0].fill(user); await i[1].fill(pw); await p.click('.login button.pri');
  // temporary password: must change first
  await p.waitForFunction(() => document.querySelectorAll('input[type=password]').length === 3, null, { timeout: 15000 });
  const pws = await p.$$('input[type=password]'); const np = pw + 'x1'; await pws[0].fill(pw); await pws[1].fill(np); await pws[2].fill(np); await p.click('form button.pri');
  await p.waitForSelector('#view', { timeout: 15000 }); await p.waitForTimeout(800);
  ok((await p.evaluate(() => location.hash)).includes('prices') || /prices/.test(await p.evaluate(() => document.querySelector('nav a.on')?.getAttribute('href') || '')), 'lands on the configured screen (prices)');
  await p.evaluate(() => document.querySelector('.burger')?.click());
  const links = await p.$$eval('nav a', (a) => a.map((x) => x.getAttribute('href')));
  console.log('menu:', links.join(' '));
  ok(links.includes('#/prices') && !links.includes('#/users') && !links.includes('#/roles') && !links.includes('#/audit'), 'menu contains only allowed screens');
  await p.evaluate(() => { location.hash = '#/roles'; }); await p.waitForTimeout(500);
  ok(await p.evaluate(() => /ليس لديك|غير مصرح|forbidden|صلاحية/i.test(document.querySelector('#view').innerText)), 'a forbidden screen is refused even by URL');
  // clean up
  const uid = (await api('GET', '/api/users', adm)).body.find((x) => x.username === user)?.id; if (uid) await api('PUT', `/api/users/${uid}/status`, adm, { status: 'disabled' });
  await b.close();
  if (fails.length) { console.log('\nFAILED: ' + fails.join('; ')); process.exit(1); }
  console.log('\nROLE LANDING OK');
})().catch((e) => { console.error(e); process.exit(1); });
