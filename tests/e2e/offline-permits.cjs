// Browser test (Playwright): the operations manager issues and revokes an offline permit through the UI.
//   npm run cli -- seed-demo   then   MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... node tests/e2e/offline-permits.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD to the password used for seed-demo'); process.exit(2); }

(async () => {
  // a station device must exist (it registers at first sign-in)
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'demo_krb_w1', password: PASS, deviceUid: 'e2e-permit-device-0001', deviceLabel: 'E2E Karbala tablet', app: 'staff' }) });
  const browser = await chromium.launch(); const problems = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push('pageerror ' + e.message));
  p.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.url().replace(BASE, '')}`); });
  p.on('dialog', (d) => d.accept());
  await p.goto(BASE + '/'); await p.waitForSelector('.login input');
  const i = await p.$$('.login input'); await i[0].fill('demo_ops'); await i[1].fill(PASS); await p.click('.login button.pri'); await p.waitForSelector('#view');
  await p.evaluate(() => { location.hash = '#/permits'; }); await p.waitForTimeout(1000);
  console.log('screen:', (await p.innerText('#view h1')).trim());
  await p.click('#view button.pri'); await p.waitForSelector('.modal select, [role=dialog] select', { timeout: 5000 });
  const dlg = await p.$('.modal, [role=dialog]');
  const sels = await dlg.$$('select');
  // device: pick the one we registered; vehicle: first KRB plate
  await sels[0].selectOption({ label: /E2E Karbala tablet/ }).catch(async () => { await sels[0].selectOption({ index: 0 }); });
  const opts = await sels[1].$$eval('option', (o) => o.map((x) => ({ v: x.value, t: x.textContent })));
  const krb = opts.find((o) => /KRB/.test(o.t)); await sels[1].selectOption(krb.v); await p.waitForTimeout(800);
  const stOpts = await sels[3].$$eval('option', (o) => o.map((x) => ({ v: x.value, t: x.textContent })));
  await sels[3].selectOption(stOpts[0].v);
  const nums = await dlg.$$('input[type=number]'); await nums[0].fill('40'); await nums[1].fill('2'); await nums[2].fill('24');
  await p.screenshot({ path: (process.env.SHOTS_DIR || require('os').tmpdir()) + '/permit-form.png' });
  await dlg.$$eval('button', (b) => b.find((x) => x.classList.contains('pri')).click()); await p.waitForTimeout(1500);
  const body = (await p.innerText('#view')).replace(/\n+/g, ' | ');
  console.log('after issue:', body.slice(0, 220));
  if (!/KRB/.test(body)) problems.push('issued permit is not listed');
  await p.click('#view button.bad'); await p.waitForTimeout(1200);
  const after = (await p.innerText('#view')).replace(/\n+/g, ' | ');
  console.log('after revoke:', after.slice(0, 200));
  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'NO PROBLEMS');
})();
