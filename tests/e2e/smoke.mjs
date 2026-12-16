// End-to-end smoke test against a running production build (npm run build && npm start).
// Usage: BASE=http://localhost:3100 ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/e2e/smoke.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE ?? 'http://localhost:3100';
const shots = process.env.SHOTS;
const fail = (m) => { console.error('FAIL:', m); process.exitCode = 1; };
const ok = (m) => console.log('ok  -', m);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ar-IQ' });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const H = { origin: BASE, 'content-type': 'application/json' };
const post = async (u, body) => { const r = await ctx.request.post(BASE + u, { data: body, headers: H }); const j = await r.json(); if (!r.ok()) throw new Error(`${u}: ${JSON.stringify(j)}`); return j; };
const get = async (u) => (await ctx.request.get(BASE + u)).json();

// unauthenticated access is refused and the API is closed
const anon = await fetch(BASE + '/api/orders'); anon.status === 401 ? ok('anonymous API call rejected (401)') : fail('anonymous API not 401: ' + anon.status);
const csrf = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); csrf.status >= 400 ? ok('malformed login rejected') : fail('login accepted empty body');

// login through the UI (Arabic, RTL default)
await page.goto(BASE + '/login');
(await page.getAttribute('html', 'dir')) === 'rtl' ? ok('Arabic RTL is the default') : fail('default is not RTL');
await page.fill('input[type=email]', process.env.ADMIN_EMAIL); await page.fill('input[type=password]', process.env.ADMIN_PASSWORD);
await page.click('button.btn-gold'); await page.waitForURL(BASE + '/', { timeout: 15000 }); ok('login → dashboard');
await page.waitForLoadState('networkidle'); await page.waitForTimeout(800);
if (shots) await page.screenshot({ path: `${shots}/dashboard-ar.png`, fullPage: true });

// reference data through the API (real products & stock; created by the test, not mocked in the app)
const meta = await get('/api/meta'); const div = meta.divisions[0]; const wh = meta.warehouses[0];
const sku = 'E2E' + Date.now();
const p = await post('/api/products', { sku, nameAr: 'منتج اختبار', nameEn: 'E2E product', divisionIds: [div.id], variants: [{ sku: sku + '-1', price: 25000, cost: 9000 }] });
await post('/api/inventory', { action: 'receive', variantId: p.variantIds[0], warehouseId: wh.id, qty: 5, unitCost: 9000, key: 'e2e-' + sku });

// create an order through the UI
await page.goto(BASE + '/orders/new');
await page.locator('select').first().selectOption(String(div.id));
await page.locator('select').nth(1).selectOption('website');
await page.locator('input').nth(0).fill('عميل اختبار'); await page.locator('input[inputmode=tel]').fill('07701234567');
await page.locator('select').last().selectOption({ index: 1 }).catch(() => {});
const sel = page.locator('form .card select').last(); await sel.waitFor();
await sel.selectOption({ label: new RegExp(sku).source }).catch(async () => { const opts = await sel.locator('option').allTextContents(); const i = opts.findIndex((t) => t.includes(sku)); await sel.selectOption({ index: i }); });
await page.click('button.btn-gold'); await page.waitForURL(/\/orders\/\d+$/, { timeout: 15000 }); ok('order created via UI');
const id = page.url().split('/').pop();
if (shots) await page.screenshot({ path: `${shots}/order-new.png`, fullPage: true });

// confirm → stock is reserved on the server
await page.getByRole('button', { name: /تأكيد|Confirm/ }).first().click(); await page.waitForTimeout(1200);
const det = await get('/api/orders/' + id); det.order.status === 'confirmed' ? ok('order confirmed') : fail('status ' + det.order.status);
const inv = await get('/api/inventory'); const row = inv.stock.find((s) => s.sku === sku + '-1');
Number(row.available) === 4 && Number(row.on_hand) === 5 ? ok('stock reserved: on hand 5, available 4') : fail('stock row ' + JSON.stringify(row));
// duplicate API submission with an API key → one order
const k = await post('/api/settings', { action: 'api-client', name: 'e2e-web' });
const apiPost = (b) => fetch(BASE + '/api/v1/orders', { method: 'POST', headers: { authorization: 'Bearer ' + k.key, 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const body = { externalId: 'web-' + sku, divisionId: div.id, customer: { name: 'Web', phone: '07709998877', governorate: 'Baghdad' }, items: [{ variantId: p.variantIds[0], qty: 1 }], paymentMethod: 'cod' };
const [r1, r2] = [await apiPost(body), await apiPost(body)];
r1.orderId && r1.orderId === r2.orderId && r2.duplicate ? ok('website order is idempotent') : fail('api dup ' + JSON.stringify([r1, r2]));
const badKey = await fetch(BASE + '/api/v1/catalog', { headers: { authorization: 'Bearer nope' } }); badKey.status === 401 ? ok('invalid API key rejected') : fail('bad key ' + badKey.status);
// every top-level page renders without a client error
for (const path of ['/', '/orders', '/products', '/inventory', '/customers', '/payments', '/finance', '/purchasing', '/marketing', '/settings', `/orders/${id}`]) {
  await page.goto(BASE + path); await page.waitForLoadState('networkidle'); const txt = await page.locator('main').innerText();
  /something went wrong|حدث خطأ/.test(txt) ? fail(`${path} shows an error: ${txt.slice(0, 120)}`) : ok(`page ${path} renders`);
}
if (shots) { await page.goto(BASE + `/orders/${id}`); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/order-detail.png`, fullPage: true }); await page.goto(BASE + '/inventory'); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/inventory.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 }); await page.goto(BASE + '/'); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/dashboard-mobile.png`, fullPage: true }); }
errors.length ? fail('browser errors: ' + [...new Set(errors)].slice(0, 5).join(' | ')) : ok('no browser console errors');
await browser.close();
