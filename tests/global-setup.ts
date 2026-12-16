import { Client } from 'pg';
import path from 'node:path';
import { migrate } from '../scripts/migrate';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://tboo:tboo@127.0.0.1:5432/postgres';
export const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgres://tboo:tboo@127.0.0.1:5432/tboo_test';

export default async function setup() {
  const name = new URL(TEST_URL).pathname.slice(1);
  const c = new Client({ connectionString: ADMIN }); await c.connect();
  await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [name]);
  await c.query(`DROP DATABASE IF EXISTS ${name}`); await c.query(`CREATE DATABASE ${name}`); await c.end();
  await migrate(TEST_URL, path.resolve(__dirname, '../db/migrations'));
  process.env.DATABASE_URL = TEST_URL;
}
