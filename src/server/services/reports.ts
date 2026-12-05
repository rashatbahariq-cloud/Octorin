import type { Db } from '../db.ts';
import type { Config } from '../config.ts';
import { audit } from '../audit.ts';
import { E } from '../errors.ts';
import { can, type AuthUser } from './auth.ts';
import { scopeOf } from './master.ts';

export interface ReportParams {
  from?: string; to?: string; stationId?: string; governorateId?: string; vehicleId?: string; driverId?: string; fuelTypeId?: string;
}
interface Col { key: string; ar: string; en: string; sum?: boolean; num?: boolean }
interface Def { code: string; ar: string; en: string; perm: string; cols: Col[]; sql: string; scoped: boolean }
export interface ReportResult {
  code: string; titleAr: string; titleEn: string; columns: Col[]; rows: Record<string, any>[]; totals: Record<string, string>;
  params: Required<Pick<ReportParams, 'from' | 'to'>> & ReportParams; generatedAt: string; scopeNote: string;
}

/**
 * Every query receives the same 10 parameters so typing is deterministic:
 * $1 from, $2 to, $3 global-scope, $4 user governorate, $5 user station, $6 station, $7 vehicle, $8 driver, $9 fuel type, $10 timezone, $11 governorate filter.
 * The scope clause is applied server-side from the caller's identity; client filters can only narrow it.
 */
const RANGE = (col: string) => `${col} >= ($1::date)::timestamp AT TIME ZONE $10 AND ${col} < (($2::date) + 1)::timestamp AT TIME ZONE $10`;
const SCOPE = (st: string, gov: string) => `($3::boolean OR ${st} = $5 OR ${gov} = $4) AND ($6::uuid IS NULL OR ${st} = $6) AND ($11::uuid IS NULL OR ${gov} = $11)`;
const PAD = `AND ($7::uuid IS NULL OR $7::uuid IS NOT NULL) AND ($8::uuid IS NULL OR $8::uuid IS NOT NULL) AND ($9::uuid IS NULL OR $9::uuid IS NOT NULL)`;
const VDF = (v: string, d: string, f: string) => `AND ($7::uuid IS NULL OR ${v} = $7) AND ($8::uuid IS NULL OR ${d} = $8) AND ($9::uuid IS NULL OR ${f} = $9)`;

const L = (extra = '') => `${RANGE('l.occurred_at')} AND ${SCOPE('l.station_id', 'l.governorate_id')} ${VDF('l.vehicle_id', 'l.driver_id', 'l.fuel_type_id')} ${extra}`;

const D = (o: Def) => o;
const DEFS: Def[] = [
  D({ code: 'daily_operations', ar: 'تقرير العمليات اليومي', en: 'Daily Operations Report', perm: 'reports.view', scoped: true,
    cols: [{ key: 'day', ar: 'اليوم', en: 'Day' }, { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' },
      { key: 'ops', ar: 'عدد العمليات', en: 'Operations', num: true, sum: true }, { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true }],
    sql: `SELECT to_char(l.occurred_at AT TIME ZONE $10,'YYYY-MM-DD') AS day, s.code station, f.code fuel, count(*) FILTER (WHERE l.entry_type='dispense') ops,
            sum(l.liters) liters, sum(l.value) value
          FROM fuel_ledger l JOIN stations s ON s.id=l.station_id JOIN fuel_types f ON f.id=l.fuel_type_id
          WHERE l.entry_type IN ('dispense','reversal','correction') AND ${L()} GROUP BY 1,2,3 ORDER BY 1,2,3` }),
  D({ code: 'vehicle_statement', ar: 'كشف حركة مركبة', en: 'Vehicle Statement', perm: 'reports.view', scoped: true,
    cols: [{ key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'plate', ar: 'اللوحة', en: 'Plate' }, { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'driver', ar: 'السائق', en: 'Driver' },
      { key: 'type', ar: 'النوع', en: 'Entry' }, { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true }],
    sql: `SELECT to_char(l.occurred_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, v.plate_no plate, s.code station, d.full_name driver, l.entry_type type, l.liters, l.value
          FROM fuel_ledger l JOIN vehicles v ON v.id=l.vehicle_id JOIN stations s ON s.id=l.station_id LEFT JOIN drivers d ON d.id=l.driver_id
          WHERE ${L()} ORDER BY l.occurred_at, l.seq` }),
  D({ code: 'driver_statement', ar: 'كشف حركة سائق', en: 'Driver Statement', perm: 'reports.view', scoped: true,
    cols: [{ key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'driver', ar: 'السائق', en: 'Driver' }, { key: 'plate', ar: 'اللوحة', en: 'Plate' }, { key: 'station', ar: 'المحطة', en: 'Station' },
      { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true }],
    sql: `SELECT to_char(l.occurred_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, d.full_name driver, v.plate_no plate, s.code station, l.liters, l.value
          FROM fuel_ledger l JOIN drivers d ON d.id=l.driver_id JOIN vehicles v ON v.id=l.vehicle_id JOIN stations s ON s.id=l.station_id
          WHERE ${L()} ORDER BY d.full_name, l.occurred_at` }),
  D({ code: 'station_statement', ar: 'كشف حساب محطة', en: 'Station Statement', perm: 'reports.view', scoped: true,
    cols: [{ key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'ops', ar: 'العمليات', en: 'Operations', num: true, sum: true },
      { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true }],
    sql: `SELECT s.code station, f.code fuel, count(*) FILTER (WHERE l.entry_type='dispense') ops, sum(l.liters) liters, sum(l.value) value
          FROM fuel_ledger l JOIN stations s ON s.id=l.station_id JOIN fuel_types f ON f.id=l.fuel_type_id
          WHERE l.entry_type IN ('dispense','reversal','correction') AND ${L()} GROUP BY 1,2 ORDER BY 1,2` }),
  D({ code: 'governorate_summary', ar: 'ملخص المحافظات', en: 'Governorate Summary', perm: 'reports.view', scoped: true,
    cols: [{ key: 'gov', ar: 'المحافظة', en: 'Governorate' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'vehicles', ar: 'مركبات', en: 'Vehicles', num: true },
      { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true }],
    sql: `SELECT g.name_en gov, f.code fuel, count(DISTINCT l.vehicle_id) vehicles, sum(l.liters) liters, sum(l.value) value
          FROM fuel_ledger l JOIN governorates g ON g.id=l.governorate_id JOIN fuel_types f ON f.id=l.fuel_type_id
          WHERE l.entry_type IN ('dispense','reversal','correction') AND ${L()} GROUP BY 1,2 ORDER BY 1,2` }),
  D({ code: 'wallet_balances', ar: 'أرصدة محافظ المحطات', en: 'Station Wallet Balances', perm: 'reports.view', scoped: true,
    cols: [{ key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'model', ar: 'النموذج', en: 'Model' },
      { key: 'fin', ar: 'الرصيد المالي', en: 'Financial balance', num: true, sum: true }, { key: 'lit', ar: 'رصيد اللترات', en: 'Liter balance', num: true, sum: true },
      { key: 'reserved', ar: 'محجوز', en: 'Reserved L', num: true, sum: true }, { key: 'dues', ar: 'مستحقات المحطة', en: 'Station dues', num: true, sum: true },
      { key: 'paid', ar: 'المدفوع', en: 'Paid', num: true, sum: true }, { key: 'under', ar: 'قيد المطابقة', en: 'Under reconciliation', num: true, sum: true }],
    sql: `SELECT s.code station, f.code fuel, coalesce(w.contract_model,'—') || ' / ' || w.contract_status model, w.financial_balance fin, w.liter_balance lit,
            w.reserved_liters reserved, w.station_dues dues, w.paid_amount paid, w.under_reconciliation_amount under
          FROM station_wallets w JOIN stations s ON s.id=w.station_id JOIN fuel_types f ON f.id=w.fuel_type_id
          WHERE ($1::date IS NOT NULL AND $2::date IS NOT NULL AND $10::text IS NOT NULL) AND ${SCOPE('w.station_id', 's.governorate_id')} ${VDF('$7::uuid', '$8::uuid', 'w.fuel_type_id')} ORDER BY 1,2` }),
  D({ code: 'funding_register', ar: 'سجل التمويل', en: 'Funding Register', perm: 'reports.view', scoped: true,
    cols: [{ key: 'doc', ar: 'المستند', en: 'Document' }, { key: 'date', ar: 'التاريخ', en: 'Date' }, { key: 'funder', ar: 'الممول', en: 'Funder' }, { key: 'station', ar: 'المحطة', en: 'Station' },
      { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'amount', ar: 'المبلغ', en: 'Amount', num: true, sum: true }, { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'status', ar: 'الحالة', en: 'Status' }],
    sql: `SELECT ft.doc_no doc, to_char(ft.funded_at,'YYYY-MM-DD') date, ft.funder, s.code station, f.code fuel, ft.amount, coalesce(ft.liters,0) liters, ft.status
          FROM funding_transactions ft JOIN stations s ON s.id=ft.station_id JOIN fuel_types f ON f.id=ft.fuel_type_id
          WHERE ft.funded_at BETWEEN $1::date AND $2::date AND ${SCOPE('ft.station_id', 's.governorate_id')} ${VDF('$7::uuid', '$8::uuid', 'ft.fuel_type_id')} AND $10::text IS NOT NULL ORDER BY ft.funded_at, ft.doc_no` }),
  D({ code: 'price_register', ar: 'سجل الأسعار', en: 'Price Register', perm: 'reports.view', scoped: false,
    cols: [{ key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'price', ar: 'السعر', en: 'Price', num: true }, { key: 'from', ar: 'من', en: 'From' },
      { key: 'to', ar: 'إلى', en: 'To' }, { key: 'status', ar: 'الحالة', en: 'Status' }],
    sql: `SELECT f.code fuel, coalesce(s.code,'ALL') station, p.price, to_char(p.effective_from AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') "from",
            coalesce(to_char(p.effective_to AT TIME ZONE $10,'YYYY-MM-DD HH24:MI'),'—') "to", p.status
          FROM fuel_prices p JOIN fuel_types f ON f.id=p.fuel_type_id LEFT JOIN stations s ON s.id=p.station_id
          WHERE p.effective_from < (($2::date)+1)::timestamp AT TIME ZONE $10 AND (p.effective_to IS NULL OR p.effective_to >= ($1::date)::timestamp AT TIME ZONE $10)
            AND ($3::boolean OR $3::boolean IS NULL) AND ($9::uuid IS NULL OR p.fuel_type_id=$9) ${PAD.replace('AND', 'AND')} AND ($4::uuid IS NULL OR $5::uuid IS NULL OR $6::uuid IS NULL OR $11::uuid IS NULL OR true)
          ORDER BY f.code, p.effective_from` }),
  D({ code: 'fuel_ledger', ar: 'دفتر الوقود (اللترات)', en: 'Fuel Ledger', perm: 'reports.view', scoped: true,
    cols: [{ key: 'seq', ar: 'تسلسل', en: 'Seq', num: true }, { key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'type', ar: 'النوع', en: 'Type' }, { key: 'station', ar: 'المحطة', en: 'Station' },
      { key: 'plate', ar: 'اللوحة', en: 'Plate' }, { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'price', ar: 'السعر', en: 'Price', num: true }, { key: 'value', ar: 'القيمة', en: 'Value', num: true, sum: true },
      { key: 'conn', ar: 'الاتصال', en: 'Connectivity' }],
    sql: `SELECT l.seq, to_char(l.occurred_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, l.entry_type type, s.code station, v.plate_no plate, l.liters, l.unit_price price, l.value, l.connectivity conn
          FROM fuel_ledger l JOIN stations s ON s.id=l.station_id LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE ${L()} ORDER BY l.seq` }),
  D({ code: 'financial_ledger', ar: 'الدفتر المالي', en: 'Financial Ledger', perm: 'finance.manage', scoped: true,
    cols: [{ key: 'seq', ar: 'تسلسل', en: 'Seq', num: true }, { key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'kind', ar: 'النوع', en: 'Kind' }, { key: 'station', ar: 'المحطة', en: 'Station' },
      { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'amount', ar: 'المبلغ', en: 'Amount', num: true, sum: true }, { key: 'desc', ar: 'البيان', en: 'Description' }],
    sql: `SELECT fl.seq, to_char(fl.created_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, fl.kind, s.code station, f.code fuel, fl.amount, coalesce(fl.description,'') "desc"
          FROM financial_ledger fl JOIN stations s ON s.id=fl.station_id JOIN fuel_types f ON f.id=fl.fuel_type_id
          WHERE ${RANGE('fl.created_at')} AND ${SCOPE('fl.station_id', 's.governorate_id')} ${VDF('$7::uuid', '$8::uuid', 'fl.fuel_type_id')} ORDER BY fl.seq` }),
  D({ code: 'reconciliation', ar: 'تقرير المطابقة (النظام / العداد / الفواتير / الدفعات)', en: 'Reconciliation (System / Pump / Invoices / Payments)', perm: 'finance.manage', scoped: true,
    cols: [{ key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' }, { key: 'period', ar: 'الفترة', en: 'Period' },
      { key: 'sys', ar: 'لترات النظام', en: 'System L', num: true, sum: true }, { key: 'pump', ar: 'لترات العداد', en: 'Pump L', num: true, sum: true }, { key: 'inv', ar: 'لترات الفاتورة', en: 'Invoiced L', num: true, sum: true },
      { key: 'dpump', ar: 'فرق العداد', en: 'Pump diff', num: true, sum: true }, { key: 'dinv', ar: 'فرق الفاتورة', en: 'Invoice diff', num: true, sum: true },
      { key: 'val', ar: 'قيمة النظام', en: 'System value', num: true, sum: true }, { key: 'paid', ar: 'المدفوع', en: 'Paid', num: true, sum: true }, { key: 'status', ar: 'الحالة', en: 'Status' }],
    sql: `SELECT s.code station, f.code fuel, to_char(r.period_start,'YYYY-MM-DD') || ' → ' || to_char(r.period_end,'YYYY-MM-DD') period, r.system_liters sys, r.pump_liters pump,
            coalesce(r.invoiced_liters,0) inv, r.diff_liters_pump dpump, coalesce(r.diff_liters_invoice,0) dinv, r.system_value val, r.paid_value paid, r.status
          FROM reconciliation_records r JOIN stations s ON s.id=r.station_id JOIN fuel_types f ON f.id=r.fuel_type_id
          WHERE r.period_end >= $1::date AND r.period_start <= $2::date AND ${SCOPE('r.station_id', 's.governorate_id')} ${VDF('$7::uuid', '$8::uuid', 'r.fuel_type_id')} AND $10::text IS NOT NULL ORDER BY 1,2,r.period_start` }),
  D({ code: 'pump_comparison', ar: 'مقارنة عدادات المضخات', en: 'Pump Meter Comparison', perm: 'reports.view', scoped: true,
    cols: [{ key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'tx', ar: 'العملية', en: 'Transaction' }, { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'pump', ar: 'المضخة', en: 'Pump' },
      { key: 'before', ar: 'قبل', en: 'Before', num: true }, { key: 'after', ar: 'بعد', en: 'After', num: true }, { key: 'liters', ar: 'المسجل', en: 'Recorded L', num: true, sum: true }, { key: 'diff', ar: 'الفرق', en: 'Diff', num: true, sum: true }],
    sql: `SELECT to_char(t.occurred_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, t.tx_no tx, s.code station, p.pump_no pump, t.pump_before before, t.pump_after after, t.liters, t.pump_diff_liters diff
          FROM fuel_transactions t JOIN stations s ON s.id=t.station_id LEFT JOIN pumps p ON p.id=t.pump_id
          WHERE t.status IN ('approved','pending_review','reversed') AND ${RANGE('t.occurred_at')} AND ${SCOPE('t.station_id', 't.station_governorate_id')} ${VDF('t.vehicle_id', 't.driver_id', 't.fuel_type_id')} ORDER BY t.occurred_at` }),
  D({ code: 'clearing', ar: 'التسوية بين المحافظات', en: 'Inter-governorate Clearing', perm: 'clearing.manage', scoped: false,
    cols: [{ key: 'debtor', ar: 'المحافظة المدينة (المركبة)', en: 'Debtor (vehicle home)' }, { key: 'creditor', ar: 'المحافظة الدائنة (المحطة)', en: 'Creditor (station)' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' },
      { key: 'liters', ar: 'اللترات', en: 'Liters', num: true, sum: true }, { key: 'amount', ar: 'المبلغ', en: 'Amount', num: true, sum: true }],
    sql: `SELECT dg.name_en debtor, cg.name_en creditor, f.code fuel, sum(t.liters) liters, sum(t.value) amount
          FROM fuel_transactions t JOIN governorates dg ON dg.id=t.vehicle_home_governorate_id JOIN governorates cg ON cg.id=t.station_governorate_id JOIN fuel_types f ON f.id=t.fuel_type_id
          WHERE t.status='approved' AND t.vehicle_home_governorate_id <> t.station_governorate_id AND ${RANGE('t.occurred_at')}
            AND ($3::boolean OR $3::boolean IS NULL) AND ($9::uuid IS NULL OR t.fuel_type_id=$9) AND ($6::uuid IS NULL OR t.station_id=$6) AND ($11::uuid IS NULL OR t.station_governorate_id=$11)
            AND ($4::uuid IS NULL OR $5::uuid IS NULL OR $7::uuid IS NULL OR $8::uuid IS NULL OR true) GROUP BY 1,2,3 ORDER BY 1,2,3` }),
  D({ code: 'alerts_register', ar: 'سجل التنبيهات', en: 'Alerts Register', perm: 'alerts.view', scoped: true,
    cols: [{ key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'rule', ar: 'القاعدة', en: 'Rule' }, { key: 'sev', ar: 'الأهمية', en: 'Severity' }, { key: 'station', ar: 'المحطة', en: 'Station' },
      { key: 'plate', ar: 'اللوحة', en: 'Plate' }, { key: 'status', ar: 'الحالة', en: 'Status' }, { key: 'notes', ar: 'الملاحظات', en: 'Notes' }],
    sql: `SELECT to_char(a.created_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, a.rule_code rule, a.severity sev, coalesce(s.code,'—') station, coalesce(v.plate_no,'—') plate, a.status, coalesce(a.notes,'') notes
          FROM alerts a LEFT JOIN stations s ON s.id=a.station_id LEFT JOIN vehicles v ON v.id=a.vehicle_id
          WHERE ${RANGE('a.created_at')} AND ($3::boolean OR a.station_id=$5 OR s.governorate_id=$4) AND ($6::uuid IS NULL OR a.station_id=$6) AND ($11::uuid IS NULL OR s.governorate_id=$11)
            ${VDF('a.vehicle_id', '$8::uuid', '$9::uuid')} ORDER BY a.created_at` }),
  D({ code: 'disputes_register', ar: 'سجل الاعتراضات والتحقيقات', en: 'Disputes & Investigations', perm: 'reports.view', scoped: true,
    cols: [{ key: 'ref', ar: 'المرجع', en: 'Ref' }, { key: 'at', ar: 'التاريخ', en: 'Date' }, { key: 'tx', ar: 'العملية', en: 'Transaction' }, { key: 'party', ar: 'الجهة', en: 'Party' },
      { key: 'status', ar: 'الحالة', en: 'Status' }, { key: 'decision', ar: 'قرار المحاسب', en: 'Accountant decision' }, { key: 'impact', ar: 'الأثر المالي', en: 'Financial impact', num: true, sum: true }],
    sql: `SELECT d.ref_no ref, to_char(d.created_at AT TIME ZONE $10,'YYYY-MM-DD') at, t.tx_no tx, coalesce(d.party,'—') party, d.status, coalesce(d.accountant_decision,'—') decision, coalesce(d.financial_impact,0) impact
          FROM disputes d JOIN fuel_transactions t ON t.id=d.transaction_id
          WHERE ${RANGE('d.created_at')} AND ${SCOPE('t.station_id', 't.station_governorate_id')} ${VDF('t.vehicle_id', 't.driver_id', 't.fuel_type_id')} ORDER BY d.created_at` }),
  D({ code: 'offline_sync_log', ar: 'سجل العمل دون اتصال والمزامنة', en: 'Offline & Sync Log', perm: 'reports.view', scoped: true,
    cols: [{ key: 'at', ar: 'استلام', en: 'Received' }, { key: 'device', ar: 'الجهاز', en: 'Device' }, { key: 'status', ar: 'الحالة', en: 'Status' }, { key: 'reason', ar: 'السبب/النتيجة', en: 'Result' }],
    sql: `SELECT to_char(q.received_at AT TIME ZONE $10,'YYYY-MM-DD HH24:MI') at, coalesce(d.label, d.device_uid) device, q.status, coalesce(q.result->>'reason', q.result->>'txNo','') reason
          FROM offline_sync_queue q JOIN devices d ON d.id=q.device_id
          WHERE ${RANGE('q.received_at')} AND ($3::boolean OR d.station_id=$5) AND ($6::uuid IS NULL OR d.station_id=$6) AND ($11::uuid IS NULL OR $11::uuid IS NOT NULL)
            ${VDF('$7::uuid', '$8::uuid', '$9::uuid')} AND ($4::uuid IS NULL OR true) ORDER BY q.received_at` }),
  D({ code: 'cycle_closure', ar: 'تقرير إغلاق الدورة التشغيلية', en: 'Operational Cycle Closure', perm: 'reports.view', scoped: true,
    cols: [{ key: 'cycle', ar: 'الدورة', en: 'Cycle', num: true }, { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' },
      { key: 'funded', ar: 'الممول', en: 'Funded', num: true, sum: true }, { key: 'dl', ar: 'لترات مصروفة', en: 'Dispensed L', num: true, sum: true }, { key: 'dv', ar: 'قيمة مصروفة', en: 'Dispensed value', num: true, sum: true },
      { key: 'rl', ar: 'متبقي لترات', en: 'Remaining L', num: true, sum: true }, { key: 'ra', ar: 'متبقي مبلغ', en: 'Remaining amount', num: true, sum: true }, { key: 'disp', ar: 'المعالجة', en: 'Disposition' }, { key: 'status', ar: 'الحالة', en: 'Status' }],
    sql: `SELECT c.cycle_no cycle, s.code station, f.code fuel, cc.funded_amount funded, cc.dispensed_liters dl, cc.dispensed_value dv, cc.remaining_liters rl, cc.remaining_amount ra,
            coalesce(cc.disposition,'—') disp, cc.status
          FROM cycle_closures cc JOIN operational_cycles c ON c.id=cc.cycle_id JOIN stations s ON s.id=cc.station_id JOIN fuel_types f ON f.id=cc.fuel_type_id
          WHERE (c.start_date <= $2::date AND coalesce(c.end_date, $2::date) >= $1::date) AND ${SCOPE('cc.station_id', 's.governorate_id')} ${VDF('$7::uuid', '$8::uuid', 'cc.fuel_type_id')} AND $10::text IS NOT NULL ORDER BY c.cycle_no, 2, 3` }),
  D({ code: 'audit_trail', ar: 'سجل التدقيق', en: 'Audit Trail', perm: 'audit.view', scoped: false,
    cols: [{ key: 'id', ar: '#', en: '#', num: true }, { key: 'at', ar: 'الوقت', en: 'Time' }, { key: 'actor', ar: 'المنفذ', en: 'Actor' }, { key: 'action', ar: 'الإجراء', en: 'Action' }, { key: 'entity', ar: 'الكيان', en: 'Entity' }],
    sql: `SELECT a.id, to_char(a.ts AT TIME ZONE $10,'YYYY-MM-DD HH24:MI:SS') at, coalesce(u.username,'system') actor, a.action, coalesce(a.entity,'') || ' ' || coalesce(a.entity_id,'') entity
          FROM audit_logs a LEFT JOIN users u ON u.id::text = a.actor_id::text
          WHERE ${RANGE('a.ts')} AND ($3::boolean OR $3::boolean IS NULL) AND ($4::uuid IS NULL OR $5::uuid IS NULL OR $6::uuid IS NULL OR $11::uuid IS NULL OR true) ${PAD} ORDER BY a.id LIMIT 5000` }),
];

export const REPORT_CODES = DEFS.map((d) => d.code);
export const listReports = (u: AuthUser) => DEFS.filter((d) => can(u, d.perm)).map((d) => ({ code: d.code, ar: d.ar, en: d.en }));

/** Exact decimal summation (3 dp) so printed totals match the ledger to the last unit. */
function sum3(vals: any[]): string {
  let t = 0n;
  for (const v of vals) {
    if (v == null || v === '') continue;
    const [i, f = ''] = String(v).split('.');
    const neg = i.startsWith('-');
    const n = BigInt(i.replace('-', '') || '0') * 1000n + BigInt((f + '000').slice(0, 3));
    t += neg ? -n : n;
  }
  const neg = t < 0n; const a = neg ? -t : t;
  return `${neg ? '-' : ''}${a / 1000n}.${String(a % 1000n).padStart(3, '0')}`;
}

export async function runReport(db: Db, cfg: Config, u: AuthUser, code: string, p: ReportParams): Promise<ReportResult> {
  const def = DEFS.find((d) => d.code === code);
  if (!def) throw E(404, 'UNKNOWN_REPORT');
  if (!can(u, def.perm)) throw E(403, 'FORBIDDEN', `Missing permission ${def.perm}`);
  const today = new Date().toISOString().slice(0, 10);
  const to = p.to ?? today;
  const from = p.from ?? new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw E(400, 'VALIDATION', 'Invalid date range');
  for (const k of ['stationId', 'governorateId', 'vehicleId', 'driverId', 'fuelTypeId'] as const) {
    const v = (p as any)[k]; if (v && !/^[0-9a-f-]{36}$/i.test(v)) throw E(400, 'VALIDATION', `${k} must be a UUID`);
  }
  const sc = scopeOf(u);
  const args = [from, to, sc.global, sc.governorateId, sc.stationId, p.stationId ?? null, p.vehicleId ?? null, p.driverId ?? null, p.fuelTypeId ?? null, cfg.timezone, p.governorateId ?? null];
  const r = await db.query<any>(def.sql, args);
  const totals: Record<string, string> = {};
  for (const c of def.cols) if (c.sum) totals[c.key] = sum3(r.rows.map((x) => x[c.key]));
  return {
    code, titleAr: def.ar, titleEn: def.en, columns: def.cols, rows: r.rows, totals,
    params: { ...p, from, to }, generatedAt: new Date().toISOString(),
    scopeNote: sc.global ? 'All governorates' : sc.stationId ? 'Own station only' : 'Own governorate only',
  };
}

/** Official issue: records a numbered, immutable-by-convention report row and an audit entry. */
export async function issueReport(db: Db, cfg: Config, u: AuthUser, code: string, p: ReportParams) {
  if (!can(u, 'reports.issue')) throw E(403, 'FORBIDDEN', 'Missing permission reports.issue');
  const res = await runReport(db, cfg, u, code, p);
  const reportNo = await db.tx(async (t) => {
    const n = (await t.query<any>(`SELECT nextval('seq_report_no') n`)).rows[0].n;
    const no = `RPT-${new Date().getFullYear()}-${String(n).padStart(6, '0')}`;
    await t.query('INSERT INTO reports (report_no, type, params, generated_by) VALUES ($1,$2,$3,$4)', [no, code, JSON.stringify(res.params), u.id]);
    await audit(t, { userId: u.id, roles: u.roles }, 'report.issue', 'report', no, { code, rows: res.rows.length });
    return no;
  });
  return { ...res, reportNo };
}

const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function toCsv(res: ReportResult, lang: 'ar' | 'en'): string {
  const q = (v: any) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `"${('\'' + s).replace(/"/g, '""')}"` : s; };
  const head = res.columns.map((c) => q(lang === 'ar' ? c.ar : c.en)).join(',');
  const body = res.rows.map((r) => res.columns.map((c) => q(r[c.key])).join(',')).join('\r\n');
  return '﻿' + head + '\r\n' + body + '\r\n';
}

/** Printable A4 HTML with the company header. The logo slot loads /brand/logo.* if the company drops an official file in; no logo is invented. */
export function toHtml(res: ReportResult, lang: 'ar' | 'en', who: string, reportNo?: string): string {
  const rtl = lang === 'ar';
  const title = rtl ? res.titleAr : res.titleEn;
  const th = res.columns.map((c) => `<th class="${c.num ? 'n' : ''}">${esc(rtl ? c.ar : c.en)}</th>`).join('');
  const tr = res.rows.map((r) => `<tr>${res.columns.map((c) => `<td class="${c.num ? 'n' : ''}">${esc(r[c.key])}</td>`).join('')}</tr>`).join('');
  const tot = Object.keys(res.totals).length
    ? `<tr class="tot">${res.columns.map((c, i) => `<td class="${c.num ? 'n' : ''}">${c.sum ? esc(res.totals[c.key]) : i === 0 ? (rtl ? 'الإجمالي' : 'Total') : ''}</td>`).join('')}</tr>` : '';
  return `<!doctype html><html lang="${lang}" dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
@page{size:A4 landscape;margin:14mm}body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;color:#0b1b3a;margin:0;font-size:11px}
.hd{display:flex;align-items:center;gap:14px;border-bottom:3px solid #b8964a;padding-bottom:10px;margin-bottom:12px}
.logo{width:64px;height:64px;border:1px dashed #b8964a;display:flex;align-items:center;justify-content:center;font-size:9px;color:#8a6d2b;text-align:center}
.logo img{max-width:100%;max-height:100%}
h1{font-size:15px;margin:0;color:#0b2a5b}.sub{color:#555;font-size:11px}.meta{margin-inline-start:auto;text-align:${rtl ? 'left' : 'right'};font-size:10px;color:#444}
table{border-collapse:collapse;width:100%}th{background:#0b2a5b;color:#fff;padding:5px 6px;font-size:10px;text-align:start}td{padding:4px 6px;border-bottom:1px solid #d9dde6}
td.n,th.n{text-align:end;font-variant-numeric:tabular-nums}tr:nth-child(even) td{background:#f6f7fa}.tot td{font-weight:700;border-top:2px solid #0b2a5b;background:#fff!important}
.sig{display:flex;gap:30px;margin-top:34px}.sig div{flex:1;border-top:1px solid #333;padding-top:4px;font-size:10px;color:#444}
.draft{color:#a33;font-weight:700}.foot{margin-top:10px;font-size:9px;color:#777}
</style></head><body>
<div class="hd"><div class="logo"><img src="/brand/logo.svg" onerror="this.parentNode.textContent='${rtl ? 'مكان الشعار' : 'LOGO'}'" alt=""></div>
<div><h1>المرساة الذهبية للتجارة العامة – UN</h1><div class="sub">Al Marsaa Al Thahabia General Trading – UN</div><div class="sub"><b>${esc(title)}</b></div></div>
<div class="meta">${reportNo ? `${rtl ? 'رقم التقرير' : 'Report no.'}: <b>${esc(reportNo)}</b>` : `<span class="draft">${rtl ? 'نسخة غير رسمية (غير مُصدرة)' : 'UNOFFICIAL COPY (not issued)'}</span>`}<br>
${rtl ? 'الفترة' : 'Period'}: ${esc(res.params.from)} → ${esc(res.params.to)}<br>${rtl ? 'أُعد بواسطة' : 'Prepared by'}: ${esc(who)}<br>${esc(res.generatedAt)}<br>${esc(res.scopeNote)}</div></div>
<table><thead><tr>${th}</tr></thead><tbody>${tr}${tot}</tbody></table>
<div class="sig"><div>${rtl ? 'أعدّه' : 'Prepared by'}</div><div>${rtl ? 'راجعه (المحاسب)' : 'Reviewed (Accountant)'}</div><div>${rtl ? 'اعتمده (الإدارة)' : 'Approved (Management)'}</div></div>
<div class="foot">${rtl ? 'مولّد من دفاتر الوقود والمالية غير القابلة للتعديل. ' : 'Generated from the append-only fuel and financial ledgers. '}${res.rows.length} ${rtl ? 'سجل' : 'rows'}.</div>
</body></html>`;
}
