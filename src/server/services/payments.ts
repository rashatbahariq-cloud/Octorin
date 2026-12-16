import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Tx, q, q1, savepoint } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num, sum } from '../money';
import { Actor, need, SYSTEM } from '../auth/actor';
import { postJournal } from './accounting';
import { audit, orderEvent } from '../audit';

/* ------------------------------ adapters ------------------------------ */

export interface ProviderEvent { eventId: string; type: 'payment.succeeded' | 'payment.failed'; reference: string; transactionId?: string; amount?: string; currency?: string; reason?: string }
export interface PaymentAdapter {
  key: string;
  configured(): boolean;
  createSession(a: { orderNumber: string; amount: string; currency: string; reference: string }): { redirectUrl: string } | null;
  parseWebhook(raw: string, headers: Record<string, string | undefined>): { valid: boolean; event?: ProviderEvent };
}

/**
 * Template adapter for an HMAC-signed gateway. It is NOT bound to any specific Iraqi provider:
 * mapping a real provider (checkout URL scheme, payload names, signature scheme) is integration work
 * that needs that provider's credentials + documentation. Until PAYMENT_GATEWAY_SECRET and
 * PAYMENT_GATEWAY_CHECKOUT_URL are set, `configured()` is false and the manual workflow is used.
 */
export const gatewayAdapter: PaymentAdapter = {
  key: 'gateway',
  configured: () => !!process.env.PAYMENT_GATEWAY_SECRET && !!process.env.PAYMENT_GATEWAY_CHECKOUT_URL,
  createSession(a) {
    if (!this.configured()) return null;
    const u = new URL(process.env.PAYMENT_GATEWAY_CHECKOUT_URL!);
    u.searchParams.set('reference', a.reference); u.searchParams.set('amount', a.amount); u.searchParams.set('currency', a.currency);
    return { redirectUrl: u.toString() };
  },
  parseWebhook(raw, headers) {
    const secret = process.env.PAYMENT_GATEWAY_SECRET;
    if (!secret) return { valid: false };
    const sig = headers['x-signature'] ?? '';
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { valid: false };
    const p = JSON.parse(raw);
    if (!p.id || !p.reference || !['payment.succeeded', 'payment.failed'].includes(p.type)) return { valid: false };
    return { valid: true, event: { eventId: String(p.id), type: p.type, reference: String(p.reference), transactionId: p.transaction_id ? String(p.transaction_id) : undefined, amount: p.amount != null ? String(p.amount) : undefined, currency: p.currency, reason: p.reason } };
  },
};
export const adapters: Record<string, PaymentAdapter> = { gateway: gatewayAdapter };
export function integrationStatus() {
  return Object.values(adapters).map((a) => ({ provider: a.key, configured: a.configured(), note: a.configured() ? 'ready' : 'NOT CONFIGURED — online payments fall back to manual confirmation' }));
}

/* ------------------------------ core ledger ------------------------------ */

export async function recomputePaymentStatus(tx: Tx, orderId: number) {
  const o = await q1<any>(tx, 'SELECT id,total,paid_total,refunded_total FROM orders WHERE id=$1', [orderId]);
  const paid = D(o.paid_total), refunded = D(o.refunded_total), total = D(o.total);
  let status: string;
  if (refunded.gt(0) && refunded.gte(paid)) status = 'refunded';
  else if (refunded.gt(0)) status = 'partially_refunded';
  else if (paid.gte(total) && total.gt(0)) status = 'paid';
  else if (paid.gt(0)) status = 'partially_paid';
  else {
    const last = await q1<any>(tx, 'SELECT status FROM payment_attempts WHERE order_id=$1 ORDER BY id DESC LIMIT 1', [orderId]);
    status = last?.status === 'pending' ? 'pending' : last?.status === 'failed' ? 'failed' : 'unpaid';
  }
  await tx.query('UPDATE orders SET payment_status=$2, updated_at=now() WHERE id=$1', [orderId, status]);
  return status;
}

const DEBIT_ACCOUNT: Record<string, string> = { online: 'provider_clearing', manual: 'bank', cod: 'cod_receivable' };

/** Book money against an order: payment row + order totals + journal. Idempotent on (provider, txnId). */
export async function applyPayment(tx: Tx, actor: Actor, p: {
  orderId: number; method: string; provider: string; txnId: string; amount: Num; attemptId?: number; shipmentId?: number; kind?: 'payment' | 'cod'; debitAccount?: string;
}) {
  const amount = D(p.amount);
  if (amount.lte(0)) throw new AppError('INVALID_AMOUNT', 'Payment amount must be positive');
  const order = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1 FOR UPDATE', [p.orderId]);
  if (!order) throw notFound('Order');
  const m = await q1<any>(tx, 'SELECT * FROM payment_methods WHERE code=$1', [p.method]);
  if (!m) throw new AppError('UNKNOWN_METHOD', `Unknown payment method ${p.method}`);
  const ins = await q1<any>(tx,
    `INSERT INTO payment_transactions(order_id,attempt_id,method,provider,provider_txn_id,amount,shipment_id,kind,recorded_by,currency)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (provider, provider_txn_id) DO NOTHING RETURNING id`,
    [p.orderId, p.attemptId ?? null, p.method, p.provider, p.txnId, amount.toFixed(3), p.shipmentId ?? null, p.kind ?? 'payment', actor.userId, order.currency]);
  if (!ins) return { duplicate: true as const, transactionId: (await q1<any>(tx, 'SELECT id FROM payment_transactions WHERE provider=$1 AND provider_txn_id=$2', [p.provider, p.txnId]))!.id as number };

  const prepay = D(order.recognized_total).isZero();
  await tx.query('UPDATE orders SET paid_total=paid_total+$2, prepayment_balance=prepayment_balance+$3 WHERE id=$1', [p.orderId, amount.toFixed(3), prepay ? amount.toFixed(3) : '0']);
  await postJournal(tx, {
    memo: `Payment ${p.provider}/${p.txnId} for ${order.number}`, sourceType: 'payment', sourceId: ins.id, userId: actor.userId,
    lines: [
      { account: p.debitAccount ?? DEBIT_ACCOUNT[m.kind], debit: amount, divisionId: order.division_id },
      { account: prepay ? 'customer_prepayments' : 'ar', credit: amount, orderId: p.orderId, divisionId: order.division_id },
    ],
  });
  const status = await recomputePaymentStatus(tx, p.orderId);
  await orderEvent(tx, p.orderId, actor, 'payment.received', { amount: amount.toFixed(3), method: p.method, provider: p.provider, txnId: p.txnId, status });
  return { duplicate: false as const, transactionId: ins.id as number, status };
}

/* --------------------------- manual / bank payments -------------------------- */

export async function recordManualPayment(tx: Tx, actor: Actor, i: { orderId: number; method: string; amount: Num; reference: string; idempotencyKey?: string; account?: 'bank' | 'cash' }) {
  need(actor, 'payments.record');
  const m = await q1<any>(tx, 'SELECT * FROM payment_methods WHERE code=$1 AND enabled', [i.method]);
  if (!m || m.kind === 'cod') throw new AppError('INVALID_METHOD', 'Use COD collection for cash-on-delivery');
  const order = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1', [i.orderId]);
  if (!order) throw notFound('Order');
  if (['cancelled'].includes(order.status)) throw new AppError('ORDER_CANCELLED', 'Cannot take payment for a cancelled order', 409);
  const remaining = D(order.total).minus(order.paid_total);
  if (D(i.amount).gt(remaining) ) throw new AppError('OVERPAYMENT', `Amount exceeds the outstanding balance (${remaining.toFixed(0)})`, 409);
  if (!m.allow_partial && D(i.amount).lt(remaining)) throw new AppError('PARTIAL_NOT_ALLOWED', 'This payment method does not allow partial payments', 409);
  const txnId = i.idempotencyKey ?? `${i.reference}`;
  const attempt = await q1<any>(tx,
    `INSERT INTO payment_attempts(order_id,method,provider,amount,status,provider_ref,idempotency_key) VALUES ($1,$2,'manual',$3,'succeeded',$4,$5)
     ON CONFLICT (provider, provider_ref) DO NOTHING RETURNING id`, [i.orderId, i.method, D(i.amount).toFixed(3), txnId, i.idempotencyKey ?? null]);
  const r = await applyPayment(tx, actor, { orderId: i.orderId, method: i.method, provider: 'manual', txnId, amount: i.amount, attemptId: attempt?.id, debitAccount: i.account ?? 'bank' });
  await autoConfirmIfPaid(tx, i.orderId);
  return r;
}

/* ------------------------------ online payments ------------------------------ */

export async function createPaymentSession(tx: Tx, actor: Actor, i: { orderId: number; method: string; idempotencyKey?: string }) {
  const order = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1 FOR UPDATE', [i.orderId]);
  if (!order) throw notFound('Order');
  const m = await q1<any>(tx, 'SELECT * FROM payment_methods WHERE code=$1 AND enabled', [i.method]);
  if (!m || m.kind !== 'online') throw new AppError('INVALID_METHOD', 'Not an online payment method');
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT * FROM payment_attempts WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { attemptId: ex.id as number, reference: ex.provider_ref as string, redirectUrl: null as string | null, integration: 'existing' as const };
  }
  const due = D(order.total).minus(order.paid_total);
  if (due.lte(0)) throw new AppError('ALREADY_PAID', 'Order is already fully paid', 409);
  const adapter = adapters[m.provider];
  const reference = randomUUID();
  const attempt = await q1<any>(tx,
    `INSERT INTO payment_attempts(order_id,method,provider,amount,provider_ref,idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [i.orderId, i.method, m.provider, due.toFixed(3), reference, i.idempotencyKey ?? null]);
  await recomputePaymentStatus(tx, i.orderId);
  const session = adapter?.configured() ? adapter.createSession({ orderNumber: order.number, amount: due.toFixed(0), currency: order.currency, reference }) : null;
  await orderEvent(tx, i.orderId, actor, 'payment.attempt', { attemptId: attempt.id, provider: m.provider, integrated: !!session });
  return {
    attemptId: attempt.id as number, reference, redirectUrl: session?.redirectUrl ?? null,
    integration: session ? ('configured' as const) : ('not_configured' as const),
    message: session ? undefined : 'Online gateway integration is not configured: payment must be confirmed manually by staff.',
  };
}

/** Staff fallback while no gateway is configured: confirm that money for a pending attempt really arrived. */
export async function confirmAttemptManually(tx: Tx, actor: Actor, attemptId: number, reference: string) {
  need(actor, 'payments.record');
  const a = await q1<any>(tx, 'SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE', [attemptId]);
  if (!a) throw notFound('Payment attempt');
  if (a.status !== 'pending') throw new AppError('BAD_STATE', `Attempt is ${a.status}`, 409);
  await tx.query(`UPDATE payment_attempts SET status='succeeded' WHERE id=$1`, [attemptId]);
  const r = await applyPayment(tx, actor, { orderId: a.order_id, method: a.method, provider: `${a.provider}-manual`, txnId: reference, amount: a.amount, attemptId, debitAccount: 'provider_clearing' });
  await autoConfirmIfPaid(tx, a.order_id);
  return r;
}

/**
 * Process a provider callback. Safe to call repeatedly with the same event (duplicate deliveries, retries).
 * The caller MUST have verified the signature (signatureValid). Unverified events are stored but never applied.
 */
export async function processProviderEvent(tx: Tx, source: string, ev: ProviderEvent, raw: unknown, signatureValid: boolean) {
  const ins = await q1<any>(tx,
    `INSERT INTO webhook_events(source,event_id,event_type,payload,signature_valid) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (source,event_id) DO NOTHING RETURNING id`, [source, ev.eventId, ev.type, JSON.stringify(raw), signatureValid]);
  const row = ins ?? (await q1<any>(tx, 'SELECT * FROM webhook_events WHERE source=$1 AND event_id=$2 FOR UPDATE', [source, ev.eventId]))!;
  if (!ins && row.status === 'processed') return { status: 'duplicate' as const };
  const id = row.id;
  await tx.query('UPDATE webhook_events SET attempts=attempts+1 WHERE id=$1', [id]);
  const fail = async (why: string) => { await tx.query(`UPDATE webhook_events SET status='failed', error=$2 WHERE id=$1`, [id, why]); return { status: 'failed' as const, error: why }; };
  if (!signatureValid) return fail('invalid signature');

  const attempt = await q1<any>(tx, 'SELECT * FROM payment_attempts WHERE provider=$1 AND provider_ref=$2 FOR UPDATE', [source, ev.reference]);
  if (!attempt) return fail('unknown payment reference');
  if (ev.type === 'payment.failed') {
    if (attempt.status === 'pending') await tx.query(`UPDATE payment_attempts SET status='failed', failure_reason=$2 WHERE id=$1`, [attempt.id, ev.reason ?? 'failed']);
    await recomputePaymentStatus(tx, attempt.order_id);
    await orderEvent(tx, attempt.order_id, SYSTEM, 'payment.failed', { reference: ev.reference, reason: ev.reason });
    await tx.query(`UPDATE webhook_events SET status='processed', processed_at=now(), error=NULL WHERE id=$1`, [id]);
    return { status: 'processed' as const };
  }
  if (attempt.status === 'succeeded') { await tx.query(`UPDATE webhook_events SET status='processed', processed_at=now() WHERE id=$1`, [id]); return { status: 'duplicate' as const }; }
  if (ev.amount != null && !D(ev.amount).equals(attempt.amount)) return fail(`amount mismatch: expected ${attempt.amount}, got ${ev.amount}`); // never trust a mismatching callback
  await tx.query(`UPDATE payment_attempts SET status='succeeded' WHERE id=$1`, [attempt.id]);
  await applyPayment(tx, SYSTEM, { orderId: attempt.order_id, method: attempt.method, provider: source, txnId: ev.transactionId ?? ev.eventId, amount: attempt.amount, attemptId: attempt.id });
  await autoConfirmIfPaid(tx, attempt.order_id);
  await tx.query(`UPDATE webhook_events SET status='processed', processed_at=now(), error=NULL WHERE id=$1`, [id]);
  return { status: 'processed' as const };
}

/** A paid order that is still waiting is confirmed (stock reserved). If stock is gone the order is flagged, not silently lost. */
async function autoConfirmIfPaid(tx: Tx, orderId: number) {
  const o = await q1<any>(tx, 'SELECT id,status,payment_status,payment_method FROM orders WHERE id=$1', [orderId]);
  if (!['new', 'awaiting_confirmation'].includes(o.status) || o.payment_status !== 'paid') return;
  const m = await q1<any>(tx, 'SELECT kind FROM payment_methods WHERE code=$1', [o.payment_method]);
  if (m?.kind === 'cod') return;
  const { confirmOrder } = await import('./orders');
  const r = await savepoint(tx, () => confirmOrder(tx, SYSTEM, orderId));
  if (!r.ok) {
    await orderEvent(tx, orderId, SYSTEM, 'confirm.failed_after_payment', { error: (r.error as Error).message });
    await tx.query(`INSERT INTO notifications(kind,title,body,link) VALUES ('payment_needs_attention','Paid order could not be confirmed',$1,$2)`,
      [`Order ${orderId} is paid but stock reservation failed: ${(r.error as Error).message}`, `/orders/${orderId}`]);
  }
}

/* ---------------------------------- refunds ---------------------------------- */

export async function refund(tx: Tx, actor: Actor, i: {
  orderId: number; amount: Num; reason: string; paymentTransactionId?: number; returnId?: number; idempotencyKey?: string;
}) {
  if (actor.userId !== null) need(actor, 'payments.refund');
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT * FROM refund_transactions WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { duplicate: true as const, refundId: ex.id as number };
  }
  const order = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1 FOR UPDATE', [i.orderId]);
  if (!order) throw notFound('Order');
  const amount = D(i.amount);
  if (amount.lte(0)) throw new AppError('INVALID_AMOUNT', 'Refund amount must be positive');
  const refundable = D(order.paid_total).minus(order.refunded_total);
  if (amount.gt(refundable)) throw new AppError('REFUND_EXCEEDS_PAID', `Refund ${amount.toFixed(0)} exceeds refundable ${refundable.toFixed(0)}`, 409);
  const tr = i.paymentTransactionId
    ? await q1<any>(tx, 'SELECT t.*, m.kind FROM payment_transactions t JOIN payment_methods m ON m.code=t.method WHERE t.id=$1 AND t.order_id=$2', [i.paymentTransactionId, i.orderId])
    : await q1<any>(tx, 'SELECT t.*, m.kind FROM payment_transactions t JOIN payment_methods m ON m.code=t.method WHERE t.order_id=$1 ORDER BY t.id DESC LIMIT 1', [i.orderId]);
  if (!tr) throw new AppError('NO_PAYMENT', 'No payment to refund against', 409);
  if (i.paymentTransactionId) {
    const done = await q1<any>(tx, 'SELECT COALESCE(sum(amount),0) s FROM refund_transactions WHERE payment_transaction_id=$1 AND status<>$2', [tr.id, 'failed']);
    if (amount.plus(done.s).gt(tr.amount)) throw new AppError('REFUND_EXCEEDS_TXN', 'Refund exceeds the original transaction', 409);
  }
  const r = await q1<any>(tx,
    `INSERT INTO refund_transactions(order_id,payment_transaction_id,return_id,amount,reason,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [i.orderId, tr.id, i.returnId ?? null, amount.toFixed(3), i.reason, i.idempotencyKey ?? null, actor.userId]);
  const fromPrepay = Decimal.min(amount, order.prepayment_balance);
  const fromAr = amount.minus(fromPrepay);
  const credit = tr.kind === 'online' ? 'provider_clearing' : tr.kind === 'cod' ? 'cash' : 'bank';
  await postJournal(tx, {
    memo: `Refund for ${order.number}: ${i.reason}`, sourceType: 'refund', sourceId: r.id, userId: actor.userId,
    lines: [
      { account: 'customer_prepayments', debit: fromPrepay, orderId: i.orderId, divisionId: order.division_id },
      { account: 'ar', debit: fromAr, orderId: i.orderId, divisionId: order.division_id },
      { account: credit, credit: amount },
    ],
  });
  await tx.query('UPDATE orders SET refunded_total=refunded_total+$2, prepayment_balance=prepayment_balance-$3 WHERE id=$1', [i.orderId, amount.toFixed(3), fromPrepay.toFixed(3)]);
  const status = await recomputePaymentStatus(tx, i.orderId);
  await orderEvent(tx, i.orderId, actor, 'payment.refunded', { amount: amount.toFixed(3), reason: i.reason, status });
  await audit(tx, actor, 'payment.refund', 'order', i.orderId, null, { amount: amount.toFixed(3), reason: i.reason });
  return { duplicate: false as const, refundId: r.id as number, status };
}

/* ------------------------------------ COD ------------------------------------ */

/** Courier confirms cash collected on delivery (may differ from expected: short/over is recorded as-is). */
export async function recordCodCollection(tx: Tx, actor: Actor, i: { shipmentId: number; amount: Num }) {
  need(actor, 'payments.record');
  const s = await q1<any>(tx, 'SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [i.shipmentId]);
  if (!s) throw notFound('Shipment');
  if (s.status !== 'delivered') throw new AppError('NOT_DELIVERED', 'COD can only be collected on a delivered shipment', 409);
  if (D(s.cod_collected).gt(0)) throw new AppError('ALREADY_COLLECTED', 'COD already recorded for this shipment', 409);
  const amount = D(i.amount);
  if (amount.lte(0)) throw new AppError('INVALID_AMOUNT', 'Collected amount must be positive');
  const order = await q1<any>(tx, 'SELECT total, paid_total FROM orders WHERE id=$1', [s.order_id]);
  if (D(order.paid_total).plus(amount).gt(order.total)) throw new AppError('OVERPAYMENT', 'Collected amount exceeds the order balance', 409);
  const r = await applyPayment(tx, actor, { orderId: s.order_id, method: 'cod', provider: 'cod', txnId: `shipment-${s.id}`, amount, shipmentId: s.id, kind: 'cod' });
  await tx.query('UPDATE shipments SET cod_collected=$2 WHERE id=$1', [s.id, amount.toFixed(3)]);
  const { maybeComplete } = await import('./orders');
  await maybeComplete(tx, s.order_id);
  return r;
}

export async function codReconciliation(tx: Tx, providerId?: number) {
  return q<any>(tx,
    `SELECT s.id shipment_id, s.provider_id, o.number order_number, sp.name provider, s.status, s.cod_expected expected, s.cod_collected collected,
            s.delivery_fee, sp.cod_fee_pct, (s.cod_expected - s.cod_collected) outstanding, s.settlement_id
       FROM shipments s JOIN orders o ON o.id=s.order_id JOIN shipping_providers sp ON sp.id=s.provider_id
      WHERE s.settlement_id IS NULL AND (s.cod_expected > 0 OR s.delivery_fee > 0) AND s.status IN ('delivered','returned_to_origin','failed','rejected')
        AND ($1::int IS NULL OR s.provider_id=$1) ORDER BY s.id`, [providerId ?? null]);
}

/**
 * Reconcile a courier remittance: gross collected − delivery charges − provider deductions = net received.
 * If `receivedNet` is supplied and differs from the computed figure the settlement is refused so the
 * variance is investigated, not silently absorbed.
 */
export async function settleCod(tx: Tx, actor: Actor, i: { providerId: number; shipmentIds: number[]; receivedNet?: Num; extraDeductions?: Num; reference?: string; account?: 'bank' | 'cash' }) {
  need(actor, 'payments.settle');
  const sp = await q1<any>(tx, 'SELECT * FROM shipping_providers WHERE id=$1', [i.providerId]);
  if (!sp) throw notFound('Shipping provider');
  const ships = await q<any>(tx, 'SELECT * FROM shipments WHERE id = ANY($1) AND provider_id=$2 FOR UPDATE', [i.shipmentIds, i.providerId]);
  if (ships.length !== new Set(i.shipmentIds).size) throw new AppError('INVALID_SHIPMENTS', 'Some shipments do not belong to this provider', 400);
  if (ships.some((s) => s.settlement_id)) throw new AppError('ALREADY_SETTLED', 'A shipment is already settled', 409);
  const gross = sum(ships.map((s) => s.cod_collected));
  const charges = sum(ships.map((s) => s.delivery_fee));
  const deductions = gross.times(sp.cod_fee_pct).div(100).toDecimalPlaces(0).plus(i.extraDeductions ?? 0);
  const net = gross.minus(charges).minus(deductions);
  if (i.receivedNet != null && !D(i.receivedNet).equals(net))
    throw new AppError('SETTLEMENT_MISMATCH', 'Received amount differs from the computed net', 409, { gross: gross.toFixed(0), charges: charges.toFixed(0), deductions: deductions.toFixed(0), expectedNet: net.toFixed(0), receivedNet: String(i.receivedNet) });
  const st = await q1<any>(tx,
    `INSERT INTO provider_settlements(kind,shipping_provider_id,reference,gross,delivery_charges,deductions,net,created_by) VALUES ('cod',$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [i.providerId, i.reference ?? null, gross.toFixed(3), charges.toFixed(3), deductions.toFixed(3), net.toFixed(3), actor.userId]);
  await tx.query('UPDATE shipments SET settlement_id=$2 WHERE id = ANY($1)', [i.shipmentIds, st.id]);
  await postJournal(tx, {
    memo: `COD settlement #${st.id} ${sp.name}`, sourceType: 'cod_settlement', sourceId: st.id, userId: actor.userId,
    lines: [
      { account: i.account ?? 'bank', debit: net },
      { account: 'shipping_expense', debit: charges },
      { account: 'payment_fees', debit: deductions },
      { account: 'cod_receivable', credit: gross },
    ],
  });
  return { settlementId: st.id as number, gross: gross.toFixed(3), charges: charges.toFixed(3), deductions: deductions.toFixed(3), net: net.toFixed(3) };
}

export async function onlineReconciliation(tx: Tx, provider?: string) {
  return q<any>(tx,
    `SELECT t.id, t.provider, t.provider_txn_id, o.number order_number, t.amount, t.created_at
       FROM payment_transactions t JOIN orders o ON o.id=t.order_id JOIN payment_methods m ON m.code=t.method
      WHERE m.kind='online' AND t.settlement_id IS NULL AND ($1::text IS NULL OR t.provider LIKE $1||'%') ORDER BY t.id`, [provider ?? null]);
}

export async function settleOnline(tx: Tx, actor: Actor, i: { transactionIds: number[]; fees: Num; receivedNet?: Num; reference?: string }) {
  need(actor, 'payments.settle');
  const txs = await q<any>(tx, 'SELECT t.* FROM payment_transactions t JOIN payment_methods m ON m.code=t.method WHERE t.id = ANY($1) AND m.kind=$2 FOR UPDATE', [i.transactionIds, 'online']);
  if (txs.length !== new Set(i.transactionIds).size) throw new AppError('INVALID_TRANSACTIONS', 'Some transactions are not online payments', 400);
  if (txs.some((t) => t.settlement_id)) throw new AppError('ALREADY_SETTLED', 'A transaction is already settled', 409);
  const gross = sum(txs.map((t) => t.amount)), fees = D(i.fees), net = gross.minus(fees);
  if (i.receivedNet != null && !D(i.receivedNet).equals(net))
    throw new AppError('SETTLEMENT_MISMATCH', 'Received amount differs from the computed net', 409, { gross: gross.toFixed(0), fees: fees.toFixed(0), expectedNet: net.toFixed(0) });
  const st = await q1<any>(tx,
    `INSERT INTO provider_settlements(kind,payment_provider,reference,gross,deductions,net,created_by) VALUES ('online',$1,$2,$3,$4,$5,$6) RETURNING id`,
    [txs[0].provider, i.reference ?? null, gross.toFixed(3), fees.toFixed(3), net.toFixed(3), actor.userId]);
  await tx.query('UPDATE payment_transactions SET settlement_id=$2 WHERE id = ANY($1)', [i.transactionIds, st.id]);
  await postJournal(tx, { memo: `Online settlement #${st.id}`, sourceType: 'online_settlement', sourceId: st.id, userId: actor.userId,
    lines: [{ account: 'bank', debit: net }, { account: 'payment_fees', debit: fees }, { account: 'provider_clearing', credit: gross }] });
  return { settlementId: st.id as number, gross: gross.toFixed(3), fees: fees.toFixed(3), net: net.toFixed(3) };
}
