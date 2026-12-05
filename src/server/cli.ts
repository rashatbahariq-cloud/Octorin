/**
 * Operations CLI.
 *   npm run cli -- bootstrap-admin <username> "<Full Name>"   (password from BOOTSTRAP_ADMIN_PASSWORD or first stdin line; never a CLI argument)
 *   npm run cli -- verify-audit
 *   npm run cli -- seed-demo                                  (clearly flagged Demo data; refuses to run in production)
 */
import { createInterface } from 'node:readline';
import { pgDb, pgliteDb } from './db.ts';
import { migrate } from './migrate.ts';
import { loadConfig } from './config.ts';
import { createUser } from './services/auth.ts';
import { verifyAuditChain } from './audit.ts';

const [cmd, ...args] = process.argv.slice(2);
const cfg = loadConfig();
const db = process.env.DATABASE_URL ? pgDb(process.env.DATABASE_URL) : await pgliteDb(`${cfg.dataDir}/pg`);
await migrate(db);

async function readPassword(): Promise<string> {
  if (process.env.BOOTSTRAP_ADMIN_PASSWORD) return process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const rl = createInterface({ input: process.stdin });
  const line: string = await new Promise((res) => rl.once('line', res));
  rl.close();
  return line.trim();
}

try {
  if (cmd === 'bootstrap-admin') {
    const [username, fullName] = args;
    if (!username || !fullName) throw new Error('usage: bootstrap-admin <username> "<Full Name>"');
    const exists = (await db.query('SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE r.code=$1', ['super_admin'])).rowCount;
    if (exists && process.env.ALLOW_SECOND_ADMIN !== 'true') throw new Error('A super admin already exists. Use the admin UI, or set ALLOW_SECOND_ADMIN=true.');
    const id = await createUser(db, { roles: ['bootstrap'] }, { username, password: await readPassword(), fullName, roleCodes: ['super_admin'], mustChange: true });
    console.log('super admin created:', id, '(two-factor enrolment is required at first sign-in)');
  } else if (cmd === 'verify-audit') {
    console.log(await db.tx((t) => verifyAuditChain(t)));
  } else if (cmd === 'seed-demo') {
    if (cfg.production) throw new Error('Demo seeding is disabled in production');
    const { seedDemoCli } = await import('./demo.ts');
    console.log(await seedDemoCli(db));
  } else {
    console.log('commands: bootstrap-admin | verify-audit | seed-demo');
  }
} finally { await db.close(); }
