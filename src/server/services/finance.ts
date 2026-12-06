import type { Db, Tx } from '../db.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { mayApproveOwn, type AuthUser } from './auth.ts';
import { activeCycle } from './fuel.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });
const num = (v: any) => Number(v);
const sod = (a: string, b: string, what: string) => {
  if (a === b) throw E(403, 'SEGREGATION_OF_DUTIES', `The person who created the ${what} cannot approve it`);
};

// ───────────────────────────── Prices (maker-checker) ─────────────────────────────

export async function proposePrice(db: Db, u: AuthUser, i: { fuelTypeId: string; stationId?: string; price: string; currency?: string; effectiveFrom: string; effectiveTo?: string; notes?: string; attachmentId?: string }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>(
      `INSERT INTO fuel_prices (fuel_type_id, station_id, price, currency, effective_from, effective_to, notes, supporting_attachment_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [i.fuelTypeId, i.stationId ?? null, i.price, i.currency ?? 'IQD', i.effectiveFrom, i.effectiveTo ?? null, i.notes ?? null, i.attachmentId ?? null, u.id])).rows[0];
    await audit(t, ctxOf(u), 'price.propose', 'fuel_price', r.id, { price: i.price, station: i.stationId ?? 'ALL' });
    return r;
  });
}

export async function decidePrice(db: Db, u: AuthUser, id: string, approve: boolean) {
  return db.tx(async (t) => {
    const p = (await t.query<any>('SELECT * FROM fuel_prices WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p || p.status !== 'pending') throw E(409, 'NOT_PENDING');
    const self = p.created_by === u.id; if (self && !(await mayApproveOwn(t, u))) sod(p.created_by, u.id, 'price change');
    if (!approve) {
      await t.query(`UPDATE fuel_prices SET status='rejected', approved_by=$2, approved_at=now() WHERE id=$1`, [id, u.id]);
      await audit(t, ctxOf(u), 'price.reject', 'fuel_price', id);
      return { status: 'rejected' };
    }
    // A price can never take effect retroactively: if it was approved late, it starts now.
    const upd = (await t.query<any>(
      `UPDATE fuel_prices SET status='approved', approved_by=$2, approved_at=now(), effective_from = GREATEST(effective_from, now()), self_approved=$3 WHERE id=$1 RETURNING *`, [id, u.id, self])).rows[0];
    await t.query(
      `UPDATE fuel_prices SET effective_to = $3 WHERE fuel_type_id=$1 AND station_id IS NOT DISTINCT FROM $2 AND status='approved'
         AND id<>$4 AND effective_from < $3 AND (effective_to IS NULL OR effective_to > $3)`, [p.fuel_type_id, p.station_id, upd.effective_from, id]);
    await audit(t, ctxOf(u), 'price.approve', 'fuel_price', id, { price: p.price, effective_from: upd.effective_from, selfApproved: self });
    return { status: 'approved', price: upd };
  });
}

// ───────────────────────────── Wallet financial model ─────────────────────────────

export async function requestContract(db: Db, u: AuthUser, stationId: string, fuelTypeId: string, model: 'amount' | 'fixed_quantity') {
  return db.tx(async (t) => {
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [stationId, fuelTypeId])).rows[0];
    if (!w) throw E(404, 'WALLET_NOT_FOUND');
    if (w.contract_status === 'approved' && w.contract_model !== model &&
      (num(w.financial_balance) > 0 || num(w.liter_balance) > 0 || num(w.reserved_liters) > 0))
      throw E(409, 'WALLET_HAS_BALANCE', 'Cannot change the financial model while balances exist');
    await t.query(`UPDATE station_wallets SET contract_model=$2, contract_status='pending_approval', contract_requested_by=$3, contract_approved_by=NULL WHERE id=$1`,
      [w.id, model, u.id]);
    await audit(t, ctxOf(u), 'wallet.contract_requested', 'station_wallet', w.id, { model });
    return { status: 'pending_approval', model };
  });
}

export async function decideContract(db: Db, u: AuthUser, walletId: string, approve: boolean) {
  return db.tx(async (t) => {
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE id=$1 FOR UPDATE', [walletId])).rows[0];
    if (!w || w.contract_status !== 'pending_approval') throw E(409, 'NOT_PENDING');
    sod(w.contract_requested_by, u.id, 'contract model');
    if (approve) await t.query(`UPDATE station_wallets SET contract_status='approved', contract_approved_by=$2 WHERE id=$1`, [walletId, u.id]);
    else await t.query(`UPDATE station_wallets SET contract_status='draft', contract_model=NULL WHERE id=$1`, [walletId]);
    await audit(t, ctxOf(u), approve ? 'wallet.contract_approved' : 'wallet.contract_rejected', 'station_wallet', walletId, { model: w.contract_model });
    return { status: approve ? 'approved' : 'draft' };
  });
}

// ───────────────────────────── Funding ─────────────────────────────

export async function createFunding(db: Db, u: AuthUser, i: { funder: string; stationId: string; fuelTypeId: string; amount?: string; liters?: string; referencePrice?: string; fundedAt: string; docNo?: string; currency?: string; attachmentIds?: string[] }) {
  return db.tx(async (t) => {
    const docNo = i.docNo ?? `FD-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_funding_no') n`)).rows[0].n).padStart(5, '0')}`;
    const r = (await t.query<any>(
      `INSERT INTO funding_transactions (doc_no, funder, station_id, fuel_type_id, amount, liters, reference_price, currency, funded_at, attachment_ids, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [docNo, i.funder, i.stationId, i.fuelTypeId, i.amount ?? '0', i.liters ?? null, i.referencePrice ?? null, i.currency ?? 'IQD', i.fundedAt, i.attachmentIds ?? [], u.id])).rows[0];
    await audit(t, ctxOf(u), 'funding.create', 'funding', r.id, { doc_no: docNo, amount: r.amount, liters: r.liters });
    return r;
  });
}

export async function decideFunding(db: Db, u: AuthUser, id: string, approve: boolean) {
  return db.tx(async (t) => {
    const f = (await t.query<any>('SELECT * FROM funding_transactions WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!f || f.status !== 'pending') throw E(409, 'NOT_PENDING');
    sod(f.created_by, u.id, 'funding document');
    if (!approve) {
      await t.query(`UPDATE funding_transactions SET status='rejected', approved_by=$2, approved_at=now() WHERE id=$1`, [id, u.id]);
      await audit(t, ctxOf(u), 'funding.reject', 'funding', id);
      return { status: 'rejected' };
    }
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [f.station_id, f.fuel_type_id])).rows[0];
    if (w.contract_status !== 'approved') throw E(422, 'WALLET_NOT_APPROVED', 'The financial model must be approved before funding is posted');
    const cycle = await activeCycle(t);
    if (!cycle) throw E(422, 'NO_OPEN_CYCLE');
    if (w.contract_model === 'amount' && num(f.amount) <= 0) throw E(422, 'AMOUNT_REQUIRED', 'Amount-based wallet needs a monetary funding');
    if (w.contract_model === 'fixed_quantity' && !(num(f.liters) > 0)) throw E(422, 'LITERS_REQUIRED', 'Fixed-quantity wallet needs a liter quantity');
    if (w.contract_model === 'amount')
      await t.query('UPDATE station_wallets SET financial_balance=financial_balance+$2::numeric, total_funded_amount=total_funded_amount+$2::numeric, updated_at=now() WHERE id=$1', [w.id, f.amount]);
    else
      await t.query(`UPDATE station_wallets SET liter_balance=liter_balance+$2::numeric, total_funded_liters=total_funded_liters+$2::numeric,
         total_funded_amount=total_funded_amount+$3::numeric, updated_at=now() WHERE id=$1`, [w.id, f.liters, f.amount]);
    await t.query(`UPDATE funding_transactions SET status='approved', approved_by=$2, approved_at=now(), cycle_id=$3 WHERE id=$1`, [id, u.id, cycle.id]);
    await t.query(
      `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, liters, currency, ref_type, ref_id, cycle_id, description, created_by, approved_by)
       VALUES ('funding',$1,$2,$3,$4,$5,'funding',$6,$7,$8,$9,$10)`,
      [f.station_id, f.fuel_type_id, f.amount, f.liters, f.currency, id, cycle.id, `Funding ${f.doc_no} from ${f.funder}`, f.created_by, u.id]);
    await audit(t, ctxOf(u), 'funding.approve', 'funding', id, { doc_no: f.doc_no, model: w.contract_model });
    return { status: 'approved' };
  });
}

// ───────────────────────────── Invoices, payments, reconciliation ─────────────────────────────

export async function recordInvoice(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; invoiceNo: string; liters: string; amount: string; description?: string }) {
  return db.tx(async (t) => {
    await t.query(`UPDATE station_wallets SET under_reconciliation_amount = under_reconciliation_amount + $3::numeric WHERE station_id=$1 AND fuel_type_id=$2`, [i.stationId, i.fuelTypeId, i.amount]);
    const cycle = await activeCycle(t);
    const r = (await t.query<any>(
      `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, liters, ref_type, cycle_id, description, created_by)
       VALUES ('invoice',$1,$2,$3,$4,'invoice',$5,$6,$7) RETURNING id`, [i.stationId, i.fuelTypeId, i.amount, i.liters, cycle?.id ?? null, `Invoice ${i.invoiceNo}. ${i.description ?? ''}`, u.id])).rows[0];
    await audit(t, ctxOf(u), 'finance.invoice', 'financial_ledger', r.id, { invoice_no: i.invoiceNo, amount: i.amount });
    return r;
  });
}

export async function recordPayment(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; amount: string; reference: string }) {
  return db.tx(async (t) => {
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [i.stationId, i.fuelTypeId])).rows[0];
    const outstanding = num(w.station_dues) - num(w.paid_amount);
    if (num(i.amount) > outstanding + 1e-9) throw E(422, 'PAYMENT_EXCEEDS_DUES', 'Payment exceeds outstanding station dues', { outstanding });
    await t.query('UPDATE station_wallets SET paid_amount = paid_amount + $2::numeric, updated_at=now() WHERE id=$1', [w.id, i.amount]);
    const cycle = await activeCycle(t);
    const r = (await t.query<any>(
      `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, currency, ref_type, cycle_id, description, created_by)
       VALUES ('payment',$1,$2,$3,$4,'payment',$5,$6,$7) RETURNING id`, [i.stationId, i.fuelTypeId, '-' + i.amount, w.currency, cycle?.id ?? null, `Payment ${i.reference}`, u.id])).rows[0];
    await audit(t, ctxOf(u), 'finance.payment', 'financial_ledger', r.id, { amount: i.amount, reference: i.reference });
    return r;
  });
}

/**
 * Independent three-way match: system ledger vs pump meters vs invoices. Paid amounts are tracked on their own:
 * liters leaving a wallet is NOT evidence of payment, and a payment is NOT evidence that quantities match.
 */
export async function reconcile(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; periodStart: string; periodEnd: string; invoicedLiters?: string; invoicedValue?: string; notes?: string }, tz: string) {
  return db.tx(async (t) => {
    const from = i.periodStart, to = i.periodEnd;
    const sys = (await t.query<any>(
      `SELECT COALESCE(SUM(liters),0) liters, COALESCE(SUM(value),0) value,
              COALESCE(SUM(liters) FILTER (WHERE entry_type='dispense'),0) gross
       FROM fuel_ledger WHERE station_id=$1 AND fuel_type_id=$2 AND occurred_at >= ($3::date)::timestamp AT TIME ZONE $5 AND occurred_at < ($4::date + 1)::timestamp AT TIME ZONE $5`, [i.stationId, i.fuelTypeId, from, to, tz])).rows[0];
    const pump = (await t.query<any>(
      `SELECT COALESCE(SUM(r.reading_after - r.reading_before),0) liters FROM pump_readings r JOIN pumps p ON p.id=r.pump_id
       WHERE p.station_id=$1 AND p.fuel_type_id=$2 AND r.recorded_at >= ($3::date)::timestamp AT TIME ZONE $5 AND r.recorded_at < ($4::date + 1)::timestamp AT TIME ZONE $5`, [i.stationId, i.fuelTypeId, from, to, tz])).rows[0];
    const paid = (await t.query<any>(
      `SELECT COALESCE(-SUM(amount),0) v FROM financial_ledger WHERE kind='payment' AND station_id=$1 AND fuel_type_id=$2 AND created_at >= ($3::date)::timestamp AT TIME ZONE $5 AND created_at < ($4::date + 1)::timestamp AT TIME ZONE $5`, [i.stationId, i.fuelTypeId, from, to, tz])).rows[0];
    const dPump = Math.round((num(sys.gross) - num(pump.liters)) * 1000) / 1000;
    const dInvL = i.invoicedLiters != null ? Math.round((num(sys.liters) - num(i.invoicedLiters)) * 1000) / 1000 : null;
    const dInvV = i.invoicedValue != null ? Math.round((num(sys.value) - num(i.invoicedValue)) * 1000) / 1000 : null;
    const matched = Math.abs(dPump) < 0.5 && (dInvL == null || Math.abs(dInvL) < 0.5) && (dInvV == null || Math.abs(dInvV) < 1);
    const r = (await t.query<any>(
      `INSERT INTO reconciliation_records (station_id, fuel_type_id, period_start, period_end, system_liters, pump_liters, invoiced_liters, system_value, invoiced_value, paid_value,
         diff_liters_pump, diff_liters_invoice, diff_value_invoice, status, prepared_by, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [i.stationId, i.fuelTypeId, from, to, sys.liters, pump.liters, i.invoicedLiters ?? null, sys.value, i.invoicedValue ?? null, paid.v, dPump, dInvL, dInvV,
        matched ? 'matched' : 'variance', u.id, i.notes ?? null])).rows[0];
    await audit(t, ctxOf(u), 'finance.reconcile', 'reconciliation', r.id, { status: r.status, diff_pump: dPump, diff_invoice_value: dInvV });
    return r;
  });
}

export async function approveReconciliation(db: Db, u: AuthUser, id: string) {
  return db.tx(async (t) => {
    const r = (await t.query<any>('SELECT * FROM reconciliation_records WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!r || r.status === 'approved') throw E(409, 'NOT_PENDING');
    sod(r.prepared_by, u.id, 'reconciliation');
    await t.query(`UPDATE reconciliation_records SET status='approved', approved_by=$2 WHERE id=$1`, [id, u.id]);
    await t.query(`UPDATE station_wallets SET under_reconciliation_amount = GREATEST(under_reconciliation_amount - COALESCE($3::numeric,0),0), last_settlement_at=now()
                   WHERE station_id=$1 AND fuel_type_id=$2`, [r.station_id, r.fuel_type_id, r.invoiced_value]);
    await audit(t, ctxOf(u), 'finance.reconciliation_approved', 'reconciliation', id, { variance: r.status === 'variance' });
    return { status: 'approved' };
  });
}

// ───────────────────────────── Operational cycles ─────────────────────────────

export async function openCycle(db: Db, u: AuthUser, startDate: string | undefined, tz: string) {
  return db.tx(async (t) => {
    if (await t.query(`SELECT 1 FROM operational_cycles WHERE status IN ('open','closing')`).then((r) => r.rowCount))
      throw E(409, 'CYCLE_ALREADY_ACTIVE', 'Close the current cycle first');
    const last = (await t.query<any>('SELECT COALESCE(MAX(cycle_no),0) n FROM operational_cycles')).rows[0].n;
    const c = (await t.query<any>(`INSERT INTO operational_cycles (cycle_no, start_date, opened_by) VALUES ($1, COALESCE($2::date, (now() AT TIME ZONE $4)::date), $3) RETURNING *`, [last + 1, startDate ?? null, u.id, tz])).rows[0];
    await audit(t, ctxOf(u), 'cycle.open', 'cycle', c.id, { cycle_no: c.cycle_no });
    return c;
  });
}

/** Freeze the cycle and snapshot each wallet. Refuses while unresolved transactions or hold alerts exist. */
export async function beginClosure(db: Db, u: AuthUser, cycleId: string) {
  return db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM operational_cycles WHERE id=$1 FOR UPDATE', [cycleId])).rows[0];
    if (!c || c.status !== 'open') throw E(409, 'CYCLE_NOT_OPEN');
    const pend = (await t.query<any>(
      `SELECT count(*)::int n FROM fuel_transactions WHERE cycle_id=$1 AND status IN ('pending_otp','pending_confirmation','pending_review')`, [cycleId])).rows[0].n;
    if (pend) throw E(422, 'UNRESOLVED_TRANSACTIONS', `${pend} transaction(s) are not final`, { pending: pend });
    const holds = (await t.query<any>(`SELECT count(*)::int n FROM alerts a JOIN fuel_transactions x ON x.id=a.transaction_id WHERE x.cycle_id=$1 AND a.status='open' AND a.severity IN ('approval','hold')`, [cycleId])).rows[0].n;
    if (holds) throw E(422, 'OPEN_ALERTS', `${holds} approval/hold alert(s) are unresolved`, { alerts: holds });
    await t.query(`UPDATE operational_cycles SET status='closing' WHERE id=$1`, [cycleId]);
    const wallets = (await t.query<any>('SELECT * FROM station_wallets')).rows;
    for (const w of wallets) {
      const f = (await t.query<any>(`SELECT COALESCE(SUM(amount),0) a FROM funding_transactions WHERE cycle_id=$1 AND station_id=$2 AND fuel_type_id=$3 AND status='approved'`, [cycleId, w.station_id, w.fuel_type_id])).rows[0];
      const d = (await t.query<any>(`SELECT COALESCE(SUM(liters),0) l, COALESCE(SUM(value),0) v FROM fuel_ledger WHERE cycle_id=$1 AND station_id=$2 AND fuel_type_id=$3`, [cycleId, w.station_id, w.fuel_type_id])).rows[0];
      const remL = w.contract_model === 'fixed_quantity' ? num(w.liter_balance) : 0, remA = w.contract_model === 'amount' ? num(w.financial_balance) : 0;
      const zero = remL === 0 && remA === 0;
      await t.query(
        `INSERT INTO cycle_closures (cycle_id, station_id, fuel_type_id, funded_amount, dispensed_liters, dispensed_value, remaining_liters, remaining_amount, status, disposition, requested_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [cycleId, w.station_id, w.fuel_type_id, f.a, d.l, d.v, remL, remA, zero ? 'approved' : 'pending', zero ? 'carry_forward' : null, u.id]);
    }
    await audit(t, ctxOf(u), 'cycle.closure_started', 'cycle', cycleId);
    return (await t.query<any>('SELECT * FROM cycle_closures WHERE cycle_id=$1', [cycleId])).rows;
  });
}

export async function setDisposition(db: Db, u: AuthUser, closureId: string, disposition: 'carry_forward' | 'refund' | 'settle' | 'other', notes: string, attachmentId?: string) {
  if (!notes || notes.length < 5) throw E(400, 'VALIDATION', 'Documented reason is required');
  return db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM cycle_closures WHERE id=$1 FOR UPDATE', [closureId])).rows[0];
    if (!c || c.status !== 'pending') throw E(409, 'NOT_PENDING');
    await t.query('UPDATE cycle_closures SET disposition=$2, disposition_notes=$3, requested_by=$4, document_attachment_id=$5 WHERE id=$1', [closureId, disposition, notes, u.id, attachmentId ?? null]);
    await audit(t, ctxOf(u), 'cycle.disposition_set', 'cycle_closure', closureId, { disposition, remaining_liters: c.remaining_liters, remaining_amount: c.remaining_amount });
    return { status: 'pending', disposition };
  });
}

export async function approveClosure(db: Db, u: AuthUser, closureId: string) {
  return db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM cycle_closures WHERE id=$1 FOR UPDATE', [closureId])).rows[0];
    if (!c || c.status !== 'pending' || !c.disposition) throw E(409, 'DISPOSITION_REQUIRED', 'Set and document the disposition of the remaining balance first');
    sod(c.requested_by, u.id, 'closure disposition');
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [c.station_id, c.fuel_type_id])).rows[0];
    if (c.disposition === 'refund' || c.disposition === 'settle') {
      // The balance leaves the wallet through an explicit, ledgered movement — never silently zeroed.
      await t.query(`UPDATE station_wallets SET financial_balance = financial_balance - $2::numeric, liter_balance = liter_balance - $3::numeric, updated_at=now() WHERE id=$1`, [w.id, c.remaining_amount, c.remaining_liters]);
      await t.query(
        `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, liters, currency, ref_type, ref_id, cycle_id, description, created_by, approved_by)
         VALUES ('refund',$1,$2,$3,$4,$5,'cycle_closure',$6,$7,$8,$9,$10)`,
        [c.station_id, c.fuel_type_id, '-' + c.remaining_amount, '-' + c.remaining_liters, w.currency, c.id, c.cycle_id, `Cycle closure ${c.disposition}: ${c.disposition_notes}`, c.requested_by, u.id]);
    }
    await t.query(`UPDATE cycle_closures SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1`, [closureId, u.id]);
    await audit(t, ctxOf(u), 'cycle.closure_approved', 'cycle_closure', closureId, { disposition: c.disposition });
    return { status: 'approved' };
  });
}

export async function closeCycle(db: Db, u: AuthUser, cycleId: string) {
  return db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM operational_cycles WHERE id=$1 FOR UPDATE', [cycleId])).rows[0];
    if (!c || c.status !== 'closing') throw E(409, 'CYCLE_NOT_CLOSING');
    const open = (await t.query<any>(`SELECT count(*)::int n FROM cycle_closures WHERE cycle_id=$1 AND status<>'approved'`, [cycleId])).rows[0].n;
    if (open) throw E(422, 'CLOSURES_PENDING', `${open} wallet closure(s) still need an approved disposition`);
    await t.query(`UPDATE operational_cycles SET status='closed', end_date=current_date, closed_by=$2, closed_at=now() WHERE id=$1`, [cycleId, u.id]);
    await audit(t, ctxOf(u), 'cycle.closed', 'cycle', cycleId);
    return { status: 'closed' };
  });
}

// ───────────────────────────── Inter-governorate clearing ─────────────────────────────

export async function clearingReport(t: Tx, from: string, to: string, tz: string) {
  return (await t.query<any>(
    `SELECT vt.vehicle_home_governorate_id AS debtor_id, gd.name_ar debtor_ar, gd.name_en debtor_en,
            l.governorate_id AS creditor_id, gc.name_ar creditor_ar, gc.name_en creditor_en,
            l.fuel_type_id, f.name_ar fuel_ar, f.name_en fuel_en, SUM(l.liters) liters, SUM(l.value) amount, count(*)::int entries
     FROM fuel_ledger l JOIN fuel_transactions vt ON vt.id=l.transaction_id
       JOIN governorates gd ON gd.id=vt.vehicle_home_governorate_id JOIN governorates gc ON gc.id=l.governorate_id JOIN fuel_types f ON f.id=l.fuel_type_id
     WHERE vt.vehicle_home_governorate_id IS NOT NULL AND vt.vehicle_home_governorate_id <> l.governorate_id
       AND l.occurred_at >= ($1::date)::timestamp AT TIME ZONE $3 AND l.occurred_at < ($2::date + 1)::timestamp AT TIME ZONE $3
     GROUP BY 1,2,3,4,5,6,7,8,9 HAVING SUM(l.liters) <> 0 ORDER BY 2,5`, [from, to, tz])).rows;
}

export async function createSettlements(db: Db, u: AuthUser, from: string, to: string, tz: string) {
  return db.tx(async (t) => {
    const rows = await clearingReport(t, from, to, tz);
    const made: any[] = [];
    for (const r of rows) {
      const cycle = (await t.query<any>('SELECT id FROM operational_cycles ORDER BY cycle_no DESC LIMIT 1')).rows[0];
      made.push((await t.query<any>(
        `INSERT INTO inter_governorate_settlements (cycle_id, period_start, period_end, debtor_governorate_id, creditor_governorate_id, fuel_type_id, liters, amount, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [cycle?.id ?? null, from, to, r.debtor_id, r.creditor_id, r.fuel_type_id, r.liters, r.amount, u.id])).rows[0]);
    }
    await audit(t, ctxOf(u), 'clearing.settlements_created', 'clearing', undefined, { from, to, count: made.length });
    return made;
  });
}

export async function decideSettlement(db: Db, u: AuthUser, id: string, status: 'approved' | 'settled') {
  return db.tx(async (t) => {
    const s = (await t.query<any>('SELECT * FROM inter_governorate_settlements WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw E(404, 'NOT_FOUND');
    if (status === 'approved') { if (s.status !== 'draft') throw E(409, 'NOT_DRAFT'); sod(s.created_by, u.id, 'settlement'); }
    else if (s.status !== 'approved') throw E(409, 'NOT_APPROVED');
    await t.query('UPDATE inter_governorate_settlements SET status=$2, approved_by=COALESCE(approved_by,$3) WHERE id=$1', [id, status, status === 'approved' ? u.id : null]);
    await audit(t, ctxOf(u), 'clearing.' + status, 'settlement', id);
    return { status };
  });
}
