// Browser test (Playwright). Not part of `npm test` because it needs a running server with DEMO data and a browser:
//   npm run cli -- seed-demo   (DEMO_PASSWORD=... to choose the password)   then   MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... SHOTS_DIR=./shots node tests/e2e/offline-reload.cjs
// Requires: npm i -D playwright && npx playwright install chromium   (already available in some CI images)
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD to the password used for seed-demo'); process.exit(2); }
const OUT = process.env.SHOTS_DIR || require('os').tmpdir();
require('fs').mkdirSync(OUT, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 420, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  await p.goto(BASE + '/');
  await p.waitForSelector('.login input');
  const i = await p.$$('.login input');
  await i[0].fill('demo_krb_w1');
  await i[1].fill(PASS);
  await p.click('.login button.pri');
  await p.waitForSelector('#view');
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForTimeout(2500);
  const cached = await p.evaluate(async () => (await (await caches.open('mrs-shell-v13')).keys()).length);
  console.log('cached entries', cached);
  await ctx.setOffline(true);
  await p.reload();
  await p.waitForTimeout(2500);
  console.log('offline reload ->', (await p.evaluate(() => document.body.innerText)).replace(/\n+/g, ' | ').slice(0, 260));
  await p.evaluate(() => { location.hash = '#/offline'; });
  await p.waitForTimeout(1500);
  console.log('offline #/offline ->', (await p.evaluate(() => (document.querySelector('#view') || {}).innerText || 'NO VIEW')).replace(/\n+/g, ' | ').slice(0, 300));
  await p.screenshot({ path: OUT + '/offline-view.png' });
  console.log(errs.length ? errs.join('\n') : 'no page errors');
  await b.close();
})();
