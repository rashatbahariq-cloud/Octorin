import { withTx } from '@/server/db';
import { logout } from '@/server/auth/session';
import { COOKIE, readCookie } from '@/server/http';
export async function POST(req: Request) {
  const t = readCookie(req, COOKIE); if (t) await withTx((tx) => logout(tx, t));
  const res = Response.json({ ok: true }); res.headers.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Max-Age=0`); return res;
}
