import { generateSecret, generateURI, verifySync } from 'otplib';

export const newTotpSecret = () => generateSecret();
export const totpUri = (label: string, secret: string) => generateURI({ issuer: 'SAAS BY OCTORIN', label, secret });
export function verifyTotp(secret: string, token: string): boolean {
  try { return verifySync({ secret, token: token.replace(/\s/g, ''), epochTolerance: 30 }).valid; } catch { return false; }
}
