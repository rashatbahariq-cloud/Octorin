import { pgDb } from './db.ts';
import { migrate } from './migrate.ts';
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
const db = pgDb(url);
const done = await migrate(db);
console.log(done.length ? `Applied: ${done.join(', ')}` : 'Database is up to date');
await db.close();
