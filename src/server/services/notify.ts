import nodemailer from 'nodemailer';
import { Tx, q, q1 } from '../db';
import { AppError } from '../errors';
import { Actor, need } from '../auth/actor';

export interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }
/** SMTP transport; null (=> NOT CONFIGURED) unless SMTP_URL (e.g. smtps://user:pass@host:465) and MAIL_FROM are set. */
export function smtpMailer(): Mailer | null {
  const url = process.env.SMTP_URL, from = process.env.MAIL_FROM; if (!url || !from) return null;
  const t = nodemailer.createTransport(url);
  return { send: async (m) => { await t.sendMail({ from, to: m.to, subject: m.subject, text: m.text }); } };
}
export const emailStatus = () => (smtpMailer() ? { configured: true, note: 'ready' } : { configured: false, note: 'NOT CONFIGURED — emails stay queued (set SMTP_URL and MAIL_FROM). WhatsApp/SMS delivery is NOT BUILT.' });

export async function enqueueEmail(tx: Tx, to: string, subject: string, body: string) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return; // never queue to a malformed address
  await tx.query(`INSERT INTO notification_outbox(channel,to_addr,subject,body) VALUES ('email',$1,$2,$3)`, [to, subject.slice(0, 200), body.slice(0, 5000)]);
}
/** Queue an email for a user (their login email). Used by task assignment, overdue tasks, etc. */
export async function emailUser(tx: Tx, userId: number, subject: string, body: string) {
  const u = await q1<any>(tx, 'SELECT email FROM users WHERE id=$1 AND active', [userId]); if (u) await enqueueEmail(tx, u.email, subject, body);
}
/** Deliver pending emails. Each row is claimed with SKIP LOCKED so concurrent workers never double-send; failures retry up to 5 times. */
export async function deliverOutbox(tx: Tx, mailer: Mailer | null = smtpMailer(), limit = 50) {
  if (!mailer) return { sent: 0, failed: 0, skipped: 'NOT CONFIGURED' as const };
  const rows = await q<any>(tx, `SELECT * FROM notification_outbox WHERE status='pending' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]);
  let sent = 0, failed = 0;
  for (const r of rows) {
    try { await mailer.send({ to: r.to_addr, subject: r.subject, text: r.body }); await tx.query(`UPDATE notification_outbox SET status='sent', sent_at=now(), attempts=attempts+1, last_error=NULL WHERE id=$1`, [r.id]); sent++; }
    catch (e: any) { await tx.query(`UPDATE notification_outbox SET attempts=attempts+1, last_error=$2, status=CASE WHEN attempts+1>=5 THEN 'failed' ELSE 'pending' END WHERE id=$1`, [r.id, String(e?.message ?? e).slice(0, 300)]); failed++; }
  }
  return { sent, failed };
}
export async function outboxOverview(tx: Tx, actor: Actor) {
  need(actor, 'settings.manage');
  return { status: emailStatus(), counts: await q(tx, `SELECT status, count(*)::int n FROM notification_outbox GROUP BY status`), recent: await q(tx, 'SELECT id, to_addr, subject, status, attempts, last_error, created_at FROM notification_outbox ORDER BY id DESC LIMIT 30') };
}
