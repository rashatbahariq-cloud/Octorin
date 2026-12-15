import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';
import { unauthorized } from '../errors.js';

export interface AccessClaims {
  typ: 'user' | 'support' | 'platform';
  sub: string;            // user id (tenant user, or platform user for support/platform)
  tid?: string;           // tenant id (user + support tokens)
  sid?: string;           // session id (user + platform tokens)
  gid?: string;           // support grant id (support tokens)
  limited?: boolean;      // true => only MFA enrolment endpoints are allowed
}

const enc = (s: string) => new TextEncoder().encode(s);

export async function signAccess(c: AccessClaims, ttlSeconds = config.accessTtlSeconds): Promise<string> {
  const secret = c.typ === 'platform' ? config.platformJwtSecret : config.jwtSecret;
  return new SignJWT({ ...c }).setProtectedHeader({ alg: 'HS256' }).setIssuer('saas-by-octorin')
    .setIssuedAt().setExpirationTime(`${ttlSeconds}s`).sign(enc(secret));
}

export async function verifyAccess(token: string, expect: 'tenant' | 'platform'): Promise<AccessClaims> {
  try {
    const secret = expect === 'platform' ? config.platformJwtSecret : config.jwtSecret;
    const { payload } = await jwtVerify(token, enc(secret), { issuer: 'saas-by-octorin', algorithms: ['HS256'] });
    const c = payload as unknown as AccessClaims;
    if (expect === 'platform' ? c.typ !== 'platform' : c.typ === 'platform') throw new Error('wrong audience');
    return c;
  } catch {
    throw unauthorized('انتهت الجلسة أو الرمز غير صالح');
  }
}
