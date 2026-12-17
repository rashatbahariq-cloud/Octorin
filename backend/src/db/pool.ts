import pg from 'pg';
import { config } from '../config.js';

// numeric/int8 stay strings: money is never converted to JS floats.
pg.types.setTypeParser(1700, (v) => v);
pg.types.setTypeParser(20, (v) => v);
// DATE columns stay 'YYYY-MM-DD' strings (no timezone shifting of business dates).
pg.types.setTypeParser(1082, (v) => v);

const base = {
  host: config.dbHost, port: config.dbPort, database: config.dbName, max: config.dbPoolMax, idleTimeoutMillis: 30_000,
  ...(config.dbSsl ? { ssl: { rejectUnauthorized: false } } : {}),
};

/** Tenant API: role octorin_app (NOBYPASSRLS, no ownership). */
export const appPool = new pg.Pool({ ...base, user: 'octorin_app' + config.dbUserSuffix, password: config.appDbPassword });
/** Developer Portal: role octorin_platform (platform tables only; no business-data grants). */
export const platformPool = new pg.Pool({ ...base, max: Math.min(5, config.dbPoolMax), user: 'octorin_platform' + config.dbUserSuffix, password: config.platformDbPassword });

export type Db = pg.PoolClient;

export async function closePools() { await Promise.all([appPool.end(), platformPool.end()]); }
