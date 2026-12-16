import pg from 'pg';
import { AppError, mapDbError } from './errors';

export type Tx = pg.PoolClient;
let pool: pg.Pool | undefined;

export function getPool(url = process.env.DATABASE_URL) {
  if (!pool) {
    if (!url) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX ?? 10) });
  }
  return pool;
}
export async function closePool() { await pool?.end(); pool = undefined; }

export type Isolation = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

/**
 * Run `fn` in a transaction. Retries on deadlock / serialization failure.
 * All business operations (reserve, confirm, pay, refund, receive, settle...) go through this.
 */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, opts: { isolation?: Isolation; retries?: number } = {}): Promise<T> {
  const retries = opts.retries ?? 4;
  for (let attempt = 0; ; attempt++) {
    const client = await getPool().connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${opts.isolation ?? 'READ COMMITTED'}`);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e: any) {
      await client.query('ROLLBACK').catch(() => {});
      if ((e?.code === '40001' || e?.code === '40P01') && attempt < retries) {
        await new Promise((r) => setTimeout(r, 15 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      return mapDbError(e);
    } finally { client.release(); }
  }
}

export async function q<T = any>(tx: Pick<pg.ClientBase, 'query'>, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query(sql, params as any[])).rows as T[];
}
export async function q1<T = any>(tx: Pick<pg.ClientBase, 'query'>, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(tx, sql, params))[0];
}
/** Run a block that may fail without aborting the surrounding transaction. */
export async function savepoint<T>(tx: Tx, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const name = 'sp_' + Math.random().toString(36).slice(2, 9);
  await tx.query(`SAVEPOINT ${name}`);
  try { const value = await fn(); await tx.query(`RELEASE SAVEPOINT ${name}`); return { ok: true, value }; }
  catch (error) { await tx.query(`ROLLBACK TO SAVEPOINT ${name}`); return { ok: false, error }; }
}
export { AppError };
