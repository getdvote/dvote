/* eslint-disable */
/**
 * START FRESH: deletes every merchant, their teams, every customer, card, point, reward, request,
 * message and image. Keeps only:
 *   - the platform admins (platform_admins) and their sign-in accounts, passwords and 2FA
 *   - the platform settings (Launch Partner spots), the table structure and the migrations history
 *
 *   npm run db:reset-keep-admin                 dry run: shows what would go, deletes nothing
 *   npm run db:reset-keep-admin -- --confirm    asks you to type the project name, then deletes
 *
 * THIS CANNOT BE UNDONE. Take a backup first: npm run db:backup
 *
 * The database part is one transaction: any problem = nothing deleted. The images (Supabase
 * Storage) are removed after it; if that fails, run the script again.
 * Uses DATABASE_URL, SUPABASE_URL and SUPABASE_SECRET_KEY from apps/api/.env.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const readline = require('readline/promises');
const { Client } = require('pg');
const { createClient } = require('@supabase/supabase-js');

const KEEP = ['_prisma_migrations', 'platform_admins', 'platform_settings'];
const BUCKETS = ['vendors', 'avatars'];
const confirm = process.argv.includes('--confirm');

const KEPT_LOGINS = 'SELECT auth_user_id FROM platform_admins WHERE auth_user_id IS NOT NULL';

/** Every file path in a bucket (Storage lists one folder level at a time). */
async function listAll(storage, bucket, prefix = '') {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw new Error(`${bucket}/${prefix}: ${error.message}`);
    for (const item of data) {
      const full = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) files.push(...(await listAll(storage, bucket, full))); // a folder
      else files.push(full);
    }
    if (data.length < 1000) return files;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set in apps/api/.env');
  // a session connection (5432), not the transaction pooler
  const url = new URL(process.env.DATABASE_URL.replace('.pooler.supabase.com:6543/', '.pooler.supabase.com:5432/'));
  const isCloud = /\.supabase\.(com|co)$/.test(url.hostname);
  const project = isCloud ? decodeURIComponent(url.username).split('.')[1] || url.hostname.split('.')[1] : url.pathname.slice(1);

  // Files are touched only when they belong to the same project as the database.
  let storage = null;
  if (isCloud) {
    const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) throw new Error('SUPABASE_URL / SUPABASE_SECRET_KEY are not set in apps/api/.env');
    if (new URL(SUPABASE_URL).hostname.split('.')[0] !== project) throw new Error('DATABASE_URL and SUPABASE_URL are different projects. Stopped.');
    storage = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } }).storage;
  }

  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    const rows = async (sql, params) => (await db.query(sql, params)).rows;
    const count = async (sql) => Number((await rows(sql))[0].n);

    const admins = await rows(
      `SELECT p.name, p.email FROM platform_admins p JOIN auth.users a ON a.id = p.auth_user_id WHERE p.status = 'active'`,
    );
    if (!admins.length) throw new Error('No active platform admin with a sign-in account: you would be locked out. Stopped.');

    const tables = (
      await rows(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> ALL($1) ORDER BY 1`, [KEEP])
    ).map((r) => r.tablename);

    console.log(`\nDatabase: ${project} (${isCloud ? 'Supabase cloud, LIVE data' : 'local'})`);
    console.log('\nMerchants that will be deleted:');
    for (const v of await rows('SELECT name, plan_status FROM vendors ORDER BY created_at')) console.log(`  - ${v.name} (${v.plan_status})`);
    console.log('\nRows that will be deleted:');
    for (const t of tables) {
      const n = await count(`SELECT count(*) n FROM public."${t}"`);
      if (n) console.log(`  ${t.padEnd(30)} ${n}`);
    }
    console.log(`  ${'sign-in accounts'.padEnd(30)} ${await count(`SELECT count(*) n FROM auth.users WHERE id NOT IN (${KEPT_LOGINS})`)}`);
    if (storage) {
      for (const b of BUCKETS) console.log(`  ${`images (${b})`.padEnd(30)} ${(await listAll(storage, b)).length}`);
    }
    console.log('\nKept:');
    for (const a of admins) console.log(`  - admin ${a.name} <${a.email}> (same password and 2FA)`);
    console.log('  - platform settings (Launch Partner spots)');

    if (!confirm) {
      console.log('\nDry run: nothing was deleted. To delete: npm run db:reset-keep-admin -- --confirm\n');
      return;
    }

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const typed = await rl.question(`\nThis cannot be undone. Type  ${project}  to delete all of the above: `);
    rl.close();
    if (typed.trim() !== project) {
      console.log('Not confirmed. Nothing was deleted.');
      return;
    }

    await db.query('BEGIN');
    try {
      await db.query(`SET LOCAL lock_timeout = '15s'`);
      // No CASCADE on purpose: if a kept table ever points at one of these, this fails instead of emptying it.
      await db.query(`TRUNCATE ${tables.map((t) => `public."${t}"`).join(', ')}`);
      await db.query(`DELETE FROM auth.users WHERE id NOT IN (${KEPT_LOGINS})`);
      const left = await count(
        `SELECT count(*) n FROM platform_admins p JOIN auth.users a ON a.id = p.auth_user_id WHERE p.status = 'active'`,
      );
      if (left !== admins.length) throw new Error('the admin accounts changed');
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw new Error(`${e.message}. Nothing was deleted.`);
    }
    console.log('Database: done.');

    if (storage) {
      for (const b of BUCKETS) {
        const files = await listAll(storage, b);
        for (let i = 0; i < files.length; i += 100) {
          const { error } = await storage.from(b).remove(files.slice(i, i + 100));
          if (error) throw new Error(`the database is reset, but images in "${b}" were not all removed (${error.message}). Run this again`);
        }
        console.log(`Images (${b}): ${files.length} removed.`);
      }
    }
    console.log('Fresh start ready. Sign in at the admin dashboard with the same account.\n');
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  process.exit(1);
});
