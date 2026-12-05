import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db.ts';
import type { Config } from '../config.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { sha256, decryptBuf, encryptBuf, randomToken } from '../crypto.ts';
import { can, type AuthUser } from './auth.ts';
import { notify } from './fuel.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });

// ───────────────────────────── Attachments ─────────────────────────────

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

export async function saveAttachment(db: Db, cfg: Config, u: AuthUser, b64: string, mime: string) {
  if (!ALLOWED.has(mime)) throw E(415, 'UNSUPPORTED_TYPE');
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length || buf.length > 6 * 1024 * 1024) throw E(413, 'FILE_SIZE', 'File must be between 1 byte and 6 MB');
  // Magic-byte check so a renamed script/HTML file cannot masquerade as an image.
  const head = buf.subarray(0, 4).toString('hex');
  const okMagic = (mime === 'image/jpeg' && head.startsWith('ffd8ff')) || (mime === 'image/png' && head === '89504e47') ||
    (mime === 'application/pdf' && head === '25504446') || (mime === 'image/webp' && buf.subarray(0, 4).toString() === 'RIFF');
  if (!okMagic) throw E(415, 'CONTENT_MISMATCH', 'File content does not match its declared type');
  const dir = join(cfg.dataDir, 'attachments'); mkdirSync(dir, { recursive: true });
  const name = randomToken(18);
  writeFileSync(join(dir, name), encryptBuf(cfg.attachmentKey, buf), { mode: 0o600 });
  const sha = sha256(buf);
  return db.tx(async (t) => {
    const r = (await t.query<any>(`INSERT INTO attachments (sha256, mime, size_bytes, storage_path, uploaded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, sha256`, [sha, mime, buf.length, name, u.id])).rows[0];
    await audit(t, ctxOf(u), 'attachment.upload', 'attachment', r.id, { sha256: sha, mime });
    return r;
  });
}

export async function readAttachment(db: Db, cfg: Config, u: AuthUser, id: string) {
  const a = (await db.query<any>('SELECT * FROM attachments WHERE id=$1', [id])).rows[0];
  if (!a) throw E(404, 'NOT_FOUND');
  const allowed = a.uploaded_by === u.id || ['audit.view', 'fuel.view', 'finance.manage', 'disputes.decide', 'disputes.approve', 'funding.approve'].some((p) => can(u, p));
  if (!allowed) throw E(403, 'FORBIDDEN');
  return { mime: a.mime, data: decryptBuf(cfg.attachmentKey, readFileSync(join(cfg.dataDir, 'attachments', a.storage_path))) };
}

// ───────────────────────────── Alerts ─────────────────────────────

export async function handleAlert(db: Db, u: AuthUser, id: string, status: 'acknowledged' | 'closed', notes: string) {
  if (!notes || notes.length < 3) throw E(400, 'VALIDATION', 'A note is required when handling an alert');
  return db.tx(async (t) => {
    const a = (await t.query<any>('SELECT * FROM alerts WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!a) throw E(404, 'NOT_FOUND');
    // An alert on a transaction does not accuse anyone; handling it only records a human review decision.
    await t.query('UPDATE alerts SET status=$2, handled_by=$3, handled_at=now(), notes=$4 WHERE id=$1', [id, status, u.id, notes]);
    await audit(t, ctxOf(u), 'alert.' + status, 'alert', id, { rule: a.rule_code, notes });
    return { status };
  });
}

// ───────────────────────────── Disputes & investigations ─────────────────────────────

export async function raiseDispute(db: Db, u: AuthUser, i: { txId: string; party?: string; reason: string; notes?: string }) {
  if (!i.reason || i.reason.length < 5) throw E(400, 'VALIDATION', 'Reason is required');
  return db.tx(async (t) => {
    const tx = (await t.query<any>('SELECT t.*, d.user_id duser FROM fuel_transactions t JOIN drivers d ON d.id=t.driver_id WHERE t.id=$1', [i.txId])).rows[0];
    if (!tx) throw E(404, 'TX_NOT_FOUND');
    const isDriver = u.roles.includes('driver');
    if (isDriver && tx.duser !== u.id) throw E(403, 'FORBIDDEN', 'You can only dispute your own operations');
    if (!isDriver && u.stationId && tx.station_id !== u.stationId) throw E(403, 'FORBIDDEN');
    const ref = `DS-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_dispute_no') n`)).rows[0].n).padStart(5, '0')}`;
    const d = (await t.query<any>(
      `INSERT INTO disputes (ref_no, transaction_id, raised_by, party, reason, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [ref, i.txId, u.id, i.party ?? (isDriver ? 'driver' : 'station'), i.reason, i.notes ?? null])).rows[0];
    await audit(t, ctxOf(u), 'dispute.raise', 'dispute', d.id, { ref, tx: tx.tx_no });
    return d;
  });
}

export async function addDisputeEvidence(db: Db, u: AuthUser, id: string, i: { attachmentId?: string; note?: string }) {
  if (!i.attachmentId && !i.note) throw E(400, 'VALIDATION', 'Attachment or note required');
  return db.tx(async (t) => {
    const d = (await t.query<any>('SELECT * FROM disputes WHERE id=$1', [id])).rows[0];
    if (!d || ['closed', 'approved', 'rejected'].includes(d.status)) throw E(409, 'DISPUTE_FINAL');
    await t.query('INSERT INTO dispute_evidence (dispute_id, attachment_id, note, added_by) VALUES ($1,$2,$3,$4)', [id, i.attachmentId ?? null, i.note ?? null, u.id]);
    if (d.status === 'open' && can(u, 'disputes.decide')) await t.query(`UPDATE disputes SET status='under_review' WHERE id=$1`, [id]);
    await audit(t, ctxOf(u), 'dispute.evidence', 'dispute', id);
    return { ok: true };
  });
}

export async function accountantDecision(db: Db, u: AuthUser, id: string, i: { decision: 'accept' | 'reject'; notes: string; financialImpact?: string; operationalImpact?: string }) {
  if (!i.notes || i.notes.length < 5) throw E(400, 'VALIDATION', 'Decision notes required');
  return db.tx(async (t) => {
    const d = (await t.query<any>('SELECT * FROM disputes WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!d || !['open', 'under_review'].includes(d.status)) throw E(409, 'NOT_DECIDABLE');
    await t.query(`UPDATE disputes SET status='decided', accountant_id=$2, accountant_decision=$3, accountant_notes=$4, financial_impact=$5, operational_impact=$6 WHERE id=$1`,
      [id, u.id, i.decision, i.notes, i.financialImpact ?? null, i.operationalImpact ?? null]);
    await audit(t, ctxOf(u), 'dispute.decision', 'dispute', id, { decision: i.decision });
    return { status: 'decided' };
  });
}

export async function managementApproval(db: Db, u: AuthUser, id: string, approve: boolean, notes: string) {
  if (!notes || notes.length < 5) throw E(400, 'VALIDATION', 'Approval notes required');
  return db.tx(async (t) => {
    const d = (await t.query<any>('SELECT * FROM disputes WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!d || d.status !== 'decided') throw E(409, 'NOT_DECIDED');
    if (d.accountant_id === u.id) throw E(403, 'SEGREGATION_OF_DUTIES', 'The deciding accountant cannot approve the same dispute');
    const final = approve ? 'approved' : 'rejected';
    await t.query(`UPDATE disputes SET status=$2, approver_id=$3, approval_notes=$4, closed_at=now() WHERE id=$1`, [id, final, u.id, notes]);
    let correction: string | null = null;
    // An accepted dispute with a financial effect becomes a formal correction REQUEST; it still needs its own approver.
    if (approve && d.accountant_decision === 'accept') {
      const tx = (await t.query<any>('SELECT status FROM fuel_transactions WHERE id=$1', [d.transaction_id])).rows[0];
      const pending = await t.query(`SELECT 1 FROM ledger_corrections WHERE transaction_id=$1 AND status='pending'`, [d.transaction_id]);
      if (tx.status === 'approved' && !pending.rowCount && d.financial_impact) {
        correction = (await t.query<any>(
          `INSERT INTO ledger_corrections (transaction_id, kind, reason, requested_by) VALUES ($1,'reversal',$2,$3) RETURNING id`,
          [d.transaction_id, `Dispute ${d.ref_no}: ${d.accountant_notes}`, d.accountant_id])).rows[0].id;
      }
    }
    await notify(t, d.raised_by, 'dispute.closed', { ref_no: d.ref_no, status: final });
    await audit(t, ctxOf(u), 'dispute.' + final, 'dispute', id, { correction });
    return { status: final, correctionRequestId: correction };
  });
}

// ───────────────────────────── Visitor / contracted / emergency vehicles ─────────────────────────────

export async function createVisitorPermit(db: Db, u: AuthUser, i: {
  classification: 'visitor_permit' | 'contract_fleet' | 'emergency_exception'; plateNo: string; vin?: string; fuelTypeId: string; originGovernorate?: string; orgName: string;
  reason: string; driverId?: string; stationId?: string; maxLiters: string; validFrom: string; validTo: string; vehicleType?: string; tankCapacity?: string;
}) {
  return db.tx(async (t) => {
    let v = (await t.query<any>('SELECT * FROM vehicles WHERE upper(plate_no)=upper($1)', [i.plateNo])).rows[0];
    if (!v) {
      v = (await t.query<any>(
        `INSERT INTO vehicles (plate_no, vin, fuel_type_id, vehicle_type, tank_capacity_liters, qr_token, is_visitor, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,true,'active',$7) RETURNING *`,
        [i.plateNo, i.vin ?? null, i.fuelTypeId, i.vehicleType ?? null, i.tankCapacity ?? null, 'V' + randomToken(18), u.id])).rows[0];
    } else if (!v.is_visitor) throw E(409, 'FLEET_VEHICLE', 'This plate belongs to a registered fleet vehicle');
    const no = `VP-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_permit_no') n`)).rows[0].n).padStart(5, '0')}`;
    const p = (await t.query<any>(
      `INSERT INTO visitor_permits (permit_no, classification, vehicle_id, org_name, origin_governorate, reason, driver_id, station_id, fuel_type_id, max_liters, valid_from, valid_to, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [no, i.classification, v.id, i.orgName, i.originGovernorate ?? null, i.reason, i.driverId ?? null, i.stationId ?? null, i.fuelTypeId, i.maxLiters, i.validFrom, i.validTo, u.id])).rows[0];
    await audit(t, ctxOf(u), 'visitor.create', 'visitor_permit', p.id, { permit_no: no, plate: i.plateNo, class: i.classification });
    return { permit: p, vehicleId: v.id };
  });
}

export async function decideVisitorPermit(db: Db, u: AuthUser, id: string, approve: boolean) {
  return db.tx(async (t) => {
    const p = (await t.query<any>('SELECT * FROM visitor_permits WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p || p.status !== 'pending') throw E(409, 'NOT_PENDING');
    if (p.created_by === u.id) throw E(403, 'SEGREGATION_OF_DUTIES', 'The creator cannot approve the permit');
    await t.query('UPDATE visitor_permits SET status=$2, approved_by=$3 WHERE id=$1', [id, approve ? 'approved' : 'rejected', u.id]);
    await audit(t, ctxOf(u), approve ? 'visitor.approve' : 'visitor.reject', 'visitor_permit', id);
    return { status: approve ? 'approved' : 'rejected' };
  });
}
