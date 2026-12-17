import { withTx } from '@/server/db';
import { login } from '@/server/auth/session';
import { COOKIE, errorResponse, rateLimit } from '@/server/http';
import { z } from 'zod';
export async function POST(req: Request) {
  try {
    const b = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(await req.json());
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const r = await withTx(async (tx) => { await rateLimit(tx, `login:${ip}`, 20, 300); return login(tx, b.email, b.password, ip); });
    if (!r.ok) throw r.error; // thrown AFTER commit so lockout counters persist
    const res = Response.json({ user: r.user });
    res.headers.append('Set-Cookie', `${COOKIE}=${encodeURIComponent(r.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${12 * 3600}${process.env.NODE_ENV === 'production' && process.env.INSECURE_COOKIES !== '1' ? '; Secure' : ''}`);
    return res;
  } catch (e) { return errorResponse(e); }
}
