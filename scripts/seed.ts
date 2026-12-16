import { withTx, closePool } from '../src/server/db';
import { seedReference } from '../src/server/reference';
import { hashPassword } from '../src/server/auth/password';

/** Seeds reference/configuration data only (divisions, warehouses, roles, chart of accounts...). No mock operational data. */
export async function seed(url?: string) {
  await withTx(async (tx) => { await seedReference(tx); });
  const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
  if (email && password) {
    await withTx(async (tx) => {
      const ex = await tx.query('SELECT id FROM users WHERE lower(email)=lower($1)', [email]);
      if (ex.rowCount) return;
      const u = await tx.query(`INSERT INTO users(email,full_name,password_hash) VALUES ($1,$2,$3) RETURNING id`, [email, 'Owner', await hashPassword(password)]);
      await tx.query(`INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE code='owner'`, [u.rows[0].id]);
      console.log(`Owner account created: ${email}`);
    });
  } else console.log('ADMIN_EMAIL / ADMIN_PASSWORD not set: no user created.');
}
if (process.argv[1]?.endsWith('seed.ts')) seed().then(() => closePool()).catch((e) => { console.error(e); process.exit(1); });
