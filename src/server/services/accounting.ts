import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num, sum } from '../money';
import { Actor, need } from '../auth/actor';

export interface PostLine { account: string; debit?: Num; credit?: Num; divisionId?: number | null; orderId?: number | null; supplierId?: number | null; memo?: string }
export interface PostInput {
  date?: string; memo: string; sourceType: string; sourceId: string | number; kind?: string;
  lines: PostLine[]; userId?: number | null; reversesEntryId?: number;
}

/** Resolve an account reference: system_key first, then account code. */
async function accountId(tx: Tx, ref: string, cache: Map<string, number>) {
  if (cache.has(ref)) return cache.get(ref)!;
  const r = await q1<{ id: number }>(tx, 'SELECT id FROM accounts WHERE system_key=$1 OR code=$1', [ref]);
  if (!r) throw new AppError('UNKNOWN_ACCOUNT', `Unknown account ${ref}`, 400);
  cache.set(ref, r.id);
  return r.id;
}

/**
 * Post a balanced journal entry. Idempotent per (sourceType, sourceId, kind): re-posting the
 * same business event returns the original entry instead of duplicating it.
 * Zero-amount lines are dropped; an entry that nets to nothing is not posted.
 */
export async function postJournal(tx: Tx, p: PostInput): Promise<{ id: number; created: boolean } | null> {
  // Ledger precision is 3 decimals. Round every line FIRST, then check the balance on what will actually be stored.
  const lines = p.lines
    .map((l) => ({ ...l, debit: D(l.debit).toDecimalPlaces(3), credit: D(l.credit).toDecimalPlaces(3) }))
    .filter((l) => !l.debit.isZero() || !l.credit.isZero());
  if (lines.length === 0) return null;
  let dr = sum(lines.map((l) => l.debit)), cr = sum(lines.map((l) => l.credit));
  if (!dr.equals(cr)) {
    // A genuine sub-unit rounding residual (at most 0.001 per line) is absorbed by the largest line on the short side; anything bigger is a bug.
    const diff = dr.minus(cr).abs();
    if (diff.gt(D('0.001').times(lines.length))) throw new AppError('UNBALANCED_ENTRY', `Entry unbalanced: debit ${dr} credit ${cr}`, 500);
    const side = dr.lt(cr) ? 'debit' : 'credit';
    const target = lines.filter((l) => !l[side].isZero()).sort((a, b) => b[side].comparedTo(a[side]))[0] ?? lines[0];
    target[side] = target[side].plus(diff); dr = sum(lines.map((l) => l.debit)); cr = sum(lines.map((l) => l.credit));
  }
  if (!dr.equals(cr)) throw new AppError('UNBALANCED_ENTRY', `Entry unbalanced: debit ${dr} credit ${cr}`, 500);
  const kind = p.kind ?? 'post';
  const existing = await q1<{ id: number }>(tx, 'SELECT id FROM journal_entries WHERE source_type=$1 AND source_id=$2 AND kind=$3', [p.sourceType, String(p.sourceId), kind]);
  if (existing) return { id: existing.id, created: false };

  const cache = new Map<string, number>();
  const number = (await q1<{ n: string }>(tx, `SELECT next_number('journal') n`))!.n;
  const e = await q1<{ id: number }>(tx,
    `INSERT INTO journal_entries(number, entry_date, memo, source_type, source_id, kind, reverses_entry_id, created_by)
     VALUES ($1, COALESCE($2::date, (now() AT TIME ZONE 'Asia/Baghdad')::date), $3,$4,$5,$6,$7,$8) RETURNING id`,
    [number, p.date ?? null, p.memo, p.sourceType, String(p.sourceId), kind, p.reversesEntryId ?? null, p.userId ?? null]);
  for (const l of lines) {
    await tx.query(
      'INSERT INTO journal_lines(entry_id, account_id, debit, credit, division_id, order_id, supplier_id, memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [e!.id, await accountId(tx, l.account, cache), l.debit.toFixed(3), l.credit.toFixed(3), l.divisionId ?? null, l.orderId ?? null, l.supplierId ?? null, l.memo ?? null]);
  }
  return { id: e!.id, created: true };
}

/** Correct a posted entry by posting its mirror image. The original is never modified. */
export async function reverseEntry(tx: Tx, entryId: number, actor: Actor, reason: string) {
  need(actor, 'finance.post');
  if (!reason?.trim()) throw new AppError('REASON_REQUIRED', 'A reason is required to reverse an entry');
  const e = await q1<any>(tx, 'SELECT * FROM journal_entries WHERE id=$1', [entryId]);
  if (!e) throw notFound('Journal entry');
  const lines = await q<any>(tx, 'SELECT l.*, a.code FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE entry_id=$1', [entryId]);
  return postJournal(tx, {
    memo: `Reversal of ${e.number}: ${reason}`, sourceType: 'reversal', sourceId: entryId, kind: 'reversal',
    reversesEntryId: entryId, userId: actor.userId,
    lines: lines.map((l) => ({ account: l.code, debit: l.credit, credit: l.debit, divisionId: l.division_id, orderId: l.order_id, supplierId: l.supplier_id })),
  });
}

export async function postManualJournal(tx: Tx, actor: Actor, input: { date?: string; memo: string; lines: PostLine[] }) {
  need(actor, 'finance.post');
  const ref = (await q1<{ n: string }>(tx, `SELECT gen_random_uuid()::text n`))!.n;
  return postJournal(tx, { ...input, sourceType: 'manual', sourceId: ref, userId: actor.userId });
}

export async function recordExpense(tx: Tx, actor: Actor, i: {
  date?: string; accountCode: string; paidFrom: string; amount: Num; description: string; divisionId?: number; supplierId?: number; campaignId?: number;
}) {
  need(actor, 'finance.post');
  const amount = D(i.amount);
  if (amount.lte(0)) throw new AppError('INVALID_AMOUNT', 'Amount must be positive');
  const acc = await q1<any>(tx, 'SELECT id,type FROM accounts WHERE code=$1 OR system_key=$1', [i.accountCode]);
  const from = await q1<any>(tx, 'SELECT id FROM accounts WHERE code=$1 OR system_key=$1', [i.paidFrom]);
  if (!acc || !['expense', 'cogs'].includes(acc.type)) throw new AppError('INVALID_ACCOUNT', 'Expense account must be an expense account');
  if (!from) throw new AppError('INVALID_ACCOUNT', 'Unknown paid-from account');
  const row = await q1<{ id: number }>(tx,
    `INSERT INTO expenses(expense_date, account_id, paid_from_account_id, division_id, amount, description, supplier_id, campaign_id, created_by)
     VALUES (COALESCE($1::date, CURRENT_DATE),$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [i.date ?? null, acc.id, from.id, i.divisionId ?? null, amount.toFixed(3), i.description, i.supplierId ?? null, i.campaignId ?? null, actor.userId]);
  await postJournal(tx, {
    date: i.date, memo: i.description, sourceType: 'expense', sourceId: row!.id, userId: actor.userId,
    lines: [{ account: i.accountCode, debit: amount, divisionId: i.divisionId }, { account: i.paidFrom, credit: amount }],
  });
  return row!.id;
}

export async function transferCash(tx: Tx, actor: Actor, i: { from: string; to: string; amount: Num; memo?: string }) {
  need(actor, 'finance.post');
  const ref = (await q1<{ n: string }>(tx, `SELECT gen_random_uuid()::text n`))!.n;
  return postJournal(tx, { memo: i.memo ?? 'Cash transfer', sourceType: 'cash_transfer', sourceId: ref, userId: actor.userId,
    lines: [{ account: i.to, debit: i.amount }, { account: i.from, credit: i.amount }] });
}

export async function closePeriod(tx: Tx, actor: Actor, from: string, to: string) {
  need(actor, 'finance.close');
  if (!(from <= to)) throw new AppError('INVALID_PERIOD', 'Period start must be on or before its end');
  await tx.query(`INSERT INTO fiscal_periods(starts_on, ends_on, status) VALUES ($1,$2,'closed')`, [from, to]);
}

/* ------------------------------ reports ------------------------------ */

export interface TBRow { code: string; name_ar: string; name_en: string; type: string; debit: string; credit: string; balance: string }
export async function trialBalance(tx: Tx, o: { from?: string; to?: string; divisionId?: number } = {}) {
  const rows = await q<any>(tx,
    `SELECT a.code, a.name_ar, a.name_en, a.type,
            COALESCE(sum(l.debit),0) debit, COALESCE(sum(l.credit),0) credit
       FROM accounts a
       LEFT JOIN journal_lines l ON l.account_id=a.id
       LEFT JOIN journal_entries e ON e.id=l.entry_id
            AND ($1::date IS NULL OR e.entry_date >= $1) AND ($2::date IS NULL OR e.entry_date <= $2)
      WHERE ($3::int IS NULL OR l.division_id = $3 OR l.id IS NULL)
        AND (l.id IS NULL OR e.id IS NOT NULL)
      GROUP BY a.id ORDER BY a.code`, [o.from ?? null, o.to ?? null, o.divisionId ?? null]);
  const out: TBRow[] = rows
    .filter((r) => !D(r.debit).isZero() || !D(r.credit).isZero())
    .map((r) => {
      const debit = D(r.debit), credit = D(r.credit);
      const debitNormal = ['asset', 'cogs', 'expense'].includes(r.type);
      return { ...r, debit: debit.toFixed(3), credit: credit.toFixed(3), balance: (debitNormal ? debit.minus(credit) : credit.minus(debit)).toFixed(3) };
    });
  const totalDebit = sum(out.map((r) => r.debit)), totalCredit = sum(out.map((r) => r.credit));
  return { rows: out, totalDebit: totalDebit.toFixed(3), totalCredit: totalCredit.toFixed(3), balanced: totalDebit.equals(totalCredit) };
}

export async function incomeStatement(tx: Tx, o: { from?: string; to?: string; divisionId?: number }) {
  const tb = await trialBalance(tx, o);
  const by = (t: string) => tb.rows.filter((r) => r.type === t);
  const revenue = sum(by('revenue').map((r) => r.balance));
  const cogs = sum(by('cogs').map((r) => r.balance));
  const opex = sum(by('expense').map((r) => r.balance));
  return {
    revenue: by('revenue'), cogs: by('cogs'), expenses: by('expense'),
    totalRevenue: revenue.toFixed(3), totalCogs: cogs.toFixed(3),
    grossProfit: revenue.minus(cogs).toFixed(3), totalExpenses: opex.toFixed(3),
    netOperatingProfit: revenue.minus(cogs).minus(opex).toFixed(3),
  };
}

export async function balanceSheet(tx: Tx, asOf?: string) {
  const tb = await trialBalance(tx, { to: asOf });
  const by = (t: string) => tb.rows.filter((r) => r.type === t);
  const earnings = sum(by('revenue').map((r) => r.balance)).minus(sum(by('cogs').map((r) => r.balance))).minus(sum(by('expense').map((r) => r.balance)));
  const assets = sum(by('asset').map((r) => r.balance)), liabilities = sum(by('liability').map((r) => r.balance));
  const equity = sum(by('equity').map((r) => r.balance)).plus(earnings);
  return {
    assets: by('asset'), liabilities: by('liability'), equity: by('equity'), currentEarnings: earnings.toFixed(3),
    totalAssets: assets.toFixed(3), totalLiabilities: liabilities.toFixed(3), totalEquity: equity.toFixed(3),
    balanced: assets.equals(liabilities.plus(equity)),
  };
}

export async function generalLedger(tx: Tx, accountCode: string, o: { from?: string; to?: string } = {}) {
  const acc = await q1<any>(tx, 'SELECT * FROM accounts WHERE code=$1 OR system_key=$1', [accountCode]);
  if (!acc) throw notFound('Account');
  const rows = await q<any>(tx,
    `SELECT e.id entry_id, e.number, e.entry_date, e.memo, e.source_type, e.source_id, l.debit, l.credit, l.division_id
       FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
      WHERE l.account_id=$1 AND ($2::date IS NULL OR e.entry_date>=$2) AND ($3::date IS NULL OR e.entry_date<=$3)
      ORDER BY e.entry_date, e.id, l.id`, [acc.id, o.from ?? null, o.to ?? null]);
  const debitNormal = ['asset', 'cogs', 'expense'].includes(acc.type);
  let run = new Decimal(0);
  return { account: acc, rows: rows.map((r) => { run = run.plus(debitNormal ? D(r.debit).minus(r.credit) : D(r.credit).minus(r.debit)); return { ...r, running: run.toFixed(3) }; }) };
}

/** Direct-method cash flow: movements on cash/bank accounts grouped by source. */
export async function cashFlow(tx: Tx, o: { from?: string; to?: string } = {}) {
  const rows = await q<any>(tx,
    `SELECT e.source_type, COALESCE(sum(l.debit),0) inflow, COALESCE(sum(l.credit),0) outflow
       FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id
      WHERE a.is_cash AND ($1::date IS NULL OR e.entry_date>=$1) AND ($2::date IS NULL OR e.entry_date<=$2)
      GROUP BY e.source_type ORDER BY 1`, [o.from ?? null, o.to ?? null]);
  const inflow = sum(rows.map((r) => r.inflow)), outflow = sum(rows.map((r) => r.outflow));
  return { rows, totalInflow: inflow.toFixed(3), totalOutflow: outflow.toFixed(3), net: inflow.minus(outflow).toFixed(3) };
}

export async function cashBalances(tx: Tx) {
  return q<any>(tx,
    `SELECT a.code, a.name_ar, a.name_en, COALESCE(sum(l.debit-l.credit),0) balance
       FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id WHERE a.is_cash GROUP BY a.id ORDER BY a.code`);
}

/** Per-order receivables straight from the GL (AR account, order dimension): ties to the balance sheet by construction. */
export async function receivables(tx: Tx) {
  return q<any>(tx,
    `SELECT o.id, o.number, c.name customer, o.total, o.paid_total, o.refunded_total,
            COALESCE(sum(l.debit - l.credit),0) AS receivable
       FROM journal_lines l JOIN accounts a ON a.id=l.account_id AND a.system_key='ar'
       JOIN orders o ON o.id=l.order_id JOIN customers c ON c.id=o.customer_id
      GROUP BY o.id, c.name HAVING sum(l.debit - l.credit) <> 0 ORDER BY o.id DESC`);
}
export async function payables(tx: Tx) {
  return q<any>(tx,
    `SELECT s.id, s.name, COALESCE(sum(l.credit),0) billed, COALESCE(sum(l.debit),0) paid, COALESCE(sum(l.credit - l.debit),0) outstanding
       FROM suppliers s LEFT JOIN journal_lines l ON l.supplier_id=s.id
       LEFT JOIN accounts a ON a.id=l.account_id AND a.system_key='ap'
      WHERE l.id IS NULL OR a.id IS NOT NULL GROUP BY s.id ORDER BY s.name`);
}
