import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from '../src/server/migrations.generated';
describe('embedded migrations', () => {
  it('match db/migrations exactly (run `npm run gen:migrations` after adding one)', () => {
    const dir = path.resolve(__dirname, '../db/migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    expect(MIGRATIONS.map((m) => m.name)).toEqual(files);
    for (const m of MIGRATIONS) expect(m.sql).toBe(readFileSync(path.join(dir, m.name), 'utf8'));
  });
});

import { withTx, q } from './helpers';
describe('row level security', () => {
  it('every public table has RLS enabled (deny-by-default for Supabase anon/authenticated roles)', async () => {
    const rows = await withTx((tx) => q<any>(tx, `SELECT tablename FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity`));
    expect(rows.map((r) => r.tablename)).toEqual([]);
  });
});
