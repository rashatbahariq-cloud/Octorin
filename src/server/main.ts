import { pgDb, pgliteDb } from './db.ts';
import { migrate } from './migrate.ts';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

const cfg = loadConfig();
const url = process.env.DATABASE_URL;
if (cfg.production && !url) throw new Error('DATABASE_URL is required in production');
// Without DATABASE_URL (development / evaluation) an embedded PostgreSQL (PGlite) persists under DATA_DIR/pg.
const db = url ? pgDb(url) : await pgliteDb(`${cfg.dataDir}/pg`);
const applied = await migrate(db);
if (applied.length) console.log('migrations applied:', applied.join(', '));
const { app } = await buildApp(db);
await app.listen({ port: cfg.port, host: process.env.HOST ?? '0.0.0.0' });
console.log(`Fuel management system listening on :${cfg.port} (${url ? 'PostgreSQL' : 'embedded PGlite — evaluation only'})`);
const stop = async () => { await app.close(); await db.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
