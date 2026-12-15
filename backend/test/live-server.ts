/**
 * Dev tool (NOT a test): boots the real API on a fresh scratch database with seeded master data so that the Flutter client's REAL HTTP
 * code (HttpApiClient) can be exercised end to end:   cd backend && npx tsx test/live-server.ts <port> <outfile.json>
 * Writes the connection facts (tenant code, owner password, TOTP secret of the pre-enrolled owner, a second owner that still has to
 * enrol MFA) to <outfile.json> once it is listening.
 */
import { writeFileSync } from 'node:fs';
import { resetTestDb, provision, setupApp, loginOwner } from './helpers.js';

const port = Number(process.argv[2] ?? 18080);
const out = process.argv[3] ?? 'live.json';
const PW = 'Str0ng-Pass!';

await resetTestDb();
const app = await setupApp();
await provision('live1');
const own = await loginOwner(app, 'live1');
const H = { authorization: `Bearer ${own.accessToken}` };
const post = async (url: string, payload: any) => { const r = await app.inject({ method: 'POST', url, headers: H, payload }); if (r.statusCode >= 300) throw new Error(url + ' ' + r.body); return r.json(); };

const raw = await post('/v1/warehouses', { code: 'RAW', nameAr: 'مخزن المواد' });
await post('/v1/warehouses', { code: 'FIN', nameAr: 'مخزن التام' });
const cashbox = await post('/v1/cashboxes', { code: 'CB1', nameAr: 'الصندوق الرئيسي' });
await post('/v1/items', { code: 'RUB', nameAr: 'مطاط خام', kind: 'raw_material', unitCode: 'kg' });
await post('/v1/items', { code: 'PWD', nameAr: 'مسحوق مطاط', kind: 'finished_product', unitCode: 'kg' });
await post('/v1/customers', { code: 'C1', nameAr: 'شركة الفرات', creditLimit: '5000000' });
await post('/v1/suppliers', { code: 'S1', nameAr: 'مورد الخردة' });
await post('/v1/accounting/journal', { date: new Date().toISOString().slice(0, 10), memo: 'افتتاحي', lines: [{ account: cashbox.account_id, debit: '50000000' }, { account: '3100', credit: '50000000' }] });

// a second owner: its FIRST login must go through in-app MFA enrolment
const roles = (await app.inject({ method: 'GET', url: '/v1/roles', headers: H })).json();
const ownerRole = roles.find((r: any) => r.code === 'owner') ?? roles[0];
await post('/v1/users', { username: 'owner2', fullName: 'مالك ثاني', password: PW, roleIds: [ownerRole.id] });

await app.listen({ port, host: '127.0.0.1' });
writeFileSync(out, JSON.stringify({ base: `http://127.0.0.1:${port}`, tenant: 'live1', password: PW, owner: 'owner1', totpSecret: own.totpSecret, owner2: 'owner2' }));
console.log('live server ready on', port);
