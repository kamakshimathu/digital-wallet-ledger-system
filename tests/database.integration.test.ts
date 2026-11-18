import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createPool } from '../src/infrastructure/database/pool.js';
import { runMigrations } from '../src/infrastructure/database/migrations.js';
import { createHealthRepository } from '../src/repositories/health.repository.js';
import { getTestDatabaseUrl } from './database-url.js';

const databaseUrl = getTestDatabaseUrl();

// Set only to a dedicated disposable test database; this test initializes its schema.
it.skipIf(!databaseUrl)('initializes PostgreSQL and serves real readiness', async () => {
  const pool = createPool(databaseUrl!);
  try {
    await Promise.all([runMigrations(pool), runMigrations(pool)]);
    expect(await runMigrations(pool)).toEqual([]);
    const result = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
    expect(result.rows).toContainEqual({ version: '0001_phase_zero.sql' });
    const tables = await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    expect(tables.rows.map((row) => row.tablename).sort()).toEqual([
      'accounts', 'fraud_rules', 'idempotency_keys', 'job_locks', 'ledger_entries',
      'reconciliation_issues', 'reconciliation_reports', 'schema_migrations',
      'transfer_risk_flags', 'transfer_status_events', 'transfers', 'users',
    ]);
    const response = await request(createApp(createHealthRepository(pool))).get('/health/ready');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', database: 'up' });
  } finally {
    await pool.end();
  }
});
