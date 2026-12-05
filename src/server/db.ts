import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export interface Tx {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number }>;
}
export interface Db extends Tx {
  tx<T>(fn: (t: Tx) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  kind: 'pg' | 'pglite';
}

/** Production driver: PostgreSQL via connection pool. numeric stays a string (exact), bigint -> number. */
export function pgDb(connectionString: string): Db {
  pg.types.setTypeParser(20, (v) => Number(v));
  const pool = new pg.Pool({ connectionString, max: 10 });
  const wrap = (c: pg.PoolClient | pg.Pool): Tx => ({
    async query(sql, params) {
      const r = await c.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
  });
  return {
    kind: 'pg',
    ...wrap(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(wrap(c));
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

/** Embedded real-PostgreSQL (WASM) used for tests / single-node evaluation. Same SQL, same triggers. */
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const lite = new PGlite(dataDir);
  await lite.waitReady;
  const wrap = (c: { query: PGlite['query'] }): Tx => ({
    async query(sql, params) {
      const r = await c.query(sql, params as any[]);
      return { rows: r.rows as any[], rowCount: (r as any).affectedRows || r.rows.length };
    },
  });
  let chain: Promise<unknown> = Promise.resolve();
  return {
    kind: 'pglite',
    ...wrap(lite),
    tx(fn) {
      // PGlite has a single connection: serialise transactions (same semantics as SERIALIZABLE-by-queue).
      const run = chain.then(() => lite.transaction(async (t) => fn(wrap(t as any))));
      chain = run.catch(() => {});
      return run as Promise<any>;
    },
    async exec(sql) { await lite.exec(sql); },
    async close() { await lite.close(); },
  };
}
