// Browser test (Playwright): temporary passwords force a change in both apps.
//   npm run cli -- seed-demo   then   MFA_ENFORCE=false npm start
//   BASE_URL=http://localhost:8080 DEMO_PASSWORD=... node tests/e2e/password-change.cjs
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const PASS = process.env.DEMO_PASSWORD;
if (!PASS) { console.error('Set DEMO_PASSWORD to the password used for seed-demo'); process.exit(2); }
const rnd = () => Math.random().toString(36).slice(2, 8);

(async () => {
  const lg = await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'demo_admin', password: PASS, deviceUid: 'e2e-pw-admin', app: 'staff' }) })).json();
  const api = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + lg.token }, body: JSON.stringify(body) }).then((r) => r.json());
  const ref = await (await fetch(BASE + '/api/ref', { headers: { authorization: 'Bearer ' + lg.token } })).json();
  const staffU = 'e2e_staff_' + rnd(), drvU = 'e2e_drv_' + rnd(), TEMP = 'Temp-Passw0rd!z', NEW = 'Brand-New-Pw-2026';
  await api('/api/users', { username: staffU, password: TEMP, fullName: 'E2E Staff', roleCodes: ['read_only'] });
  await api('/api/drivers', { username: drvU, password: TEMP, fullName: 'E2E Driver', phone: '+9647222222222', governorateId: ref.governorates[0].id });

  const browser = await chromium.launch(); const problems = [];
  for (const [name, path, user, expectAfter] of [['staff', '/', staffU, '.top'], ['driver', '/driver/', drvU, '#langbtn']]) {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } }); const p = await ctx.newPage();
    p.on('pageerror', (e) => problems.push(`${name} pageerror ${e.message}`));
    await p.goto(BASE + path); await p.waitForSelector('.login input');
    let i = await p.$$('.login input'); await i[0].fill(user); await i[1].fill(TEMP); await p.click('.login button.pri');
    await p.waitForSelector('.login input[autocomplete=new-password]', { timeout: 8000 });
    console.log(name, 'forced-change screen:', (await p.innerText('.login h1')).trim());
    const f = await p.$$('.login input'); // current, new, confirm
    await f[0].fill(TEMP); await f[1].fill(NEW); await f[2].fill(NEW + 'x'); await p.click('.login button.pri'); await p.waitForTimeout(600);
    if (!(await p.$('.login input[autocomplete=new-password]'))) problems.push(`${name}: mismatched confirmation was accepted`);
    await f[2].fill(NEW); await p.click('.login button.pri'); await p.waitForTimeout(1500);
    if (await p.$('.login input[autocomplete=new-password]')) problems.push(`${name}: still on the change screen after a valid change`);
    else console.log(name, 'after change ->', (await p.innerText('body')).replace(/\n+/g, ' | ').slice(0, 120));
    await p.screenshot({ path: (process.env.SHOTS_DIR || require('os').tmpdir()) + `/pwchange-${name}.png` });
    await ctx.close();
  }
  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'NO PROBLEMS');
})();
