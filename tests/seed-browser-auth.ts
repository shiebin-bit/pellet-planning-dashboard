import pg from 'pg';
import { runMigrations } from '../server/migrate';
import { provisionFirstAdmin } from '../server/auth';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/test/i.test(new URL(url).pathname) || !['localhost','127.0.0.1'].includes(new URL(url).hostname) || url !== process.env.DATABASE_URL || new URL(url).port === '5434') throw Error('Use the explicitly disposable browser database.');
const pool = new pg.Pool({ connectionString: url });
try {
  await runMigrations(pool);
  const { rows } = await pool.query('SELECT count(*)::int AS count FROM auth_users');
  if (rows[0].count === 0) await provisionFirstAdmin(pool, { username: 'integration-admin', displayName: 'Fictional test admin', password: 'Fictional-integration-only-42' });
} finally { await pool.end(); }
