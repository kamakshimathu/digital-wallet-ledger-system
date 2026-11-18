import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../src/infrastructure/database/pool.js';
import { runMigrations } from '../src/infrastructure/database/migrations.js';
import { getTestDatabaseUrl } from './database-url.js';

const databaseUrl = getTestDatabaseUrl();
let admin: Pool;

async function freshDatabase() {
  const name = `wallet_migration_${randomUUID().replaceAll('-', '')}`;
  if (!/^wallet_migration_[a-f0-9]+$/.test(name)) throw new Error('Unsafe test database name');
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return createPool(url.toString());
}
async function withDirectory(test: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'wallet-ledger-migrations-'));
  if (dirname(resolve(directory)) !== resolve(tmpdir())) throw new Error('Unexpected temporary directory');
  try { await test(directory); }
  finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(!databaseUrl)('migration compatibility and rollback', () => {
  beforeAll(async () => {
    admin = createPool(databaseUrl!);
    // Establish cluster roles once under the main database's migration lock.
    await runMigrations(admin);
  });
  afterAll(async () => { await admin?.end(); });

  it('upgrades Phase 0 metadata, preserves its checksum, serializes runners, and reruns cleanly', async () => {
    const database = await freshDatabase();
    try {
      const checksum = createHash('sha256').update(await readFile('migrations/0001_phase_zero.sql', 'utf8')).digest('hex');
      await database.query(`CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await database.query('INSERT INTO schema_migrations(version, checksum) VALUES ($1, $2)', ['0001_phase_zero.sql', checksum]);
      const executions = await Promise.all([runMigrations(database), runMigrations(database)]);
      expect(executions.flat()).toHaveLength(7);
      expect(await runMigrations(database)).toEqual([]);
      const baseline = await database.query('SELECT id, version, checksum FROM schema_migrations WHERE version = $1', ['0001_phase_zero.sql']);
      expect(baseline.rows[0]).toMatchObject({ id: '1', checksum });
      await withDirectory(async (directory) => {
        await writeFile(join(directory, '0001_phase_zero.sql'), 'SELECT 2;');
        await expect(runMigrations(database, directory)).rejects.toThrow('Missing or modified applied migration: 0001_phase_zero.sql');
      });
      expect((await database.query('SELECT checksum FROM schema_migrations WHERE version = $1', ['0001_phase_zero.sql'])).rows[0].checksum).toBe(checksum);
    } finally { await database.end(); }
  });

  it('rolls back schema and migration metadata when a later migration fails', async () => {
    const database = await freshDatabase();
    try {
      await withDirectory(async (directory) => {
        await writeFile(join(directory, '0001_probe.sql'), 'CREATE TABLE rollback_probe(id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY);');
        await writeFile(join(directory, '0002_failure.sql'), 'SELECT 1 / 0;');
        await expect(runMigrations(database, directory)).rejects.toMatchObject({ code: '22012' });
      });
      const result = await database.query("SELECT to_regclass('public.rollback_probe') AS probe, to_regclass('public.schema_migrations') AS metadata");
      expect(result.rows[0]).toEqual({ probe: null, metadata: null });
    } finally { await database.end(); }
  });
});
