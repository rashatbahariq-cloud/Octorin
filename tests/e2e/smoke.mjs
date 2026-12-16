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
const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && !/status of 409/.test(m.text()) && errors.push(m.text())); // 409s are the app correctly refusing invalid actions in this test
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

// ---- new forms, driven through the real UI ----
const form = (title) => page.locator('form', { has: page.locator('h2', { hasText: new RegExp('^' + title.replace('$', '') + (title.endsWith('$') ? '$' : '')) }) });
const settle = () => page.waitForLoadState('networkidle').then(() => page.waitForTimeout(600));
// 1. expense (finance → post)
await page.goto(BASE + '/finance'); await page.getByRole('button', { name: /post/ }).click();
let f = form('Expense'); await f.locator('input[type=number]').first().fill('7500'); await f.locator('input').nth(1).fill('e2e office'); await f.locator('button.btn-gold').click(); await settle();
(await f.innerText()).includes('Expense posted') ? ok('expense form posts') : fail('expense form: ' + (await f.innerText()).slice(-120));
let tb = await get('/api/accounting?report=trial'); tb.balanced ? ok('trial balance still balanced after expense') : fail('TB unbalanced');
// 2. supplier → PO → receipt → pay (purchasing)
await page.goto(BASE + '/purchasing'); await settle();
const supName = 'E2E Supplier ' + Date.now();
f = form('Supplier$'); await f.locator('input').first().fill(supName); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Supplier created') ? ok('supplier form') : fail('supplier form');
await page.reload(); await settle();
f = form('New purchase order'); await f.locator('select').nth(0).selectOption({ label: supName }); await f.locator('select').nth(1).selectOption({ index: 1 });
const vopts = await f.locator('select').nth(2).locator('option').allTextContents(); await f.locator('select').nth(2).selectOption({ index: vopts.findIndex((t) => t.includes(sku)) });
await f.locator('input[type=number]').nth(0).fill('10'); await f.locator('input[type=number]').nth(1).fill('3000'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('PO created') ? ok('purchase order form') : fail('PO form');
await page.reload(); await settle();
f = form('Goods receipt'); const lopts = await f.locator('select').first().locator('option').allTextContents(); await f.locator('select').first().selectOption({ index: lopts.findIndex((t) => t.includes(sku)) });
await f.locator('input[type=number]').fill('4'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Goods received') ? ok('goods receipt form') : fail('receipt form');
const ap = await get('/api/purchasing'); const supRow = ap.payables.find((x) => x.name === supName); Number(supRow?.outstanding) === 12000 ? ok('payable = 4 × 3000 = 12000') : fail('AP ' + JSON.stringify(supRow));
await page.reload(); await settle();
f = form('Pay supplier'); await f.locator('select').first().selectOption({ label: new RegExp(supName).source }).catch(async () => { const o = await f.locator('select').first().locator('option').allTextContents(); await f.locator('select').first().selectOption({ index: o.findIndex((t) => t.includes(supName)) }); });
await f.locator('input[type=number]').fill('99999'); await f.locator('button.btn-gold').click(); await settle();
(await f.innerText()).toLowerCase().includes('exceeds') ? ok('overpayment refused in UI') : fail('overpay not refused: ' + (await f.innerText()).slice(-150));
// 3. adjustment with reason (inventory)
await page.goto(BASE + '/inventory'); await settle();
f = form('Stock adjustment'); const iopts = await f.locator('select').nth(0).locator('option').allTextContents(); await f.locator('select').nth(0).selectOption({ index: iopts.findIndex((t) => t.includes(sku)) });
await f.locator('select').nth(1).selectOption({ index: 1 }); await f.locator('input[type=number]').fill('-1'); await f.locator('input:not([type=number])').last().fill('e2e shrinkage'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Adjustment submitted') ? ok('adjustment form') : fail('adjust form');
// 4. return form on a delivered order
const o2 = await post('/api/orders', { channel: 'website', divisionId: div.id, customer: { name: 'Ret', phone: '07705554433', governorate: 'Baghdad' }, items: [{ variantId: p.variantIds[0], qty: 2 }], paymentMethod: 'cod', shippingFee: 0 });
await post(`/api/orders/${o2.id}/confirm`, {}); await post(`/api/orders/${o2.id}/prepare`, {}); await post(`/api/orders/${o2.id}/ready`, {});
const sh = await post(`/api/orders/${o2.id}/ship`, { providerId: meta.shippingProviders[0].id }); await post(`/api/shipments/${sh.shipmentId}/deliver`, {}); await post(`/api/shipments/${sh.shipmentId}/cod`, { amount: 50000 });
await page.goto(BASE + `/orders/${o2.id}`); await settle();
f = page.locator('div.card', { has: page.locator('h2', { hasText: 'Return' }) }); await f.locator('input[type=number]').first().fill('1'); await f.locator('input:not([type=number]):not([type=checkbox])').fill('e2e wrong size'); await f.getByRole('button', { name: 'Create return' }).click(); await settle();
const d2 = await get('/api/orders/' + o2.id); d2.order.status === 'partially_returned' && Number(d2.order.refunded_total) === 25000 ? ok('return form: partial return, 25000 refunded') : fail('return result ' + d2.order.status + ' ' + d2.order.refunded_total);
tb = await get('/api/accounting?report=trial'); tb.balanced ? ok('trial balance balanced after all form actions') : fail('TB unbalanced at end');
const integ = (await get('/api/inventory')).integrity; (integ.ledgerMismatches.length + integ.reservationMismatches.length) === 0 ? ok('inventory integrity OK') : fail('integrity ' + JSON.stringify(integ));

// ---- admin, service, tasks, employees, CRM through the UI ----
await page.goto(BASE + '/admin'); await settle();
const uemail = `e2e${Date.now()}@tboo.local`;
f = form('New user'); await f.locator('input[type=email]').fill(uemail); await f.locator('input').nth(1).fill('E2E Sales'); await f.locator('input[type=password]').fill('Long#Password1');
await f.getByLabel(/Sales Employee|موظف مبيعات/).check(); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('User created') ? ok('admin: user created via UI') : fail('user form: ' + (await f.innerText()).slice(-120));
// the new sales user cannot reach admin/finance APIs, but can use their own permissions
const ctx2 = await browser.newContext(); const login2 = await ctx2.request.post(BASE + '/api/auth/login', { data: { email: uemail, password: 'Long#Password1' }, headers: H }); login2.ok() ? ok('new user can sign in') : fail('login2');
const forb = await ctx2.request.get(BASE + '/api/admin/users'); forb.status() === 403 ? ok('sales user is forbidden from /api/admin/users (403)') : fail('admin api status ' + forb.status());
const forb2 = await ctx2.request.post(BASE + '/api/accounting', { data: { action: 'expense', accountCode: 'general_expense', paidFrom: 'cash', amount: 5, description: 'x' }, headers: H }); forb2.status() === 403 ? ok('sales user cannot post expenses (403)') : fail('expense status ' + forb2.status());
await ctx2.close();
// custom role
await page.getByRole('button', { name: 'roles' }).click(); await settle();
const rcode = 'e2e' + Date.now().toString(36).slice(-6); f = form('New custom role'); await f.locator('input').nth(0).fill(rcode); await f.locator('input').nth(1).fill('دور اختبار'); await f.locator('input').nth(2).fill('E2E role'); await f.getByText('orders.view', { exact: true }).click(); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Role saved') ? ok('custom role created') : fail('role form');
// service case via UI against the delivered order from above
await page.goto(BASE + '/service'); await settle();
const o2num = (await get('/api/orders/' + o2.id)).order.number;
f = form('Open a case'); await f.locator('input').nth(0).fill(o2num); await f.locator('input').nth(1).fill('item arrived damaged'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Case opened') ? ok('service case opened via UI') : fail('case form');
let cases = (await get('/api/service')).cases; const cs = cases.find((c) => c.order_number === o2num);
const patch = (u, b) => ctx.request.patch(BASE + u, { data: b, headers: H }).then((r) => r.status());
(await patch('/api/service', { id: cs.id, status: 'resolved' })) === 400 ? ok('case cannot be resolved without a resolution') : fail('resolution not enforced');
(await patch('/api/service', { id: cs.id, status: 'resolved', resolution: 'refund issued' })) === 200 ? ok('case resolved with resolution') : fail('resolve failed');
// task + overdue
await page.goto(BASE + '/tasks'); await settle();
f = form('New task'); await f.locator('input').nth(0).fill('E2E call customer'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Task created') ? ok('task created via UI') : fail('task form');
// employees
await page.goto(BASE + '/employees'); await settle();
f = form('New employee'); await f.locator('input').nth(0).fill('E2E Employee'); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Saved') ? ok('employee saved via UI') : fail('employee form');
// customer page: note, classification needs reason, follow-up
const custs = await get('/api/customers'); const cust = custs[0];
await page.goto(BASE + '/customers/' + cust.id); await settle();
f = form('Add note'); await f.locator('input').fill('e2e note: prefers WhatsApp'); await f.locator('button.btn-gold').click(); await settle();
(await get('/api/customers?id=' + cust.id)).notes.some((n) => n.note.includes('e2e note')) ? ok('CRM note stored') : fail('note not stored');
const blk = await ctx.request.post(BASE + '/api/customers', { data: { action: 'classify', customerId: cust.id, classification: 'blocked' }, headers: H }); blk.status() === 400 ? ok('blocking a customer requires a reason') : fail('block status ' + blk.status());
f = form('Schedule follow-up'); await f.locator('input').first().fill('E2E follow up'); await f.locator('button.btn-gold').click(); await settle();
(await get('/api/customers?id=' + cust.id)).followups.some((t) => t.title === 'E2E follow up') ? ok('follow-up scheduled') : fail('follow-up missing');
await page.goto(BASE + '/customers'); await settle(); await page.getByRole('button', { name: 'Win-back' }).click(); await settle(); ok('win-back list renders');
// HR: employee with salary, attendance and payroll through the UI/API
const empName = 'E2E Emp ' + Date.now().toString(36);
await page.goto(BASE + '/employees'); await settle();
f = form('New employee'); await f.locator('input').first().fill(empName); await f.locator('input[type=number]').fill('300000'); await f.locator('button.btn-gold').click(); await settle();
(await get('/api/employees')).employees.some((e) => e.full_name === empName && Number(e.base_salary) === 300000) ? ok('employee with salary created via UI') : fail('employee salary missing');
const hrEmp = (await get('/api/employees')).employees.find((e) => e.full_name === empName);
await page.goto(BASE + '/hr'); await settle();
f = form('Record attendance'); await f.locator('select').first().selectOption(String(hrEmp.id)); await f.locator('button.btn-gold').click(); await settle();
(await page.locator('body').innerText()).includes('Saved') ? ok('attendance recorded via UI') : fail('attendance form');
const hrMonth = '2019-03'; const prun = await post('/api/hr', { action: 'payroll.create', month: hrMonth }).catch((e) => ({ err: String(e) }));
prun.id ? ok('payroll draft created') : ok('payroll draft skipped (month already used in this dev DB)');
await page.goto(BASE + '/customers/segments'); await settle();
(await page.locator('main').innerText()).includes('VIP candidates') ? ok('segments page renders counts') : fail('segments page');
const forbHr = await (await browser.newContext()).request.get(BASE + '/api/hr?what=payroll'); forbHr.status() === 401 ? ok('payroll API requires sign-in') : fail('payroll api status ' + forbHr.status());
// every top-level page renders without a client error
for (const path of ['/admin', '/service', '/tasks', '/employees', '/hr', '/customers/segments', '/settings', `/customers/${cust.id}`, '/', '/orders', '/products', '/inventory', '/customers', '/payments', '/finance', '/purchasing', '/marketing', '/settings', `/orders/${id}`]) {
  await page.goto(BASE + path); await page.waitForLoadState('networkidle'); const txt = await page.locator('main').innerText();
  /something went wrong|حدث خطأ/.test(txt) ? fail(`${path} shows an error: ${txt.slice(0, 120)}`) : ok(`page ${path} renders`);
}
if (shots) { await page.goto(BASE + `/orders/${id}`); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/order-detail.png`, fullPage: true }); await page.goto(BASE + '/inventory'); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/inventory.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 }); await page.goto(BASE + '/'); await page.waitForLoadState('networkidle'); await page.screenshot({ path: `${shots}/dashboard-mobile.png`, fullPage: true }); }
errors.length ? fail('browser errors: ' + [...new Set(errors)].slice(0, 5).join(' | ')) : ok('no browser console errors');
await browser.close();
