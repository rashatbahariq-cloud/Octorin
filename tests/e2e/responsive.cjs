// Browser test (Playwright). Not part of `npm test` because it needs a running server with DEMO data and a browser:
//   npm run cli -- seed-demo   (DEMO_PASSWORD=... to choose the password)   then   MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... SHOTS_DIR=./shots node tests/e2e/responsive.cjs
// Requires: npm i -D playwright && npx playwright install chromium   (already available in some CI images)
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD to the password used for seed-demo'); process.exit(2); }
const OUT = process.env.SHOTS_DIR || require('os').tmpdir();
require('fs').mkdirSync(OUT, { recursive: true });
const { chromium } = require('playwright');
const base = BASE;

const routes = ['dashboard','station','offline','shifts','transactions','vehicles','drivers','stations','prices','wallets','funding','accounting','cycles','clearing','approvals','alerts','disputes','visitors','reports','users','devices','settings','audit','account'];
(async () => {
  const browser = await chromium.launch();
  const problems = [];
  for (const [name, vp] of [['desktop', { width: 1366, height: 800 }], ['mobile', { width: 390, height: 780 }]]) {
    const ctx = await browser.newContext({ viewport: vp, locale: 'ar', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`[${name}] console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/auth/login')) problems.push(`[${name}] HTTP ${r.status()} ${r.url()}`); });
    await page.goto(base + '/');
    await page.waitForSelector('.login input');
    await page.screenshot({ path: `${OUT}/${name}-login.png` });
    const inputs = await page.$$('.login input');
    await inputs[0].fill('demo_admin'); await inputs[1].fill(PASS);
    await page.click('.login button.pri');
    await page.waitForSelector('#view', { timeout: 15000 });
    for (const r of routes) {
      await page.evaluate((id) => { location.hash = '#/' + id; }, r);
      await page.waitForTimeout(700);
      const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      if (ov.sw > ov.cw + 1) problems.push(`[${name}] overflow on ${r}: ${ov.sw} > ${ov.cw}`);
      const txt = await page.$eval('#view', (e) => e.innerText);
      if (/\b(st|err|nav|f|common|dash)\.[a-zA-Z_]+\b/.test(txt)) problems.push(`[${name}] raw i18n key on ${r}: ${(txt.match(/\b(st|err|nav|f|common|dash)\.[a-zA-Z_]+\b/)||[])[0]}`);
      if (['dashboard','station','transactions','prices','cycles'].includes(r)) await page.screenshot({ path: `${OUT}/${name}-${r}.png` });
    }
    // language switch to English then back
    await ctx.close();
  }
  // driver
  for (const [name, vp] of [['mobile', { width: 390, height: 780 }], ['desktop', { width: 1366, height: 800 }]]) {
    for (const lang of ['ar','en','fr','es','ru','zh']) {
      const ctx = await browser.newContext({ viewport: vp, locale: lang });
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') problems.push(`[driver ${name} ${lang}] console: ${m.text()}`); });
      page.on('pageerror', (e) => problems.push(`[driver ${name} ${lang}] pageerror: ${e.message}`));
      await page.goto(base + '/driver/');
      await page.waitForSelector('.login input');
      const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, dir: document.documentElement.dir, lang: document.documentElement.lang }));
      if (ov.sw > ov.cw + 1) problems.push(`[driver ${name} ${lang}] overflow ${ov.sw}>${ov.cw}`);
      if (name === 'mobile') await page.screenshot({ path: `${OUT}/driver-login-${lang}.png` });
      if (lang === 'ar') {
        const inputs = await page.$$('.login input');
        await inputs[0].fill('demo_driver_krb'); await inputs[1].fill(PASS);
        await page.click('.login button.pri');
        await page.waitForTimeout(1800);
        await page.screenshot({ path: `${OUT}/driver-home-${name}.png` });
        const ov2 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
        if (ov2.sw > ov2.cw + 1) problems.push(`[driver ${name} home] overflow`);
      }
      console.log(`driver ${name} ${lang}: dir=${ov.dir} lang=${ov.lang}`);
      await ctx.close();
    }
  }
  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'NO PROBLEMS');
})();
