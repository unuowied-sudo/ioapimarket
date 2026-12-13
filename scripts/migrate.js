import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dryRun = process.argv.includes('--dry-run');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required. No database changes were made.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5000,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined
});
const checksum = value => createHash('sha256').update(value, 'utf8').digest('hex');

try {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['ioapimarket:schema-migrations']);
    const state = await client.query(`
      SELECT to_regclass('public.admin_users') AS admin_users,
             to_regclass('public.schema_migrations') AS schema_migrations
    `);
    const hasBase = Boolean(state.rows[0].admin_users);
    const hasLedger = Boolean(state.rows[0].schema_migrations);
    if (hasBase && !hasLedger) {
      throw new Error('Existing database has no schema_migrations ledger. Refusing to guess which historical migrations were applied. Baseline it manually after a verified backup and migration inventory.');
    }
    if (!hasBase && hasLedger) {
      throw new Error('Migration ledger exists but the base schema is missing. Restore/repair the database before continuing.');
    }

    const migrationDir = path.join(root, 'sql', 'migrations');
    const names = (await readdir(migrationDir))
      .filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
      .sort();
    const migrations = await Promise.all(names.map(async name => {
      const sql = await readFile(path.join(migrationDir, name), 'utf8');
      return { version: name.slice(0, 3), name, sql, checksum: checksum(sql) };
    }));
    for (let i = 1; i < migrations.length; i++) {
      if (Number(migrations[i].version) !== Number(migrations[i - 1].version) + 1) {
        throw new Error('Migration sequence has a gap between ' + migrations[i - 1].name + ' and ' + migrations[i].name);
      }
    }

    if (!hasBase) {
      const schema = await readFile(path.join(root, 'sql', 'schema.sql'), 'utf8');
      if (dryRun) console.log('PENDING baseline: sql/schema.sql');
      else {
        await client.query('BEGIN');
        try {
          await client.query(schema);
          await client.query(`CREATE TABLE public.schema_migrations (
            version char(3) PRIMARY KEY,
            name text NOT NULL,
            checksum char(64) NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now()
          )`);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
    }

    if (hasLedger || (!hasBase && !dryRun)) {
      await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version char(3) PRIMARY KEY,
        name text NOT NULL,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    }

    const applied = hasLedger ? (await client.query('SELECT version,name,checksum FROM public.schema_migrations ORDER BY version')).rows : [];
    const byVersion = new Map(applied.map(row => [row.version.trim(), row]));
    for (const migration of migrations) {
      const existing = byVersion.get(migration.version);
      if (existing) {
        const storedChecksum = existing.checksum.trim();
        const legacy028 = migration.version === '028'
          && migration.name === '028_buyer_usage_reconciliation_indexes.sql'
          && storedChecksum === 'd7a48984517c9a2d8e946a3b7914d0f182b4ca786d8a60f1d8302a730d58a3df'
          && migration.checksum === 'b3bfe4918e67ea3365034f7866479548482e8eec3c9259296161d5b46a7b96ac';
        if (existing.name !== migration.name || (storedChecksum !== migration.checksum && !legacy028)) {
          throw new Error('Applied migration was modified: ' + migration.name + '. Stored name=' + existing.name + '; repository name=' + migration.name + '; stored checksum=' + storedChecksum + '; repository checksum=' + migration.checksum + '. Restore the original file and add a new forward migration.');
        }
        if (legacy028) {
          console.warn('LEGACY COMPATIBILITY: preserving the previously applied 028 migration checksum; buyer usage indexes are reconciled by migration 032.');
        } else {
          console.log('APPLIED ' + migration.name);
        }
        continue;
      }
      console.log((dryRun ? 'PENDING ' : 'APPLYING ') + migration.name);
      if (!dryRun) {
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO public.schema_migrations(version,name,checksum) VALUES($1,$2,$3)',
            [migration.version, migration.name, migration.checksum]
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new Error('Migration failed (' + migration.name + '): ' + error.message, { cause: error });
        }
      }
    }
    console.log(dryRun ? 'Dry run complete; no migrations were applied.' : 'Migration run complete.');
  } finally {
    try { await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['ioapimarket:schema-migrations']); } catch {}
    client.release();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
