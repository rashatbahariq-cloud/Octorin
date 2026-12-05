// Browser test (Playwright): a brand-new install with NO demo data. The owner signs in (forced password change),
// then every screen must render without errors, failed requests or raw translation keys even though nothing exists yet.
//   DATA_DIR=$(mktemp -d) BOOTSTRAP_ADMIN_PASSWORD='Owner-Temp-Passw0rd!' npm run cli -- bootstrap-admin owner "System Owner"
//   DATA_DIR=<same> MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 OWNER_PASSWORD='Owner-Temp-Passw0rd!' node tests/e2e/empty-install.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const TEMP = process.env.OWNER_PASSWORD;
if (!TEMP) { console.error('Set OWNER_PASSWORD (the bootstrap password)'); process.exit(2); }
const FINAL = 'Owner-Final-Passw0rd!2026';

(async () => {
  const browser = await chromium.launch();
  const problems = [];
  for (const [name, vp] of [['phone', { width: 390, height: 800 }], ['desktop', { width: 1366, height: 800 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const p = await ctx.newPage();
    let where = 'login';
    p.on('pageerror', (e) => problems.push(`[${name}/${where}] pageerror ${e.message}`));
    p.on('response', (r) => { if (r.status() >= 400 && !/\/api\/auth\/(login|password)/.test(r.url())) problems.push(`[${name}/${where}] HTTP ${r.status()} ${r.url().replace(BASE, '')}`); });
    await p.goto(BASE + '/'); await p.waitForSelector('.login input');
    const i = await p.$$('.login input');
    await i[0].fill('owner'); await i[1].fill(name === 'phone' ? TEMP : FINAL);
    await p.click('.login button.pri');
    if (name === 'phone') {
      await p.waitForFunction(() => document.querySelectorAll('input[type=password]').length === 3);
      const pw = await p.$$('input[type=password]');
      await pw[0].fill(TEMP); await pw[1].fill(FINAL); await pw[2].fill(FINAL);
      await p.click('form button.pri'); await p.waitForTimeout(1500);
    }
    await p.waitForSelector('#view');
    const routes = await p.$$eval('nav a[href^="#/"], aside a[href^="#/"], .nav a[href^="#/"]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
    if (routes.length < 15) problems.push(`[${name}] only ${routes.length} menu entries for the owner`);
    for (const r of routes) {
      where = r;
      await p.evaluate((h) => { location.hash = h; }, r); await p.waitForTimeout(700);
      const txt = await p.evaluate(() => (document.querySelector('#view') || {}).innerText || '');
      if (!txt.trim()) problems.push(`[${name}/${r}] empty screen`);
      if (/\b(undefined|NaN|\[object Object\])\b/.test(txt)) problems.push(`[${name}/${r}] bad text: ${txt.match(/\b(undefined|NaN|\[object Object\])\b/)[0]}`);
      if (/\b[a-z]+\.[A-Za-z]+\b/.test(txt.replace(/\S+@\S+/g, '')) && /(^|\s)(nav|err|common|f|st|v|d|set|rl|imp)\.[A-Za-z]+/.test(txt)) problems.push(`[${name}/${r}] raw translation key`);
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      if (overflow) problems.push(`[${name}/${r}] horizontal overflow`);
    }
    console.log(`${name}: ${routes.length} screens visited`);
    await ctx.close();
  }
  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'NO PROBLEMS');
})();
