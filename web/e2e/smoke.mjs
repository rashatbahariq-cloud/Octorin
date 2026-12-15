// End-to-end smoke test of both web apps against a RUNNING stack (API on :8080, Vite dev server on :5173, migrated empty database).
//   PLATFORM_ADMIN_EMAIL / PLATFORM_ADMIN_PASSWORD must already exist (npm run create-platform-admin in /backend).
//   node web/e2e/smoke.mjs   (SHOTS=/some/dir to keep screenshots)
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { generateSync } = require('/home/user/Octorin/backend/node_modules/otplib');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const SHOTS = process.env.SHOTS ?? '/tmp';
const ADMIN = { email: process.env.PLATFORM_ADMIN_EMAIL, password: process.env.PLATFORM_ADMIN_PASSWORD };
const code = `e2e-${Date.now().toString(36)}`; const OWNER_PW = 'Str0ng-Pass!e2e-42';
const browser = await chromium.launch();
const log = (m) => console.log(`✔ ${m}`);

async function enrolAndLogin(page, fill) {
  await fill();
  await page.getByRole('button', { name: 'دخول' }).click();
  // first login of an MFA-mandatory account → enrolment screen
  const secretInput = page.locator('input[readonly]').first();
  await secretInput.waitFor({ timeout: 8000 });
  const secret = await secretInput.inputValue();
  await page.getByLabel('الرمز').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'تفعيل' }).click();
  await page.getByText('تم تفعيل المصادقة الثنائية').waitFor();
  await page.getByLabel('كلمة المرور').fill(fill.password);
  await page.getByLabel('رمز المصادقة الثنائية').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'دخول' }).click();
  return secret;
}

// ------------------------------------------------------------------------------------------------ Developer Portal
const pctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
const portal = await pctx.newPage();
await portal.goto(`${BASE}/portal.html`);
const fillAdmin = async () => { await portal.getByLabel('البريد الإلكتروني').fill(ADMIN.email); await portal.getByLabel('كلمة المرور').fill(ADMIN.password); };
fillAdmin.password = ADMIN.password;
await enrolAndLogin(portal, fillAdmin);
await portal.getByRole('heading', { name: 'لوحة التشغيل' }).waitFor();
log('portal: login with mandatory MFA enrolment');
await portal.screenshot({ path: `${SHOTS}/portal-dashboard.png` });

await portal.getByRole('link', { name: 'المعامل (العملاء)' }).click();
await portal.getByRole('button', { name: 'إنشاء معمل جديد' }).click();
await portal.getByLabel('الرمز (لاتيني)').fill(code);
await portal.getByLabel('الاسم بالعربية').fill('معمل التجربة للبلاستيك');
await portal.getByLabel('اسم دخول المالك').fill('owner1');
await portal.getByLabel('اسم المالك').fill('مالك التجربة');
await portal.getByLabel('كلمة مرور مؤقتة (12+ حرفاً)').fill(OWNER_PW);
await portal.getByLabel('رسوم التأسيس').fill('1500000');
await portal.getByLabel('الترخيص السنوي').fill('1200000');
await portal.getByLabel('الصيانة الشهرية').fill('100000');
await portal.getByRole('button', { name: 'إنشاء', exact: true }).click();
await portal.getByRole('cell', { name: code, exact: true }).waitFor();
log('portal: plant created from the form');
await portal.getByRole('row', { name: new RegExp(code) }).getByRole('button', { name: 'فتح' }).click();
await portal.getByRole('button', { name: 'فاتورة ترخيص سنوي' }).click();
await portal.getByText('أُصدرت الفاتورة من مبالغ الاشتراك').waitFor();
await portal.getByRole('cell', { name: /^OCT-\d{4}-\d{6}$/ }).waitFor();
log('portal: invoice issued from subscription fees');
await portal.screenshot({ path: `${SHOTS}/portal-tenant.png`, fullPage: true });

// ------------------------------------------------------------------------------------------------ Owner Dashboard
const octx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
const owner = await octx.newPage();
await owner.goto(`${BASE}/`);
const fillOwner = async () => { await owner.getByLabel('رمز المعمل').fill(code); await owner.getByLabel('اسم المستخدم').fill('owner1'); await owner.getByLabel('كلمة المرور').fill(OWNER_PW); };
fillOwner.password = OWNER_PW;
const secret = await enrolAndLogin(owner, fillOwner);
await owner.getByRole('heading', { name: 'نظرة عامة' }).waitFor();
log('owner: login with mandatory MFA enrolment');

// seed master data through the same authenticated API the UI uses (browser context)
const api = (method, path, body) => owner.evaluate(async ([method, path, body]) => {
  const s = JSON.parse(sessionStorage.getItem('octorin.owner.session'));
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${s.accessToken}` }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j)}`); return j;
}, [method, path, body]);
const today = new Date().toISOString().slice(0, 10);
const wh = await api('POST', '/v1/warehouses', { code: 'RAW', nameAr: 'مخزن المواد الخام', kind: 'raw' });
const cb = await api('POST', '/v1/cashboxes', { code: 'CB1', nameAr: 'الصندوق الرئيسي' });
const item = await api('POST', '/v1/items', { code: 'RUB', nameAr: 'مطاط', kind: 'raw_material', unitCode: 'kg' });
const cust = await api('POST', '/v1/customers', { code: 'C1', nameAr: 'شركة الفرات', creditLimit: '50000000' });
const sup = await api('POST', '/v1/suppliers', { code: 'S1', nameAr: 'مورد الشمال' });
await api('POST', '/v1/accounting/journal', { date: today, memo: 'رصيد افتتاحي', lines: [{ account: cb.account_id, debit: '20000000' }, { account: '3100', credit: '20000000' }] });
const po = await api('POST', '/v1/purchases', { supplierId: sup.id, warehouseId: wh.id, items: [{ itemId: item.id, qty: '5000', unitPrice: '500' }] });
await api('POST', `/v1/purchases/${po.id}/submit`); await api('POST', `/v1/purchases/${po.id}/approve`); await api('POST', `/v1/purchases/${po.id}/receive`, { lines: [{ lineNo: 1, qtyReceived: '5000' }] });
log('owner: master data + purchase cycle seeded (via API)');

// voice review flow through the UI: nothing is saved until approved
await owner.getByRole('link', { name: 'الإدخال الصوتي' }).click();
await owner.getByLabel('النص').fill('بعنا ألفين كيلو مطاط بسعر 850 واستلمنا نص المبلغ كاش');
await owner.getByRole('button', { name: 'تحليل' }).click();
await owner.getByRole('heading', { name: /المسودة/ }).waitFor();
assert.equal(await owner.getByRole('button', { name: 'اعتماد وحفظ' }).isDisabled(), true, 'cannot approve while the customer is missing');
await owner.getByText(/total=1700000/).waitFor();
await owner.getByLabel('الزبون').selectOption(cust.id);
await owner.screenshot({ path: `${SHOTS}/owner-voice-draft.png` });
assert.equal((await api('GET', '/v1/sales')).length, 0, 'nothing saved before approval');
await owner.getByRole('button', { name: 'اعتماد وحفظ' }).click();
await owner.getByText('تم الحفظ بعد اعتمادك').waitFor();
const sales = await api('GET', '/v1/sales'); assert.equal(sales.length, 1); assert.equal(Number(sales[0].total), 1700000); assert.equal(sales[0].input_source, 'voice');
log('owner: voice draft reviewed, completed and approved → invoice 1,700,000 saved');

await owner.getByRole('link', { name: 'المبيعات' }).click();
await owner.getByRole('cell', { name: /^INV|^SI|\d{4}/ }).first().waitFor();
const [pdfRes] = await Promise.all([owner.waitForResponse((r) => r.url().includes('/pdf')), owner.getByRole('button', { name: 'فتح الفاتورة' }).first().click()]);
assert.equal(pdfRes.status(), 200); assert.match(pdfRes.headers()['content-type'], /application\/pdf/); assert.equal((await pdfRes.body()).subarray(0, 4).toString(), '%PDF');
log('owner: invoice PDF served through the authenticated download (%PDF verified)');
await owner.getByRole('link', { name: 'الزبائن' }).click();
await owner.getByRole('row', { name: /شركة الفرات/ }).getByRole('button', { name: 'عرض' }).click();
await owner.getByText('الرصيد الختامي').waitFor();
assert.match(await owner.locator('p', { hasText: 'الرصيد الختامي' }).innerText(), /850,000/);
log('owner: customer statement shows the 850,000 receivable from the ledger');
await owner.getByRole('link', { name: 'نظرة عامة' }).click();
await owner.getByText('الميزانية متوازنة').waitFor();
await owner.screenshot({ path: `${SHOTS}/owner-overview.png`, fullPage: true });
await owner.getByRole('link', { name: 'سجل التدقيق' }).click();
await owner.getByRole('cell', { name: 'voice.confirm' }).first().waitFor();
await owner.screenshot({ path: `${SHOTS}/owner-audit.png` });
log('owner: overview balanced, audit log shows voice.confirm');
await browser.close();
console.log('ALL E2E CHECKS PASSED');
