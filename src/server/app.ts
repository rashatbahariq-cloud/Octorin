import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import QRCode from 'qrcode';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Db } from './db.ts';
import { loadConfig, type Config } from './config.ts';
import { Signer } from './crypto.ts';
import { AppError, E, str, uuid, dec, date, oneOf } from './errors.ts';
import { audit, verifyAuditChain } from './audit.ts';
import * as auth from './services/auth.ts';
import * as fuel from './services/fuel.ts';
import * as fin from './services/finance.ts';
import * as off from './services/offline.ts';
import * as ctl from './services/control.ts';
import * as mst from './services/master.ts';
import * as rep from './services/reports.ts';
import { dashboard } from './services/dashboard.ts';
import * as ctr from './services/contracts.ts';
import * as prf from './services/profit.ts';
import { can, type AuthUser } from './services/auth.ts';

declare module 'fastify' { interface FastifyRequest { user?: AuthUser } }

type Handler = (req: FastifyRequest, u: AuthUser) => Promise<unknown> | unknown;

/** Simple in-memory sliding-window limiter (per key). A reverse proxy / Redis limiter should front this in multi-node deployments. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = Date.now();
    const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now); hits.set(key, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
}

export async function buildApp(db: Db, cfgIn?: Partial<Config>): Promise<{ app: FastifyInstance; cfg: Config; signer: Signer }> {
  const cfg = loadConfig(cfgIn);
  const signer = new Signer(cfg);
  await ctr.ensureContractDefaults(db);
  const app = Fastify({ logger: false, bodyLimit: 12 * 1024 * 1024, trustProxy: true });
  const loginLimit = limiter(20, 5 * 60_000);
  const apiLimit = limiter(600, 60_000);

  // ── security headers ──
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (cfg.production) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    const e = err as any;
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: 'BAD_REQUEST', message: e.message });
    // Database integrity violations surface as 409/422, never as raw SQL text.
    if (e.code === '23505') return reply.status(409).send({ error: 'DUPLICATE', message: 'Duplicate record' });
    if (e.code === '23514' || e.code === '23503' || e.code === 'P0001') return reply.status(422).send({ error: 'INTEGRITY', message: 'Operation violates a data integrity rule' });
    console.error('[error]', e);
    return reply.status(500).send({ error: 'INTERNAL', message: 'Unexpected server error' });
  });

  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as any) : {}) as Record<string, any>;
  const qs = (req: FastifyRequest) => (req.query ?? {}) as Record<string, string>;

  /** Register an authenticated route. `perm` is checked server-side on every call; scope 'mfa_enroll' sessions can only reach MFA endpoints. */
  const route = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, perm: string | string[] | null, h: Handler, opts: { allowEnroll?: boolean } = {}) => {
    app.route({
      method, url: path,
      handler: async (req, reply) => {
        if (!apiLimit(req.ip)) throw E(429, 'RATE_LIMITED');
        const hdr = req.headers.authorization;
        const token = hdr?.startsWith('Bearer ') ? hdr.slice(7) : undefined;
        const u = await auth.authenticate(db, token);
        if (u.mustChangePassword && !opts.allowEnroll) throw E(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password first');
        if (u.scope === 'mfa_enroll' && !opts.allowEnroll) throw E(403, 'MFA_ENROLLMENT_REQUIRED', 'Complete two-factor enrollment first');
        const need = perm === null ? [] : Array.isArray(perm) ? perm : [perm];
        if (need.length && !need.some((p) => can(u, p))) throw E(403, 'FORBIDDEN', `Missing permission ${need.join(' | ')}`);
        req.user = u;
        const out = await h(req, u);
        if (reply.sent) return;
        if (out && typeof out === 'object' && '__raw' in (out as any)) {
          const raw = out as { __raw: string; type: string; name?: string };
          reply.header('Content-Type', raw.type);
          if (raw.name) reply.header('Content-Disposition', `attachment; filename="${raw.name}"`);
          return reply.send(raw.__raw);
        }
        return out ?? { ok: true };
      },
    });
  };

  // ───────────── public ─────────────
  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));
  app.get('/api/public/config', async () => {
    const r = await db.query<any>(`SELECT key, value FROM system_settings WHERE key IN ('company_name_ar','company_name_en','currency','numerals')`);
    return Object.fromEntries(r.rows.map((x) => [x.key, x.value]));
  });
  app.get('/api/public/texts', async () => mst.getTextOverrides(db));
  app.get('/api/offline/public-key', async () => ({ alg: 'ES256', jwk: signer.publicJwk() }));

  app.post('/api/auth/login', async (req) => {
    if (!loginLimit(req.ip)) throw E(429, 'RATE_LIMITED', 'Too many sign-in attempts. Try again later.');
    const b = body(req);
    return auth.login(db, cfg, {
      username: str(b.username, 'username', { max: 100 }), password: str(b.password, 'password', { max: 200 }), totp: b.totp ? String(b.totp) : undefined,
      deviceUid: str(b.deviceUid, 'deviceUid', { min: 8, max: 100 }), deviceLabel: b.deviceLabel ? String(b.deviceLabel).slice(0, 100) : undefined,
      app: oneOf(b.app ?? 'staff', 'app', ['staff', 'driver'] as const), ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    });
  });
  route('POST', '/api/auth/logout', null, (_r, u) => auth.logout(db, u), { allowEnroll: true });
  route('GET', '/api/auth/me', null, async (_r, u) => ({ ...(await db.tx((t) => auth.profile(t, u.id))), scope: u.scope }), { allowEnroll: true });
  route('POST', '/api/auth/mfa/enroll', null, (_r, u) => auth.mfaEnroll(db, u), { allowEnroll: true });
  route('POST', '/api/auth/mfa/confirm', null, async (r, u) => { await auth.mfaConfirm(db, cfg, u, str(body(r).code, 'code', { max: 10 })); return { ok: true }; }, { allowEnroll: true });
  route('POST', '/api/auth/password', null, async (r, u) => { await auth.changePassword(db, u, str(body(r).current, 'current'), str(body(r).next, 'next')); return { ok: true }; }, { allowEnroll: true });
  route('PUT', '/api/auth/language', null, async (r, u) => {
    const lang = oneOf(body(r).language, 'language', ['ar', 'en', 'fr', 'es', 'ru', 'zh'] as const);
    // Administrative accounts are limited to Arabic and English by requirement; drivers may use all six UN languages.
    if (u.app === 'staff' && !['ar', 'en'].includes(lang)) throw E(422, 'LANGUAGE_NOT_ALLOWED', 'Staff interface supports Arabic and English only');
    await db.query('UPDATE users SET preferred_language=$2 WHERE id=$1', [u.id, lang]);
    return { language: lang };
  });
  route('GET', '/api/notifications', null, async (_r, u) => (await db.query<any>('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [u.id])).rows);
  route('POST', '/api/notifications/read', null, async (_r, u) => { await db.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [u.id]); });

  // ───────────── reference & master data ─────────────
  route('GET', '/api/ref', 'master.read', async () => ({
    governorates: (await db.query<any>('SELECT * FROM governorates ORDER BY code')).rows,
    fuelTypes: (await db.query<any>('SELECT * FROM fuel_types ORDER BY code')).rows,
    roles: (await db.query<any>('SELECT code, name_ar, name_en, app FROM roles ORDER BY code')).rows,
  }));
  route('GET', '/api/stations', 'master.read', (_r, u) => mst.listStations(db, u));
  route('PUT', '/api/stations/:id', 'master.write', (r, u) => {
    const b = body(r);
    return mst.updateStation(db, u, uuid((r.params as any).id, 'id'), { address: b.address, lat: b.lat, lng: b.lng, workingHours: b.workingHours, managerUserId: b.managerUserId, status: b.status });
  });
  route('GET', '/api/pumps', ['master.read', 'fuel.confirm'], (r, u) => mst.listPumps(db, u, qs(r).stationId));
  route('POST', '/api/pumps', 'master.write', (r, u) => { const b = body(r); return mst.createPump(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), pumpNo: str(b.pumpNo, 'pumpNo', { max: 40 }), serialNo: b.serialNo, initialReading: b.initialReading }); });
  route('POST', '/api/pumps/:id/events', 'master.write', (r, u) => { const b = body(r); return mst.pumpEvent(db, u, uuid((r.params as any).id, 'id'), { kind: oneOf(b.kind, 'kind', ['calibration', 'reset', 'replacement', 'maintenance', 'note'] as const), readingBefore: b.readingBefore, readingAfter: b.readingAfter, notes: b.notes }); });
  route('PUT', '/api/pumps/:id/status', 'master.write', (r, u) => mst.setPumpStatus(db, u, uuid((r.params as any).id, 'id'), oneOf(body(r).status, 'status', ['active', 'maintenance', 'inactive'] as const)));
  route('POST', '/api/tanks', 'master.write', (r, u) => { const b = body(r); return mst.createTank(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), tankNo: str(b.tankNo, 'tankNo', { max: 40 }), capacityLiters: b.capacityLiters, currentLevelLiters: b.currentLevelLiters }); });

  route('POST', '/api/vehicles/import', 'master.write', (r, u) => { const b = body(r); if (!Array.isArray(b.rows)) throw E(400, 'VALIDATION', 'rows must be an array'); return mst.importVehicles(db, u, b.rows, b.dryRun !== false); });
  route('GET', '/api/vehicles', 'master.read', (r, u) => mst.listVehicles(db, u, qs(r).q));
  route('POST', '/api/vehicles', 'master.write', (r, u) => {
    const b = body(r);
    return mst.createVehicle(db, u, { plateNo: str(b.plateNo, 'plateNo', { max: 40 }), vin: b.vin || undefined, homeGovernorateId: b.homeGovernorateId || undefined, costCenter: b.costCenter, orgUnit: b.orgUnit,
      vehicleType: b.vehicleType, make: b.make, model: b.model, year: b.year ? Number(b.year) : undefined, fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'),
      tankCapacityLiters: b.tankCapacityLiters ? dec(b.tankCapacityLiters, 'tankCapacityLiters') : undefined, perFillLimitLiters: b.perFillLimitLiters ? dec(b.perFillLimitLiters, 'perFillLimitLiters') : undefined,
      dailyLimitLiters: b.dailyLimitLiters ? dec(b.dailyLimitLiters, 'dailyLimitLiters') : undefined, monthlyLimitLiters: b.monthlyLimitLiters ? dec(b.monthlyLimitLiters, 'monthlyLimitLiters') : undefined,
      currentOdometer: b.currentOdometer, isDemo: !!b.isDemo });
  });
  route('PUT', '/api/vehicles/:id', 'master.write', (r, u) => mst.updateVehicle(db, u, uuid((r.params as any).id, 'id'), body(r) as any));
  // QR carries only an opaque token; it is never sufficient on its own (driver authorization, balance, limits are all checked server-side).
  route('GET', '/api/vehicles/:id/qr', 'master.read', async (r, u) => {
    const v = await mst.vehicleQr(db, uuid((r.params as any).id, 'id'));
    const svg = await QRCode.toString(`MRS1:${v.qr_token}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { plate: v.plate_no, svg, manualCode: `MRS1:${v.qr_token}` };
  });
  route('GET', '/api/vehicles/:id/drivers', ['fuel.authorize', 'master.read'], (r) => mst.driversForVehicle(db, uuid((r.params as any).id, 'id')));
  route('POST', '/api/drivers/import', ['master.write', 'users.manage'], (r, u) => { const b = body(r); if (!Array.isArray(b.rows)) throw E(400, 'VALIDATION', 'rows must be an array'); return mst.importDrivers(db, u, b.rows, b.dryRun !== false); });
  route('POST', '/api/driver-authorizations/import', 'master.write', (r, u) => { const b = body(r); if (!Array.isArray(b.rows)) throw E(400, 'VALIDATION', 'rows must be an array'); return mst.importAuthorizations(db, u, b.rows, b.dryRun !== false); });
  route('GET', '/api/drivers', 'master.read', (_r, u) => mst.listDrivers(db, u));
  route('POST', '/api/drivers', ['master.write', 'users.manage'], (r, u) => {
    const b = body(r);
    return mst.createDriver(db, u, { username: str(b.username, 'username', { min: 3, max: 60 }), password: str(b.password, 'password', { min: 10, max: 200 }), fullName: str(b.fullName, 'fullName', { max: 150 }),
      phone: str(b.phone, 'phone', { max: 30 }), employeeNo: b.employeeNo, governorateId: b.governorateId || undefined, orgUnit: b.orgUnit, language: b.language, isDemo: !!b.isDemo });
  });
  route('PUT', '/api/drivers/:id/status', 'master.write', (r, u) => mst.setDriverStatus(db, u, uuid((r.params as any).id, 'id'), oneOf(body(r).status, 'status', ['active', 'suspended', 'inactive'] as const)));
  route('POST', '/api/driver-authorizations', 'master.write', (r, u) => {
    const b = body(r);
    return mst.grantDriverAuth(db, u, { driverId: uuid(b.driverId, 'driverId'), vehicleId: uuid(b.vehicleId, 'vehicleId'), validFrom: date(b.validFrom, 'validFrom'), validTo: date(b.validTo, 'validTo') });
  });
  route('DELETE', '/api/driver-authorizations/:id', 'master.write', (r, u) => mst.revokeDriverAuth(db, u, uuid((r.params as any).id, 'id')));

  route('GET', '/api/users', 'users.manage', () => mst.listUsers(db));
  route('POST', '/api/users', 'users.manage', async (r, u) => {
    const b = body(r);
    const roleCodes: string[] = Array.isArray(b.roleCodes) ? b.roleCodes.map(String) : [];
    if (roleCodes.includes('driver')) throw E(422, 'USE_DRIVER_ENDPOINT', 'Create drivers through the drivers endpoint');
    if (roleCodes.includes('super_admin') && !u.roles.includes('super_admin')) throw E(403, 'FORBIDDEN', 'Only a super admin can create another super admin');
    const id = await auth.createUser(db, { userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined }, {
      username: str(b.username, 'username', { min: 3, max: 60 }), password: str(b.password, 'password', { min: 10, max: 200 }), fullName: str(b.fullName, 'fullName', { max: 150 }),
      roleCodes, phone: b.phone, email: b.email, employeeNo: b.employeeNo, governorateId: b.governorateId || null, stationId: b.stationId || null, language: oneOf(b.language ?? 'ar', 'language', ['ar', 'en'] as const), mustChange: true,
    });
    return { id };
  });
  route('PUT', '/api/users/:id/status', 'users.manage', (r, u) => mst.setUserStatus(db, u, uuid((r.params as any).id, 'id'), oneOf(body(r).status, 'status', ['active', 'disabled'] as const)));
  route('GET', '/api/devices', 'devices.manage', () => mst.listDevices(db));
  route('POST', '/api/devices/:id/revoke', 'devices.manage', (r, u) => mst.revokeDeviceById(db, u, uuid((r.params as any).id, 'id')));
  route('PUT', '/api/users/:id', 'users.manage', (r, u) => { const b = body(r); const opt = (k: string, max: number) => (b[k] === undefined ? undefined : b[k] === null || b[k] === '' ? null : str(b[k], k, { max }));
    return mst.updateUser(db, u, uuid((r.params as any).id, 'id'), { fullName: b.fullName !== undefined ? str(b.fullName, 'fullName', { max: 150 }) : undefined, phone: opt('phone', 40), email: opt('email', 120), stationId: b.stationId === undefined ? undefined : b.stationId ? uuid(b.stationId, 'stationId') : null, governorateId: b.governorateId === undefined ? undefined : b.governorateId ? uuid(b.governorateId, 'governorateId') : null, language: b.language ? oneOf(b.language, 'language', ['ar', 'en', 'fr', 'es', 'ru', 'zh'] as const) : undefined, roleCodes: Array.isArray(b.roleCodes) ? b.roleCodes.map((x: unknown) => str(x, 'role', { max: 60 })) : undefined }); });
  route('POST', '/api/users/:id/reset-password', 'users.manage', (r, u) => mst.resetUserPassword(db, u, uuid((r.params as any).id, 'id')));
  route('PUT', '/api/drivers/:id', 'master.write', (r, u) => { const b = body(r); const opt = (k: string, max: number) => (b[k] === undefined ? undefined : b[k] === null || b[k] === '' ? null : str(b[k], k, { max }));
    return mst.updateDriver(db, u, uuid((r.params as any).id, 'id'), { fullName: b.fullName !== undefined ? str(b.fullName, 'fullName', { max: 150 }) : undefined, phone: b.phone !== undefined ? str(b.phone, 'phone', { max: 40 }) : undefined, employeeNo: opt('employeeNo', 60), orgUnit: opt('orgUnit', 120), governorateId: b.governorateId === undefined ? undefined : b.governorateId ? uuid(b.governorateId, 'governorateId') : null }); });
  route('GET', '/api/texts', 'texts.manage', () => mst.getTextOverrides(db));
  route('PUT', '/api/texts/:app/:key', 'texts.manage', (r, u) => mst.setTextOverride(db, u, oneOf((r.params as any).app, 'app', ['staff', 'driver'] as const), str((r.params as any).key, 'key', { max: 80 }), (body(r).values as Record<string, string>) ?? {}));
  route('DELETE', '/api/texts/:app/:key', 'texts.manage', (r, u) => mst.setTextOverride(db, u, oneOf((r.params as any).app, 'app', ['staff', 'driver'] as const), str((r.params as any).key, 'key', { max: 80 }), null));
  // ── profit (management only: permissions profit.* are held by the system admin role only) ──
  route('GET', '/api/profit', 'profit.view', async (r, u) => { const q = qs(r); const rep0 = await prf.profitReport(db, cfg, { from: q.from, to: q.to, stationId: q.stationId || undefined, fuelTypeId: q.fuelTypeId || undefined });
    await db.tx((t) => audit(t, { userId: u.id, roles: u.roles }, 'profit.view', 'profit', undefined, { from: rep0.params.from, to: rep0.params.to }));
    const lang = q.lang === 'en' ? 'en' : 'ar'; const asRep = prf.profitAsReport(rep0);
    if (q.format === 'csv') return { __raw: rep.toCsv(asRep, lang), type: 'text/csv; charset=utf-8', name: 'profit.csv' };
    if (q.format === 'html') return { __raw: rep.toHtml(asRep, lang, u.fullName), type: 'text/html; charset=utf-8' };
    return rep0; });
  route('GET', '/api/profit/transactions', 'profit.view', (r) => { const q = qs(r); return prf.profitTransactions(db, cfg, { from: q.from, to: q.to, stationId: q.stationId || undefined, fuelTypeId: q.fuelTypeId || undefined }); });
  route('GET', '/api/profit/costs', 'profit.view', () => prf.listCosts(db));
  route('POST', '/api/profit/costs', 'profit.manage', (r, u) => { const b = body(r); return prf.proposeCost(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), price: dec(b.price, 'price'), effectiveFrom: date(b.effectiveFrom, 'effectiveFrom'), effectiveTo: b.effectiveTo ? date(b.effectiveTo, 'effectiveTo') : undefined, notes: b.notes ? String(b.notes).slice(0, 500) : undefined }); });
  route('POST', '/api/profit/costs/:id/decision', 'profit.approve', (r, u) => prf.decideCost(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  route('GET', '/api/roles', 'roles.manage', () => mst.getRoleMatrix(db));
  route('PUT', '/api/roles/:code/permissions', 'roles.manage', (r, u) => { const b = body(r); if (!Array.isArray(b.permissions)) throw E(400, 'VALIDATION', 'permissions must be an array'); return mst.setRolePermissions(db, u, str((r.params as any).code, 'code', { max: 60 }), b.permissions.map((p: unknown) => str(p, 'permission', { max: 80 }))); });
  route('POST', '/api/roles', 'roles.manage', (r, u) => { const b = body(r); return mst.createRole(db, u, { code: str(b.code, 'code', { max: 40 }), nameAr: str(b.nameAr, 'nameAr', { max: 100 }), nameEn: str(b.nameEn, 'nameEn', { max: 100 }), dutiesAr: b.dutiesAr ? String(b.dutiesAr).slice(0, 4000) : '', dutiesEn: b.dutiesEn ? String(b.dutiesEn).slice(0, 4000) : '', landing: b.landing ?? null, permissions: Array.isArray(b.permissions) ? b.permissions.map((p: unknown) => String(p)) : [], copyFrom: b.copyFrom ? String(b.copyFrom) : undefined }); });
  route('PUT', '/api/roles/:code', 'roles.manage', (r, u) => { const b = body(r); return mst.updateRole(db, u, str((r.params as any).code, 'code', { max: 60 }), { nameAr: b.nameAr != null ? str(b.nameAr, 'nameAr', { max: 100 }) : undefined, nameEn: b.nameEn != null ? str(b.nameEn, 'nameEn', { max: 100 }) : undefined, dutiesAr: b.dutiesAr != null ? String(b.dutiesAr).slice(0, 4000) : undefined, dutiesEn: b.dutiesEn != null ? String(b.dutiesEn).slice(0, 4000) : undefined, landing: b.landing === undefined ? undefined : b.landing }); });
  route('DELETE', '/api/roles/:code', 'roles.manage', (r, u) => mst.deleteRole(db, u, str((r.params as any).code, 'code', { max: 60 })));
  route('GET', '/api/contracts', ['contracts.manage', 'contract.approve'], () => ctr.listContracts(db));
  route('GET', '/api/contracts/:code', ['contracts.manage', 'contract.approve'], (r) => ctr.getContract(db, str((r.params as any).code, 'code', { max: 40 })));
  route('PUT', '/api/contracts/:code', 'contracts.manage', (r, u) => { const b = body(r); return ctr.saveContract(db, u, str((r.params as any).code, 'code', { max: 40 }), { titleAr: str(b.titleAr, 'titleAr', { max: 200 }), titleEn: str(b.titleEn, 'titleEn', { max: 200 }), body: str(b.body, 'body', { max: 200000 }), note: b.note ? String(b.note).slice(0, 300) : undefined, baseVersion: b.baseVersion != null ? Number(b.baseVersion) : undefined }); });
  route('POST', '/api/contracts/:code/reset', 'contracts.manage', (r, u) => ctr.resetContract(db, u, str((r.params as any).code, 'code', { max: 40 })));
  route('GET', '/api/contracts/:code/print', ['contracts.manage', 'contract.approve'], async (r) => { const c = await ctr.getContract(db, str((r.params as any).code, 'code', { max: 40 })); return { __raw: ctr.contractToHtml(c, qs(r).lang === 'en' ? 'en' : 'ar'), type: 'text/html; charset=utf-8' }; });
  route('POST', '/api/contracts/:code/preview', 'contracts.manage', (r) => { const b = body(r); return { __raw: ctr.contractToHtml({ title_ar: str(b.titleAr, 'titleAr', { max: 200 }), title_en: str(b.titleEn, 'titleEn', { max: 200 }), body: str(b.body, 'body', { max: 200000 }) }, b.lang === 'en' ? 'en' : 'ar', { draft: true }), type: 'text/html; charset=utf-8' }; });
  route('GET', '/api/settings', 'settings.manage', () => mst.getSettings(db));
  route('PUT', '/api/settings/:key', 'settings.manage', (r, u) => mst.putSetting(db, u, str((r.params as any).key, 'key', { max: 80 }), body(r).value));

  // ───────────── fueling ─────────────
  route('POST', '/api/fuel/authorize', 'fuel.authorize', (r, u) => { const b = body(r); return fuel.authorizeFill(db, cfg, u, { qrToken: str(b.qrToken, 'qrToken', { max: 200 }).replace(/^MRS1:/, ''), driverId: uuid(b.driverId, 'driverId'), liters: dec(b.liters, 'liters'), fuelTypeId: b.fuelTypeId ? uuid(b.fuelTypeId, 'fuelTypeId') : undefined }); });
  route('POST', '/api/fuel/confirm', 'fuel.confirm', (r, u) => {
    const b = body(r);
    const evidence = (Array.isArray(b.evidence) ? b.evidence : []).map((e: any) => ({ kind: oneOf(e.kind, 'evidence.kind', ['pump_photo', 'odometer_photo', 'other'] as const), sha256: str(e.sha256, 'evidence.sha256', { min: 64, max: 64 }), attachmentId: e.attachmentId ? uuid(e.attachmentId, 'attachmentId') : undefined }));
    return fuel.confirmFill(db, cfg, u, { requestId: uuid(b.requestId, 'requestId'), txId: uuid(b.txId, 'txId'), liters: dec(b.liters, 'liters'), pumpId: uuid(b.pumpId, 'pumpId'), pumpBefore: dec(b.pumpBefore, 'pumpBefore', { allowZero: true }), pumpAfter: dec(b.pumpAfter, 'pumpAfter', { allowZero: true }), odometer: b.odometer ? dec(b.odometer, 'odometer', { allowZero: true }) : undefined, evidence, gps: b.gps, notes: b.notes });
  });
  route('POST', '/api/fuel/:id/verify-otp', 'fuel.confirm', (r, u) => fuel.verifyOtp(db, cfg, u, uuid((r.params as any).id, 'id'), str(body(r).code, 'code', { max: 12 })));
  route('POST', '/api/fuel/:id/reissue-otp', 'fuel.confirm', (r, u) => fuel.reissueOtp(db, cfg, u, uuid((r.params as any).id, 'id')));
  route('POST', '/api/fuel/:id/exception', 'exceptions.approve', (r, u) => fuel.approveException(db, u, uuid((r.params as any).id, 'id'), str(body(r).reason, 'reason', { min: 5, max: 1000 })));
  route('POST', '/api/fuel/:id/reject', ['exceptions.approve', 'fuel.confirm'], (r, u) => fuel.rejectTransaction(db, u, uuid((r.params as any).id, 'id'), str(body(r).reason, 'reason', { min: 3, max: 1000 })));
  route('POST', '/api/fuel/:id/correction', 'tx.correct.request', (r, u) => { const b = body(r); return fuel.requestCorrection(db, u, { txId: uuid((r.params as any).id, 'id'), kind: oneOf(b.kind, 'kind', ['reversal', 'correction'] as const), reason: str(b.reason, 'reason', { min: 5, max: 1000 }), newLiters: b.newLiters ? dec(b.newLiters, 'newLiters') : undefined, newUnitPrice: b.newUnitPrice ? dec(b.newUnitPrice, 'newUnitPrice') : undefined }); });
  route('POST', '/api/corrections/:id/decision', 'tx.correct.approve', (r, u) => fuel.decideCorrection(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  // QR lookup for the station console: returns only what is needed to proceed; authorization is still decided server-side at /authorize.
  route('GET', '/api/fuel/lookup', 'fuel.authorize', async (r) => {
    const tok = str(qs(r).qr, 'qr', { max: 200 }).replace(/^MRS1:/, '');
    const v = (await db.query<any>(`SELECT v.id, v.plate_no, v.vehicle_type, v.status, v.per_fill_limit_liters, v.tank_capacity_liters, v.fuel_type_id, v.is_visitor, f.code fuel_code, f.name_ar fuel_ar, f.name_en fuel_en
      FROM vehicles v JOIN fuel_types f ON f.id=v.fuel_type_id WHERE v.qr_token=$1`, [tok])).rows[0];
    if (!v) throw E(404, 'VEHICLE_NOT_FOUND', 'Unknown QR code');
    return { vehicle: v, drivers: await mst.driversForVehicle(db, v.id) };
  });
  route('GET', '/api/corrections', ['tx.correct.request', 'tx.correct.approve'], async () => (await db.query<any>(`SELECT c.*, t.tx_no FROM ledger_corrections c JOIN fuel_transactions t ON t.id=c.transaction_id ORDER BY c.created_at DESC LIMIT 200`)).rows);
  route('GET', '/api/fuel/transactions', ['fuel.view', 'fuel.authorize'], async (r, u) => {
    const sc = mst.scopeOf(u); const q = qs(r);
    const rows = (await db.query<any>(
      `SELECT t.id, t.tx_no, t.status, t.source, t.liters, t.unit_price, t.value, t.occurred_at, v.plate_no, s.code station, f.code fuel, d.full_name driver
       FROM fuel_transactions t JOIN vehicles v ON v.id=t.vehicle_id JOIN stations s ON s.id=t.station_id JOIN fuel_types f ON f.id=t.fuel_type_id JOIN drivers d ON d.id=t.driver_id
       WHERE ($1::boolean OR t.station_id=$2 OR t.station_governorate_id=$3) AND ($4::text IS NULL OR t.status=$4) AND ($5::text IS NULL OR v.plate_no ILIKE '%'||$5||'%')
       ORDER BY t.occurred_at DESC LIMIT 300`, [sc.global, sc.stationId, sc.governorateId, q.status ?? null, q.q ?? null])).rows;
    return rows;
  });
  route('GET', '/api/fuel/transactions/:id', 'fuel.view', async (r, u) => {
    const sc = mst.scopeOf(u);
    const t = (await db.query<any>(
      `SELECT t.*, v.plate_no, s.code station_code, s.name_en station_name, f.code fuel_code, d.full_name driver_name FROM fuel_transactions t JOIN vehicles v ON v.id=t.vehicle_id
       JOIN stations s ON s.id=t.station_id JOIN fuel_types f ON f.id=t.fuel_type_id JOIN drivers d ON d.id=t.driver_id
       WHERE t.id=$1 AND ($2::boolean OR t.station_id=$3 OR t.station_governorate_id=$4)`, [uuid((r.params as any).id, 'id'), sc.global, sc.stationId, sc.governorateId])).rows[0];
    if (!t) throw E(404, 'NOT_FOUND');
    const ev = (await db.query<any>('SELECT kind, sha256, attachment_id, created_at FROM fuel_transaction_evidence WHERE transaction_id=$1', [t.id])).rows;
    const alerts = (await db.query<any>('SELECT id, rule_code, severity, status, details FROM alerts WHERE transaction_id=$1', [t.id])).rows;
    const ledger = (await db.query<any>('SELECT seq, entry_type, liters, value, occurred_at FROM fuel_ledger WHERE transaction_id=$1 ORDER BY seq', [t.id])).rows;
    return { transaction: t, evidence: ev, alerts, ledger };
  });

  // ───────────── driver self-service ─────────────
  route('GET', '/api/driver/pending', 'driver.self', (_r, u) => fuel.driverPendingApprovals(db, cfg, u));
  route('POST', '/api/driver/:id/decision', 'driver.self', (r, u) => fuel.driverDecision(db, cfg, u, uuid((r.params as any).id, 'id'), oneOf(body(r).decision, 'decision', ['approve', 'reject'] as const)));
  route('GET', '/api/driver/history', 'driver.self', async (_r, u) => (await db.query<any>(
    `SELECT t.id, t.tx_no, t.status, t.liters, t.value, t.currency, t.occurred_at, t.source, v.plate_no, s.name_ar st_ar, s.name_en st_en, f.name_ar f_ar, f.name_en f_en
     FROM fuel_transactions t JOIN drivers d ON d.id=t.driver_id AND d.user_id=$1 JOIN vehicles v ON v.id=t.vehicle_id JOIN stations s ON s.id=t.station_id JOIN fuel_types f ON f.id=t.fuel_type_id
     ORDER BY t.occurred_at DESC LIMIT 100`, [u.id])).rows);
  route('GET', '/api/driver/vehicles', 'driver.self', async (_r, u) => (await db.query<any>(
    `SELECT v.id, v.plate_no, v.vehicle_type, a.valid_from, a.valid_to FROM driver_authorizations a JOIN drivers d ON d.id=a.driver_id AND d.user_id=$1 JOIN vehicles v ON v.id=a.vehicle_id
     WHERE a.status='active' AND now() BETWEEN a.valid_from AND a.valid_to`, [u.id])).rows);

  // ───────────── offline & sync ─────────────
  route('POST', '/api/offline/issue', 'offline.issue', (r, u) => {
    const b = body(r);
    return off.issueOfflineAuth(db, signer, u, { vehicleId: uuid(b.vehicleId, 'vehicleId'), driverIds: (Array.isArray(b.driverIds) ? b.driverIds : []).map((x: any) => uuid(x, 'driverIds')), stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'),
      maxLiters: dec(b.maxLiters, 'maxLiters'), maxUses: Number(b.maxUses ?? 1), validFrom: date(b.validFrom, 'validFrom'), validTo: date(b.validTo, 'validTo'), deviceUid: str(b.deviceUid, 'deviceUid', { max: 100 }) });
  });
  route('GET', '/api/offline/authorizations', ['offline.issue', 'offline.revoke'], () => off.listOfflineAuths(db));
  route('GET', '/api/offline/mine', 'offline.sync', (_r, u) => off.listDeviceAuths(db, u));
  route('POST', '/api/offline/:id/revoke', 'offline.revoke', (r, u) => off.revokeOfflineAuth(db, u, uuid((r.params as any).id, 'id')));
  route('POST', '/api/sync', 'offline.sync', async (r, u) => {
    const items = Array.isArray(body(r).items) ? body(r).items : [];
    if (items.length > 200) throw E(413, 'TOO_MANY_ITEMS', 'Max 200 items per sync batch');
    return { results: await off.syncBatch(db, cfg, signer, u, items) };
  });
  route('GET', '/api/sync/conflicts', 'exceptions.approve', async () => (await db.query<any>(`SELECT * FROM sync_conflicts ORDER BY created_at DESC LIMIT 200`)).rows);
  route('POST', '/api/sync/conflicts/:id/resolve', 'exceptions.approve', (r, u) => off.resolveConflict(db, u, uuid((r.params as any).id, 'id'), str(body(r).resolution, 'resolution', { min: 5, max: 1000 })));

  // ───────────── finance ─────────────
  route('GET', '/api/prices', 'master.read', async () => (await db.query<any>(`SELECT p.*, f.code fuel_code, s.code station_code FROM fuel_prices p JOIN fuel_types f ON f.id=p.fuel_type_id LEFT JOIN stations s ON s.id=p.station_id ORDER BY p.created_at DESC LIMIT 200`)).rows);
  route('POST', '/api/prices', 'prices.create', (r, u) => { const b = body(r); return fin.proposePrice(db, u, { fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), stationId: b.stationId ? uuid(b.stationId, 'stationId') : undefined, price: dec(b.price, 'price'), currency: b.currency, effectiveFrom: date(b.effectiveFrom, 'effectiveFrom'), effectiveTo: b.effectiveTo ? date(b.effectiveTo, 'effectiveTo') : undefined, notes: b.notes, attachmentId: b.attachmentId }); });
  route('POST', '/api/prices/:id/decision', 'prices.approve', (r, u) => fin.decidePrice(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  route('GET', '/api/wallets', ['master.read', 'finance.manage'], async (_r, u) => { const sc = mst.scopeOf(u); return (await db.query<any>(`SELECT w.*, s.code station_code, s.name_en station_name, f.code fuel_code FROM station_wallets w JOIN stations s ON s.id=w.station_id JOIN fuel_types f ON f.id=w.fuel_type_id WHERE ($1::boolean OR w.station_id=$2 OR s.governorate_id=$3) ORDER BY s.code, f.code`, [sc.global, sc.stationId, sc.governorateId])).rows; });
  route('POST', '/api/wallets/contract', 'contract.request', (r, u) => { const b = body(r); return fin.requestContract(db, u, uuid(b.stationId, 'stationId'), uuid(b.fuelTypeId, 'fuelTypeId'), oneOf(b.model, 'model', ['amount', 'fixed_quantity'] as const)); });
  route('POST', '/api/wallets/:id/contract-decision', 'contract.approve', (r, u) => fin.decideContract(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  route('GET', '/api/funding', ['funding.create', 'funding.approve', 'finance.manage'], async () => (await db.query<any>(`SELECT ft.*, s.code station_code, f.code fuel_code FROM funding_transactions ft JOIN stations s ON s.id=ft.station_id JOIN fuel_types f ON f.id=ft.fuel_type_id ORDER BY ft.created_at DESC LIMIT 200`)).rows);
  route('POST', '/api/funding', 'funding.create', (r, u) => { const b = body(r); return fin.createFunding(db, u, { funder: str(b.funder, 'funder', { max: 200 }), stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), amount: b.amount ? dec(b.amount, 'amount') : undefined, liters: b.liters ? dec(b.liters, 'liters') : undefined, referencePrice: b.referencePrice ? dec(b.referencePrice, 'referencePrice') : undefined, fundedAt: date(b.fundedAt, 'fundedAt'), docNo: b.docNo, currency: b.currency, attachmentIds: b.attachmentIds }); });
  route('POST', '/api/funding/:id/decision', 'funding.approve', (r, u) => fin.decideFunding(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  route('POST', '/api/invoices', 'finance.manage', (r, u) => { const b = body(r); return fin.recordInvoice(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), invoiceNo: str(b.invoiceNo, 'invoiceNo', { max: 80 }), liters: dec(b.liters, 'liters'), amount: dec(b.amount, 'amount'), description: b.description }); });
  route('POST', '/api/payments', 'finance.manage', (r, u) => { const b = body(r); return fin.recordPayment(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), amount: dec(b.amount, 'amount'), reference: str(b.reference, 'reference', { max: 120 }) }); });
  route('POST', '/api/reconciliations', 'finance.manage', (r, u) => { const b = body(r); return fin.reconcile(db, u, { stationId: uuid(b.stationId, 'stationId'), fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), periodStart: date(b.periodStart, 'periodStart'), periodEnd: date(b.periodEnd, 'periodEnd'), invoicedLiters: b.invoicedLiters ? dec(b.invoicedLiters, 'invoicedLiters', { allowZero: true }) : undefined, invoicedValue: b.invoicedValue ? dec(b.invoicedValue, 'invoicedValue', { allowZero: true }) : undefined, notes: b.notes }, cfg.timezone); });
  route('POST', '/api/reconciliations/:id/approve', 'finance.approve', (r, u) => fin.approveReconciliation(db, u, uuid((r.params as any).id, 'id')));
  route('GET', '/api/reconciliations', ['finance.manage', 'finance.approve'], async () => (await db.query<any>(`SELECT r.*, s.code station_code, f.code fuel_code FROM reconciliation_records r JOIN stations s ON s.id=r.station_id JOIN fuel_types f ON f.id=r.fuel_type_id ORDER BY r.created_at DESC LIMIT 200`)).rows);

  route('GET', '/api/cycles', ['cycles.manage', 'cycles.approve', 'reports.view'], async () => (await db.query<any>('SELECT * FROM operational_cycles ORDER BY cycle_no DESC')).rows);
  route('POST', '/api/cycles', 'cycles.manage', (r, u) => fin.openCycle(db, u, body(r).startDate, cfg.timezone));
  route('POST', '/api/cycles/:id/begin-closure', 'cycles.manage', (r, u) => fin.beginClosure(db, u, uuid((r.params as any).id, 'id')));
  route('GET', '/api/cycles/:id/closures', ['cycles.manage', 'cycles.approve'], async (r) => (await db.query<any>(`SELECT cc.*, s.code station_code, f.code fuel_code FROM cycle_closures cc JOIN stations s ON s.id=cc.station_id JOIN fuel_types f ON f.id=cc.fuel_type_id WHERE cc.cycle_id=$1 ORDER BY 1`, [uuid((r.params as any).id, 'id')])).rows);
  route('POST', '/api/closures/:id/disposition', 'cycles.manage', (r, u) => { const b = body(r); return fin.setDisposition(db, u, uuid((r.params as any).id, 'id'), oneOf(b.disposition, 'disposition', ['carry_forward', 'refund', 'settle', 'other'] as const), str(b.notes, 'notes', { min: 5, max: 1000 }), b.attachmentId ? uuid(b.attachmentId, 'attachmentId') : undefined); });
  route('POST', '/api/closures/:id/approve', 'cycles.approve', (r, u) => fin.approveClosure(db, u, uuid((r.params as any).id, 'id')));
  route('POST', '/api/cycles/:id/close', 'cycles.approve', (r, u) => fin.closeCycle(db, u, uuid((r.params as any).id, 'id')));
  route('GET', '/api/clearing', 'clearing.manage', (r) => db.tx((t) => fin.clearingReport(t, date(qs(r).from, 'from'), date(qs(r).to, 'to'), cfg.timezone)));
  route('POST', '/api/clearing/settlements', 'clearing.manage', (r, u) => fin.createSettlements(db, u, date(body(r).from, 'from'), date(body(r).to, 'to'), cfg.timezone));
  route('POST', '/api/clearing/settlements/:id', 'clearing.manage', (r, u) => fin.decideSettlement(db, u, uuid((r.params as any).id, 'id'), oneOf(body(r).status, 'status', ['approved', 'settled'] as const)));

  // ───────────── control: alerts, disputes, visitors, attachments, shifts ─────────────
  route('GET', '/api/alerts', 'alerts.view', async (r, u) => {
    const sc = mst.scopeOf(u); const q = qs(r);
    return (await db.query<any>(
      `SELECT a.*, v.plate_no, s.code station_code FROM alerts a LEFT JOIN vehicles v ON v.id=a.vehicle_id LEFT JOIN stations s ON s.id=a.station_id
       WHERE ($1::boolean OR a.station_id=$2 OR s.governorate_id=$3) AND ($4::text IS NULL OR a.status=$4) ORDER BY a.created_at DESC LIMIT 300`, [sc.global, sc.stationId, sc.governorateId, q.status ?? null])).rows;
  });
  route('POST', '/api/alerts/:id/handle', 'alerts.handle', (r, u) => ctl.handleAlert(db, u, uuid((r.params as any).id, 'id'), oneOf(body(r).status ?? 'acknowledged', 'status', ['acknowledged', 'closed'] as const), str(body(r).notes, 'notes', { min: 3, max: 1000 })));
  route('GET', '/api/disputes', ['disputes.create', 'disputes.decide', 'disputes.approve'], async (_r, u) => (await db.query<any>(`SELECT d.*, t.tx_no FROM disputes d JOIN fuel_transactions t ON t.id=d.transaction_id WHERE ($1::boolean OR d.raised_by=$2) ORDER BY d.created_at DESC LIMIT 200`, [can(u, 'disputes.decide') || can(u, 'disputes.approve'), u.id])).rows);
  route('POST', '/api/disputes', 'disputes.create', (r, u) => { const b = body(r); return ctl.raiseDispute(db, u, { txId: uuid(b.txId, 'txId'), party: b.party, reason: str(b.reason, 'reason', { min: 5, max: 2000 }), notes: b.notes }); });
  route('POST', '/api/disputes/:id/evidence', ['disputes.create', 'disputes.decide'], (r, u) => ctl.addDisputeEvidence(db, u, uuid((r.params as any).id, 'id'), { attachmentId: body(r).attachmentId ? uuid(body(r).attachmentId, 'attachmentId') : undefined, note: body(r).note }));
  route('POST', '/api/disputes/:id/decision', 'disputes.decide', (r, u) => { const b = body(r); return ctl.accountantDecision(db, u, uuid((r.params as any).id, 'id'), { decision: oneOf(b.decision, 'decision', ['accept', 'reject'] as const), notes: str(b.notes, 'notes', { min: 5 }), financialImpact: b.financialImpact, operationalImpact: b.operationalImpact }); });
  route('POST', '/api/disputes/:id/approval', 'disputes.approve', (r, u) => ctl.managementApproval(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve, str(body(r).notes, 'notes', { min: 5 })));
  route('GET', '/api/visitors', ['visitor.create', 'visitor.approve'], async () => (await db.query<any>(`SELECT p.*, v.plate_no FROM visitor_permits p JOIN vehicles v ON v.id=p.vehicle_id ORDER BY p.created_at DESC LIMIT 200`)).rows);
  route('POST', '/api/visitors', 'visitor.create', (r, u) => { const b = body(r); return ctl.createVisitorPermit(db, u, { classification: oneOf(b.classification, 'classification', ['visitor_permit', 'contract_fleet', 'emergency_exception'] as const), plateNo: str(b.plateNo, 'plateNo', { max: 40 }), vin: b.vin, fuelTypeId: uuid(b.fuelTypeId, 'fuelTypeId'), originGovernorate: b.originGovernorate, orgName: str(b.orgName, 'orgName', { max: 200 }), reason: str(b.reason, 'reason', { min: 5 }), driverId: b.driverId ? uuid(b.driverId, 'driverId') : undefined, stationId: b.stationId ? uuid(b.stationId, 'stationId') : undefined, maxLiters: dec(b.maxLiters, 'maxLiters'), validFrom: date(b.validFrom, 'validFrom'), validTo: date(b.validTo, 'validTo'), vehicleType: b.vehicleType, tankCapacity: b.tankCapacity }); });
  route('POST', '/api/visitors/:id/decision', 'visitor.approve', (r, u) => ctl.decideVisitorPermit(db, u, uuid((r.params as any).id, 'id'), !!body(r).approve));
  route('POST', '/api/attachments', null, (r, u) => { const b = body(r); return ctl.saveAttachment(db, cfg, u, str(b.data, 'data', { max: 10_000_000 }), str(b.mime, 'mime', { max: 60 })); });
  app.get('/api/attachments/:id', async (req, reply) => {
    const hdr = req.headers.authorization;
    const u = await auth.authenticate(db, hdr?.startsWith('Bearer ') ? hdr.slice(7) : undefined);
    const a = await ctl.readAttachment(db, cfg, u, uuid((req.params as any).id, 'id'));
    reply.header('Content-Type', a.mime).header('Content-Disposition', 'inline').header('Cache-Control', 'private, no-store');
    return reply.send(a.data);
  });
  route('POST', '/api/shifts/open', 'shifts.manage', (r, u) => mst.openShift(db, u, body(r).readings ?? {}));
  route('POST', '/api/shifts/close', 'shifts.manage', (r, u) => mst.closeShift(db, u, body(r).readings ?? {}, body(r).handoverTo, body(r).notes));
  route('POST', '/api/shifts/:id/confirm-handover', 'shifts.manage', (r, u) => mst.confirmHandover(db, u, uuid((r.params as any).id, 'id')));
  route('GET', '/api/shifts', 'shifts.manage', async (_r, u) => (await db.query<any>(`SELECT sh.*, us.username FROM station_shifts sh JOIN users us ON us.id=sh.employee_id WHERE ($1::uuid IS NULL OR sh.station_id=$1) ORDER BY sh.started_at DESC LIMIT 100`, [u.stationId])).rows);

  // ───────────── dashboard, reports, audit ─────────────
  route('GET', '/api/dashboard', ['reports.view', 'fuel.view'], (r, u) => dashboard(db, cfg, u, qs(r)));
  route('GET', '/api/reports', 'reports.view', (_r, u) => rep.listReports(u));
  route('GET', '/api/reports/:code', 'reports.view', async (r, u) => {
    const q = qs(r); const code = (r.params as any).code as string;
    const p = { from: q.from, to: q.to, stationId: q.stationId, governorateId: q.governorateId, vehicleId: q.vehicleId, driverId: q.driverId, fuelTypeId: q.fuelTypeId };
    const lang = q.lang === 'en' ? 'en' : 'ar';
    const res = q.issue === '1' ? await rep.issueReport(db, cfg, u, code, p) : await rep.runReport(db, cfg, u, code, p);
    if (q.format === 'csv') return { __raw: rep.toCsv(res, lang), type: 'text/csv; charset=utf-8', name: `${code}.csv` };
    if (q.format === 'html') return { __raw: rep.toHtml(res, lang, u.fullName, (res as any).reportNo), type: 'text/html; charset=utf-8' };
    return res;
  });
  route('GET', '/api/audit', 'audit.view', async (r) => (await db.query<any>(`SELECT id, ts, actor_roles, action, entity, entity_id, ip, device_uid, data FROM audit_logs ORDER BY id DESC LIMIT $1`, [Math.min(Number(qs(r).limit ?? 200), 1000)])).rows);
  route('GET', '/api/audit/verify', 'audit.view', (_r, u) => db.tx(async (t) => { const v = await verifyAuditChain(t); await audit(t, { userId: u.id, roles: u.roles }, 'audit.verify', 'audit', undefined, v as any); return v; }));

  // ───────────── static front-ends ─────────────
  const pub = join(process.cwd(), 'public');
  if (existsSync(pub)) {
    await app.register(fastifyStatic, { root: pub, prefix: '/', wildcard: false, index: ['index.html'] });
    app.get('/driver', (_req, reply) => reply.redirect('/driver/'));
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'NOT_FOUND', message: 'Unknown endpoint' });
    return reply.status(404).send('Not found');
  });
  return { app, cfg, signer };
}
