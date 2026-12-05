/**
 * DEMO DATA ONLY. Every record created here is flagged is_demo / prefixed DEMO and must never be used in production.
 * The same builder is used by the automated tests so they exercise the real approval path (maker-checker, MFA bypass only via config).
 */
import type { Db } from './db.ts';
import { dayIn, loadConfig, type Config } from './config.ts';
import { randomToken } from './crypto.ts';
import * as auth from './services/auth.ts';
import * as fin from './services/finance.ts';
import * as mst from './services/master.ts';
import type { AuthUser } from './services/auth.ts';

export interface DemoWorld {
  password: string;
  cfg: Config;
  as: (username: string, deviceUid?: string, app?: 'staff' | 'driver') => Promise<AuthUser>;
  ids: Record<string, string>;
  vehicles: { id: string; plate: string; qr: string; gov: string }[];
  drivers: { id: string; userId: string; username: string }[];
  stations: Record<string, string>;
  fuel: { gasoline: string; diesel: string };
  govs: Record<string, string>;
}

export const DEMO_USERS: [string, string, string[], string | null][] = [
  // username, full name, roles, station code
  ['demo_admin', 'DEMO Super Admin', ['super_admin'], null],
  ['demo_exec', 'DEMO Executive Manager', ['executive_manager'], null],
  ['demo_ops', 'DEMO Operations Manager', ['operations_manager'], null],
  ['demo_fin', 'DEMO Financial Manager', ['financial_manager'], null],
  ['demo_acc', 'DEMO Accountant', ['accountant'], null],
  ['demo_audit', 'DEMO Internal Auditor', ['internal_auditor'], null],
  ['demo_ro', 'DEMO Read Only', ['read_only'], null],
  ['demo_krb_mgr', 'DEMO Karbala Station Manager', ['station_manager'], 'ST-KRB'],
  ['demo_krb_w1', 'DEMO Karbala Worker 1', ['station_employee'], 'ST-KRB'],
  ['demo_krb_w2', 'DEMO Karbala Worker 2', ['station_employee'], 'ST-KRB'],
  ['demo_njf_w1', 'DEMO Najaf Worker 1', ['station_employee'], 'ST-NJF'],
  ['demo_smw_w1', 'DEMO Samawah Worker 1', ['station_employee'], 'ST-SMW'],
  ['demo_dwn_w1', 'DEMO Diwaniyah Worker 1', ['station_employee'], 'ST-DWN'],
];

export async function seedDemo(db: Db, opts: { password?: string; cfg?: Partial<Config> } = {}): Promise<DemoWorld> {
  const cfg = loadConfig({ enforceMfa: false, ...opts.cfg });
  const password = opts.password ?? process.env.DEMO_PASSWORD ?? randomToken(12);
  const sys = { roles: ['seed'] };
  const q1 = async (sql: string, p: any[] = []) => (await db.query<any>(sql, p)).rows[0];

  const govs: Record<string, string> = {};
  for (const g of (await db.query<any>('SELECT id, code FROM governorates')).rows) govs[g.code] = g.id;
  const stations: Record<string, string> = {};
  for (const s of (await db.query<any>('SELECT id, code FROM stations')).rows) stations[s.code] = s.id;
  const fuel = { gasoline: (await q1(`SELECT id FROM fuel_types WHERE code='GASOLINE_IMPROVED'`)).id, diesel: (await q1(`SELECT id FROM fuel_types WHERE code='DIESEL'`)).id };

  const ids: Record<string, string> = {};
  for (const [username, fullName, roleCodes, st] of DEMO_USERS) {
    const gov = st ? (await q1('SELECT governorate_id g FROM stations WHERE code=$1', [st])).g : null;
    ids[username] = await auth.createUser(db, sys, { username, password, fullName, roleCodes, stationId: st ? stations[st] : null, governorateId: gov, isDemo: true });
  }

  const as = async (username: string, deviceUid = `dev-${username}-0001`, app: 'staff' | 'driver' = 'staff') => {
    const r = await auth.login(db, cfg, { username, password, deviceUid, app, deviceLabel: `demo ${username}` });
    return auth.authenticate(db, r.token);
  };

  const acc = await as('demo_acc'); const fm = await as('demo_fin'); const ops = await as('demo_ops'); const adm = await as('demo_admin');

  // Fleet (DEMO plates) — 4 vehicles, one per governorate, plus drivers with time-bound authorizations.
  const vehicles: DemoWorld['vehicles'] = []; const drivers: DemoWorld['drivers'] = [];
  const govCodes = ['KRB', 'NJF', 'SMW', 'DWN'];
  const now = Date.now();
  for (let i = 0; i < govCodes.length; i++) {
    const code = govCodes[i];
    const v = await mst.createVehicle(db, adm, { plateNo: `DEMO-${code}-${100 + i}`, homeGovernorateId: govs[code], costCenter: `CC-${code}`, vehicleType: 'Pickup', fuelTypeId: i % 2 === 0 ? fuel.gasoline : fuel.diesel,
      tankCapacityLiters: '80', perFillLimitLiters: '60', dailyLimitLiters: '100', monthlyLimitLiters: '800', currentOdometer: '10000', isDemo: true });
    vehicles.push({ id: v.id, plate: v.plate_no, qr: v.qr_token, gov: code });
    const d = await mst.createDriver(db, adm, { username: `demo_driver_${code.toLowerCase()}`, password, fullName: `DEMO Driver ${code}`, phone: `+9647000000${i}`, governorateId: govs[code], isDemo: true });
    drivers.push({ id: d.id, userId: d.user_id, username: `demo_driver_${code.toLowerCase()}` });
    await mst.grantDriverAuth(db, adm, { driverId: d.id, vehicleId: v.id, validFrom: new Date(now - 864e5).toISOString(), validTo: new Date(now + 30 * 864e5).toISOString() });
  }

  // Pumps (DEMO) for each station/fuel so fueling can be exercised. Real pumps/tanks must be entered by administration.
  for (const sc of Object.keys(stations)) {
    for (const [fk, fid] of [['G', fuel.gasoline], ['D', fuel.diesel]] as const) {
      await mst.createPump(db, adm, { stationId: stations[sc], fuelTypeId: fid, pumpNo: `DEMO-${fk}1`, serialNo: `DEMO-SN-${sc}-${fk}`, initialReading: '1000' });
    }
  }

  // Prices, contract models and funding go through real maker-checker (accountant proposes, financial manager approves).
  for (const [fid, price] of [[fuel.gasoline, '650'], [fuel.diesel, '500']] as const) {
    const p = await fin.proposePrice(db, acc, { fuelTypeId: fid, price, effectiveFrom: new Date(now - 3600e3).toISOString(), notes: 'DEMO price' });
    await fin.decidePrice(db, fm, p.id, true);
  }
  for (const sc of Object.keys(stations)) for (const fid of [fuel.gasoline, fuel.diesel]) {
    await fin.requestContract(db, acc, stations[sc], fid, 'amount');
    const w = await q1('SELECT id FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2', [stations[sc], fid]);
    await fin.decideContract(db, fm, w.id, true);
  }
  await fin.openCycle(db, ops, undefined, cfg.timezone);
  for (const sc of Object.keys(stations)) for (const fid of [fuel.gasoline, fuel.diesel]) {
    const f = await fin.createFunding(db, acc, { funder: 'DEMO Funder', stationId: stations[sc], fuelTypeId: fid, amount: '5000000', fundedAt: dayIn(cfg.timezone) });
    await fin.decideFunding(db, fm, f.id, true);
  }

  return { password, cfg, as, ids, vehicles, drivers, stations, fuel, govs };
}

export async function seedDemoCli(db: Db) {
  const w = (await seedDemo(db));
  return { users: [...DEMO_USERS.map((u) => u[0]), ...w.drivers.map((d) => d.username)], password: w.password, note: 'DEMO data only. MFA is required for admin roles at first sign-in unless MFA_ENFORCE=false.' };
}
