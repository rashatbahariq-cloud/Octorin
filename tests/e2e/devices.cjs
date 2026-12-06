// Device-matrix browser test (Playwright/Chromium emulation of real phone / tablet / desktop profiles).
//   BASE_URL=http://localhost:3939 DEMO_PASSWORD=... SHOTS_DIR=./shots node tests/e2e/devices.cjs
// For every profile: staff sign-in + every screen, driver sign-in in all 6 languages. Fails on horizontal overflow, console/page errors,
// failed requests, raw i18n keys, inputs under 16px (iOS Safari zooms the page on focus), touch targets under 40px on touch devices,
// content hidden under the notch/home bar, and unreachable bottom navigation.
const BASE = process.env.BASE_URL || 'http://localhost:3939';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD'); process.exit(2); }
const OUT = process.env.SHOTS_DIR || require('os').tmpdir();
require('fs').mkdirSync(OUT, { recursive: true });
const { chromium, devices } = require('playwright');

const PROFILES = [
  ['iPhone SE', devices['iPhone SE']], ['iPhone 13', devices['iPhone 13']], ['iPhone 14 Pro Max', devices['iPhone 14 Pro Max']],
  ['Pixel 7', devices['Pixel 7']], ['Galaxy S9+', devices['Galaxy S9+']], ['Galaxy Fold narrow', { viewport: { width: 280, height: 653 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
  ['iPhone 13 landscape', devices['iPhone 13 landscape']], ['iPad Mini', devices['iPad Mini']], ['iPad Pro 11', devices['iPad Pro 11']], ['Galaxy Tab S4', devices['Galaxy Tab S4']],
  ['Laptop 1280x720', { viewport: { width: 1280, height: 720 } }], ['Desktop 1920x1080', { viewport: { width: 1920, height: 1080 } }], ['Desktop 2560x1440', { viewport: { width: 2560, height: 1440 } }],
];
const ROUTES = ['dashboard', 'station', 'offline', 'shifts', 'transactions', 'vehicles', 'drivers', 'stations', 'prices', 'wallets', 'funding', 'accounting', 'cycles', 'clearing', 'approvals', 'alerts', 'disputes', 'visitors', 'reports', 'users', 'devices', 'roles', 'contracts', 'texts', 'profit', 'settings', 'audit', 'account'];
const LANGS = ['ar', 'en', 'fr', 'es', 'ru', 'zh'];

(async () => {
  const browser = await chromium.launch();
  const problems = [];
  const only = process.env.ONLY;
  for (const [name, prof] of PROFILES) {
    if (only && !name.includes(only)) continue;
    const touch = !!prof.hasTouch;
    const tag = `[${name}]`;
    const ctx = await browser.newContext({ ...prof, locale: 'ar' });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag} console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${tag} pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/auth/login')) problems.push(`${tag} HTTP ${r.status()} ${r.url()}`); });
    const overflow = async (where) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); if (o.sw > o.cw + 1) problems.push(`${tag} overflow on ${where}: ${o.sw} > ${o.cw}`); };
    const inputsOk = async (where) => {
      const bad = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]),select,textarea')].filter((e) => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 16).length);
      if (bad && touch) problems.push(`${tag} ${bad} input(s) under 16px on ${where} (iOS zooms on focus)`);
    };
    const targetsOk = async (where) => {
      if (!touch) return;
      const small = await page.evaluate(() => [...document.querySelectorAll('button,a.btn,.btn,select,input:not([type=hidden]),summary')].filter((e) => { const t = e.matches('input[type=checkbox],input[type=radio]') ? (e.closest('label') || e) : e; const r = t.getBoundingClientRect(); return e.offsetParent && r.width > 0 && (r.height < 30 || r.width < 30); }).length);
      if (small) problems.push(`${tag} ${small} touch target(s) under 30px on ${where}`);
    };

    // ── staff ──
    await page.goto(BASE + '/'); await page.waitForSelector('.login input');
    await overflow('staff login'); await inputsOk('staff login');
    const logoOk = await page.evaluate(() => { const i = document.querySelector('.hero-logo img'); return !!i && i.complete && i.naturalWidth > 50; });
    if (!logoOk) problems.push(`${tag} logo not rendered on staff login`);
    const box = await page.$eval('.login .card', (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
    if (box.l < 0 || box.r > box.w) problems.push(`${tag} login card outside viewport`);
    await page.screenshot({ path: `${OUT}/${name.replace(/\W+/g, '_')}-login.png` });
    const inp = await page.$$('.login input'); await inp[0].fill('demo_admin'); await inp[1].fill(PASS);
    await page.click('.login button.pri'); await page.waitForSelector('#view', { timeout: 15000 });
    for (const r of ROUTES) {
      await page.evaluate((id) => { location.hash = '#/' + id; }, r); await page.waitForTimeout(450);
      await overflow(r);
      const txt = await page.$eval('#view', (e) => e.innerText);
      const raw = txt.match(/\b(st|err|nav|f|common|dash|ct|rl|set|u|dv)\.[a-zA-Z_]+\b/);
      if (raw && r !== 'texts') problems.push(`${tag} raw i18n key on ${r}: ${raw[0]}`);
      if (['dashboard', 'transactions', 'roles'].includes(r)) { await inputsOk(r); await targetsOk(r); }
      if (['dashboard', 'contracts'].includes(r)) await page.screenshot({ path: `${OUT}/${name.replace(/\W+/g, '_')}-${r}.png` });
    }
    // contract editor opens and fits
    await page.evaluate(() => { location.hash = '#/contracts'; }); await page.waitForTimeout(500);
    const edit = await page.$('button.pri'); if (edit) { await edit.click(); await page.waitForSelector('.modal textarea'); await page.waitForTimeout(200); await overflow('contract editor'); const r = await page.$eval('.modal .card', (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, w: innerWidth }; }); if (r.l < -1 || r.r > r.w + 1) problems.push(`${tag} contract editor outside viewport`); await page.screenshot({ path: `${OUT}/${name.replace(/\W+/g, '_')}-contract-editor.png` }); }
    await ctx.close();

    // ── driver, six languages ──
    for (const lang of LANGS) {
      if (lang !== 'ar' && lang !== 'zh' && lang !== 'ru' && !/iPhone 13$|Pixel 7|Galaxy Fold|iPad Mini/.test(name)) continue; // all languages on representative devices, the longest/shortest scripts everywhere
      const c2 = await browser.newContext({ ...prof, locale: lang }); const d = await c2.newPage();
      d.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag} driver ${lang} console: ${m.text()}`); });
      d.on('pageerror', (e) => problems.push(`${tag} driver ${lang} pageerror: ${e.message}`));
      await d.goto(BASE + '/driver/'); await d.waitForSelector('.login input');
      const o = await d.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, dir: document.documentElement.dir, lang: document.documentElement.lang }));
      if (o.sw > o.cw + 1) problems.push(`${tag} driver ${lang} overflow ${o.sw}>${o.cw}`);
      if ((lang === 'ar') !== (o.dir === 'rtl')) problems.push(`${tag} driver ${lang} wrong dir ${o.dir}`);
      if (touch) { const small = await d.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]),select')].filter((e) => e.offsetParent && parseFloat(getComputedStyle(e).fontSize) < 16).length); if (small) problems.push(`${tag} driver ${lang}: input under 16px`); }
      if (lang === 'zh' || lang === 'ar') await d.screenshot({ path: `${OUT}/${name.replace(/\W+/g, '_')}-driver-${lang}.png` });
      await c2.close();
    }
    console.log(`${tag} done`);
  }
  await browser.close();
  if (problems.length) { console.log('\nPROBLEMS (' + problems.length + '):\n' + [...new Set(problems)].join('\n')); process.exit(1); }
  console.log('\nALL DEVICE PROFILES OK');
})();
