// Browser test (Playwright). Not part of `npm test` because it needs a running server with DEMO data and a browser:
//   npm run cli -- seed-demo   (DEMO_PASSWORD=... to choose the password)   then   MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... SHOTS_DIR=./shots node tests/e2e/fueling-flow.cjs
// Requires: npm i -D playwright && npx playwright install chromium   (already available in some CI images)
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD to the password used for seed-demo'); process.exit(2); }
const OUT = process.env.SHOTS_DIR || require('os').tmpdir();
require('fs').mkdirSync(OUT, { recursive: true });
const PNG = OUT + '/pump.png', PNGU = OUT + '/pump-u.png';
require('fs').writeFileSync(PNG, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
const { chromium } = require('playwright');
const base = BASE; 
(async () => {
  const lg = await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'demo_admin', password: PASS, deviceUid: 'e2e-admin-0001', app: 'staff' }) })).json();
  const veh = await (await fetch(base + '/api/vehicles', { headers: { authorization: 'Bearer ' + lg.token } })).json();
  const v = veh.find((x) => x.plate_no === 'DEMO-DWN-103'); const qr = (await (await fetch(base + '/api/vehicles/' + v.id + '/qr', { headers: { authorization: 'Bearer ' + lg.token } })).json()).manualCode;
  console.log('qr', qr.slice(0, 12) + '…');
  const browser = await chromium.launch(); const problems = [];
  const w = await browser.newContext({ viewport: { width: 420, height: 900 }, locale: 'en' }); const sp = await w.newPage();
  const d = await browser.newContext({ viewport: { width: 390, height: 780 } }); const dp = await d.newPage();
  for (const [p, n] of [[sp, 'staff'], [dp, 'driver']]) { p.on('pageerror', (e) => problems.push(`${n} pageerror ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error' && !/status of (40|50)/.test(m.text())) problems.push(`${n} console ${m.text()}`); }); }
  sp.on('response', (r) => { if (r.status() >= 400) problems.push(`staff HTTP ${r.status()} ${r.url().replace(base,'')}`); });
  dp.on('response', (r) => { if (r.status() >= 400) problems.push(`driver HTTP ${r.status()} ${r.url().replace(base,'')}`); });
  const txt = async (p, sel = 'body') => (await p.$eval(sel, (e) => e.innerText)).replace(/\n+/g, ' | ').slice(0, 400);
  // driver login first
  await dp.goto(base + '/driver/'); await dp.waitForSelector('.login input'); let i = await dp.$$('.login input'); await i[0].fill('demo_driver_dwn'); await i[1].fill(PASS); await dp.click('.login button.pri'); await dp.waitForTimeout(1500);
  // switch driver language through the UI to French, check, then Chinese, then back to Arabic
  for (const [code, name] of [['fr', 'Français'], ['zh', '中文'], ['ru', 'Русский'], ['es', 'Español'], ['en', 'English'], ['ar', 'العربية']]) {
    await dp.click('#langbtn'); await dp.waitForTimeout(200); await dp.click(`.modal button[lang=${code}], [role=dialog] button[lang=${code}], button[lang=${code}]`); await dp.waitForTimeout(600);
    const info = await dp.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang }));
    console.log('driver lang', code, JSON.stringify(info), '→', await txt(dp, '.top, header'));
    if (code === 'zh' || code === 'fr') await dp.screenshot({ path: `${OUT}/driver-home-${code}.png` });
  }
  await dp.click('#langbtn'); await dp.click('button[lang=en]'); await dp.waitForTimeout(500);
  // station worker
  await sp.goto(base + '/'); await sp.waitForSelector('.login input'); i = await sp.$$('.login input'); await i[0].fill('demo_dwn_w1'); await i[1].fill(PASS); await sp.click('.login button.pri'); await sp.waitForSelector('#view');
  await sp.evaluate(() => { location.hash = '#/station'; }); await sp.waitForTimeout(800);
  console.log('STATION step1:', await txt(sp, '#view'));
  await sp.fill('#view input', qr); await sp.click('#view button.pri'); await sp.waitForTimeout(1200);
  console.log('STATION step2:', await txt(sp, '#view')); await sp.screenshot({ path: `${OUT}/station-step2.png` });
  const el = await sp.$$('#view input, #view select'); console.log('fields', await Promise.all(el.map(async (e) => (await e.getAttribute('type')) + ':' + (await e.evaluate((n) => n.tagName)))));
  await sp.fill('#view input[type=number]', '30'); await sp.click('#view button.pri'); await sp.waitForTimeout(1500);
  console.log('STATION after authorize:', await txt(sp, '#view'));
  const nums = await sp.$$('#view input[type=number]');
  const before = Number(await nums[1].inputValue()); console.log('pump before', before);
  await nums[2].fill(String(before + 30));
  require('fs').writeFileSync(PNGU, Buffer.concat([require('fs').readFileSync(PNG), require('crypto').randomBytes(16)]));
  await sp.setInputFiles('#view input[type=file]', PNGU);
  await sp.screenshot({ path: `${OUT}/station-step3.png`, fullPage: true });
  await sp.click('#view button.pri'); await sp.waitForTimeout(1800);
  console.log('STATION step4:', await txt(sp, '#view'));
  await dp.reload(); await dp.waitForTimeout(1800);
  console.log('DRIVER:', await txt(dp, 'body'));
  await dp.screenshot({ path: `${OUT}/driver-pending.png` });
  console.log('driver buttons', await dp.$$eval('button', (b) => b.map((x) => x.innerText)));
  const otp = (await txt(dp, 'body')).match(/\b(\d{6})\b/)[1]; console.log('OTP from driver app:', otp);
  await sp.fill('#view input.big', otp); await sp.click('#view button.pri'); await sp.waitForTimeout(1500);
  console.log('toast:', await sp.$$eval('.toast', (e) => e.map((x) => x.innerText)));
  const tx = await (await fetch(base + '/api/fuel/transactions', { headers: { authorization: 'Bearer ' + lg.token } })).json();
  console.log('tx', tx.map((x) => `${x.tx_no} ${x.status} ${x.liters}L ${x.value} ${x.plate_no}`));
  const wl = await (await fetch(base + '/api/wallets', { headers: { authorization: 'Bearer ' + lg.token } })).json();
  console.log('wallet DWN diesel', wl.filter((w) => w.station_code === 'ST-DWN' && w.fuel_code === 'DIESEL').map((w) => `fin=${w.financial_balance} reserved=${w.reserved_liters}`));
  await dp.reload(); await dp.waitForTimeout(1200); console.log('DRIVER after:', await txt(dp, 'body'));
  await browser.close(); console.log(problems.length ? problems.join('\n') : 'no js problems');
})();
