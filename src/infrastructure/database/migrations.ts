import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';

export async function runMigrations(pool: Pool, directory = resolve('migrations')) {
  const filenames = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  for (const name of filenames) {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name)) throw new Error(`Invalid migration name: ${name}`);
  }
  const versions = filenames.map((name) => name.slice(0, 4));
  if (new Set(versions).size !== versions.length) throw new Error('Duplicate migration version');
  const migrations = await Promise.all(filenames.map(async (name) => {
    const sql = await readFile(resolve(directory, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Transaction-scoped lock serializes concurrent migration processes on this database.
    await client.query('SELECT pg_advisory_xact_lock($1)', [170017]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const applied = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations ORDER BY version',
    );
    const known = new Map(migrations.map((migration) => [migration.name, migration]));
    for (const row of applied.rows) {
      if (known.get(row.version)?.checksum !== row.checksum) {
        throw new Error(`Missing or modified applied migration: ${row.version}`);
      }
    }
    const completed = new Set(applied.rows.map((row) => row.version));
    const latest = applied.rows.at(-1)?.version;
    const executed: string[] = [];
    for (const migration of migrations) {
      if (completed.has(migration.name)) continue;
      if (latest && migration.name < latest) throw new Error(`Out-of-order migration: ${migration.name}`);
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
        migration.name, migration.checksum,
      ]);
      executed.push(migration.name);
    }
    await client.query('COMMIT');
    return executed;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
