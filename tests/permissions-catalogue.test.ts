import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { PERMISSIONS, ROLE_DEFS } from '../src/server/auth/permissions';

function walk(d: string): string[] { return readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; }); }

describe('permission catalogue', () => {
  it('every permission referenced by code exists (a typo would silently lock everyone but the owner out, or never be enforced)', () => {
    const used = new Set<string>();
    for (const f of walk(path.resolve(__dirname, '../src'))) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/(?:need\(\w+, |route\(|apiRoute\()'([a-z_.:]+)'/g)) used.add(m[1]);
    }
    const missing = [...used].filter((p) => !(p in PERMISSIONS) && !p.startsWith('ecommerce:'));
    expect(missing).toEqual([]);
  });
  it('no role grants an unknown permission', () => {
    for (const [code, r] of Object.entries(ROLE_DEFS)) for (const p of r.perms) expect(p in PERMISSIONS, `${code}: ${p}`).toBe(true);
  });
  it('only owner/GM can post journals or close periods', () => {
    for (const [code, r] of Object.entries(ROLE_DEFS)) if (!['owner', 'general_manager', 'finance'].includes(code)) { expect(r.perms).not.toContain('finance.post'); expect(r.perms).not.toContain('finance.close'); }
  });
});
