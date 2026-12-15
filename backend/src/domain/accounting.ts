import type { PoolClient } from 'pg';
import { Decimal, D, db } from './money.js';
import { conflict, notFound, unprocessable } from '../errors.js';

export interface JLine { account: string; debit?: Decimal.Value; credit?: Decimal.Value; partyType?: 'customer' | 'supplier'; partyId?: string | null; memo?: string }
export interface PostArgs { date: string; sourceType: string; sourceId?: string | null; memo?: string; lines: JLine[]; userId?: string | null; inputSource?: 'system' | 'manual' | 'voice' | 'sync'; reverses?: string }

/** Resolve a system key ('ar', 'cogs', ...) or an explicit account id to an account id. */
export async function accountId(c: PoolClient, keyOrId: string): Promise<string> {
  const isId = /^[0-9a-f-]{36}$/.test(keyOrId);
  const r = await c.query(isId ? 'SELECT id FROM accounts WHERE id = $1' : 'SELECT id FROM accounts WHERE system_key = $1', [keyOrId]);
  if (!r.rowCount) throw notFound(`الحساب ${keyOrId}`);
  return r.rows[0].id;
}

/**
 * Create a system account on first use (accounts introduced after a tenant was provisioned). Idempotent; the chart is the tenant's own.
 * Returns the system key so it can be used directly in journal lines.
 */
export async function ensureAccount(c: PoolClient, key: string, code: string, nameAr: string, type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'): Promise<string> {
  const ex = await c.query('SELECT 1 FROM accounts WHERE system_key = $1', [key]);
  if (ex.rowCount) return key;
  const byCode = await c.query('SELECT id, system_key FROM accounts WHERE code = $1', [code]);
  if (byCode.rowCount) {
    if (byCode.rows[0].system_key) throw conflict('account_code_taken', `رمز الحساب ${code} مستخدم لحساب نظام آخر`);
    await c.query('UPDATE accounts SET system_key = $2 WHERE id = $1', [byCode.rows[0].id, key]);
    return key;
  }
  const parent = (await c.query('SELECT id FROM accounts WHERE code = $1', [type === 'asset' ? '1000' : type === 'liability' ? '2000' : type === 'equity' ? '3000' : type === 'revenue' ? '4000' : '6000'])).rows[0];
  await c.query(`INSERT INTO accounts (code, name_ar, type, parent_id, is_postable, system_key) VALUES ($1,$2,$3,$4,true,$5)`, [code, nameAr, type, parent?.id ?? null, key]);
  return key;
}

export function inventoryAccountKey(kind: string): string {
  switch (kind) {
    case 'finished_product': return 'inventory_fg';
    case 'scrap': return 'inventory_scrap';
    default: return 'inventory_raw';
  }
}

/**
 * The single place that creates journal entries. Callers pass already-computed amounts (the engine never "guesses"
 * and AI/voice layers never call it directly). Lines are validated here AND by DB constraints (balanced at COMMIT,
 * one-sided lines, postable accounts, open period, immutable once written).
 */
export async function postEntry(c: PoolClient, a: PostArgs): Promise<string> {
  const lines = a.lines.filter((l) => D(l.debit).gt(0) || D(l.credit).gt(0));
  const dsum = lines.reduce((s, l) => s.plus(D(l.debit)), D(0));
  const csum = lines.reduce((s, l) => s.plus(D(l.credit)), D(0));
  if (lines.length < 2 || !dsum.eq(csum)) {
    throw unprocessable('unbalanced_entry', 'القيد غير متوازن', { debit: dsum.toString(), credit: csum.toString() });
  }
  const num = (await c.query(`SELECT app.next_number('je','JE') AS n`)).rows[0].n as string;
  const e = (await c.query(
    `INSERT INTO journal_entries (number, entry_date, source_type, source_id, memo, input_source, created_by, reverses_entry_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [num, a.date, a.sourceType, a.sourceId ?? null, a.memo ?? null, a.inputSource ?? 'system', a.userId ?? null, a.reverses ?? null])).rows[0].id as string;
  let n = 0;
  for (const l of lines) {
    n++;
    await c.query(
      `INSERT INTO journal_entry_lines (entry_id, line_no, account_id, debit, credit, party_type, party_id, memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [e, n, await accountId(c, l.account), db(l.debit ?? 0), db(l.credit ?? 0), l.partyType ?? null, l.partyId ?? null, l.memo ?? null]);
  }
  return e;
}

/** Correction by reversal: a new entry with debit/credit swapped, linked to the original. Originals are never touched. */
export async function reverseEntry(c: PoolClient, entryId: string, date: string, userId: string, reason: string): Promise<string> {
  const orig = (await c.query('SELECT * FROM journal_entries WHERE id = $1', [entryId])).rows[0];
  if (!orig) throw notFound('القيد');
  const already = await c.query('SELECT 1 FROM journal_entries WHERE reverses_entry_id = $1', [entryId]);
  if (already.rowCount) throw conflict('already_reversed', 'القيد معكوس مسبقاً');
  const lines = (await c.query('SELECT * FROM journal_entry_lines WHERE entry_id = $1 ORDER BY line_no', [entryId])).rows;
  return postEntry(c, {
    date, sourceType: 'reversal', sourceId: orig.source_id, userId, reverses: entryId,
    memo: `عكس القيد ${orig.number}: ${reason}`,
    lines: lines.map((l) => ({ account: l.account_id, debit: l.credit, credit: l.debit, partyType: l.party_type, partyId: l.party_id, memo: l.memo })),
  });
}

/** Balance of an account (debit - credit). Optionally for one party sub-ledger. */
export async function accountBalance(c: PoolClient, account: string, party?: { type: 'customer' | 'supplier'; id: string }): Promise<Decimal> {
  const id = await accountId(c, account);
  const r = await c.query(
    `SELECT COALESCE(sum(debit - credit),0) AS b FROM journal_entry_lines WHERE account_id = $1 ${party ? 'AND party_type = $2 AND party_id = $3' : ''}`,
    party ? [id, party.type, party.id] : [id]);
  return D(r.rows[0].b);
}

/** Party balance across AR/AP (+ their advance accounts): positive = party owes us (customer) / we owe them (supplier, shown positive). */
export async function partyBalance(c: PoolClient, type: 'customer' | 'supplier', id: string): Promise<Decimal> {
  const r = await c.query(
    `SELECT COALESCE(sum(l.debit - l.credit),0) AS b FROM journal_entry_lines l WHERE l.party_type = $1 AND l.party_id = $2`, [type, id]);
  const b = D(r.rows[0].b);
  return type === 'customer' ? b : b.neg();
}
