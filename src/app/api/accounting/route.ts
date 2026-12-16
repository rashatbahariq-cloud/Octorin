import { route } from '@/server/http';
import * as A from '@/server/services/accounting';
import { divisionProfitability } from '@/server/services/reports';
import { AppError } from '@/server/errors';
import { q } from '@/server/db';
export const GET = route('finance.view', async ({ tx, actor, url }) => {
  const g = (k: string) => url.searchParams.get(k) ?? undefined; const o = { from: g('from'), to: g('to'), divisionId: g('division') ? Number(g('division')) : undefined };
  switch (g('report') ?? 'trial') {
    case 'trial': return A.trialBalance(tx, o);
    case 'income': return A.incomeStatement(tx, o);
    case 'balance': return A.balanceSheet(tx, g('to'));
    case 'cashflow': return A.cashFlow(tx, o);
    case 'ledger': return A.generalLedger(tx, g('account') ?? '1000', o);
    case 'ar': return A.receivables(tx);
    case 'ap': return A.payables(tx);
    case 'divisions': return divisionProfitability(tx, actor, o);
    case 'entries': return q(tx, `SELECT e.id, e.number, e.entry_date, e.memo, e.source_type, e.reverses_entry_id, (SELECT sum(debit) FROM journal_lines WHERE entry_id=e.id) total FROM journal_entries e ORDER BY e.id DESC LIMIT 50`);
    case 'accounts': return q(tx, 'SELECT code, name_ar, name_en, type FROM accounts ORDER BY code');
    case 'periods': return q(tx, 'SELECT * FROM fiscal_periods ORDER BY starts_on DESC');
    default: throw new AppError('INVALID_REPORT', 'Unknown report', 400);
  }
});
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'expense': return A.recordExpense(tx, actor, body);
    case 'journal': return A.postManualJournal(tx, actor, body);
    case 'transfer': return A.transferCash(tx, actor, body);
    case 'reverse': return A.reverseEntry(tx, Number(body.entryId), actor, String(body.reason ?? ''));
    case 'close': return A.closePeriod(tx, actor, body.from, body.to);
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});
