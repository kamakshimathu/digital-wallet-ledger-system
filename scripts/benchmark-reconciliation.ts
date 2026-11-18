import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { isolatedReconciliationFixture } from '../tests/support/reconciliation-fixtures.js';
import { reconciliationQueries } from '../src/repositories/reconciliation.queries.js';

const started = performance.now();
console.log('Creating a fresh isolated benchmark database: 500,000 transfers / 1,000,000 ledger entries');
const fixture = await isolatedReconciliationFixture(500000, 'benchmark');
const fixtureSetupMs = performance.now() - started;
const client = await fixture.admin.connect();
try {
  await client.query("SET statement_timeout = '120s'");
  for (const table of ['accounts', 'transfers', 'ledger_entries']) {
    // Names are static, never external input. VACUUM runs outside the snapshot transaction.
    await client.query(`VACUUM (ANALYZE) public.${table}`);
  }
  const metadata = (await client.query(`SELECT version() AS version, current_setting('work_mem') AS work_mem,
    current_setting('shared_buffers') AS shared_buffers,current_setting('max_parallel_workers_per_gather') AS parallel_workers,
    (SELECT count(*)::text FROM public.transfers) AS transfer_count,
    (SELECT count(*)::text FROM public.ledger_entries) AS entry_count,
    pg_database_size(current_database())::text AS database_size_bytes`)).rows[0] as Record<string, string>;
  if (metadata.entry_count !== '1000000') throw new Error('Benchmark fixture does not contain one million entries');
  const indexes = (await client.query("SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename,indexname", [['accounts', 'transfers', 'ledger_entries']])).rows;
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  const snapshot = new Date().toISOString();
  const results: Record<string, unknown> = {};
  for (const [name, query] of Object.entries(reconciliationQueries)) {
    const plan = (await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.sql}`, query.parameters(snapshot))).rows[0] as { 'QUERY PLAN': { 'Execution Time': number; Plan: Record<string, unknown> }[] };
    results[name] = { sql: query.sql, parameters: query.parameters(snapshot), plan: plan['QUERY PLAN'] };
    console.log(`${name}: ${plan['QUERY PLAN'][0]!['Execution Time']} ms; root rows ${plan['QUERY PLAN'][0]!.Plan['Actual Rows']}`);
    if (name !== 'global' && plan['QUERY PLAN'][0]!.Plan['Actual Rows'] !== 0) throw new Error(`Unexpected ${name} benchmark violations`);
  }
  const global = (await client.query(reconciliationQueries.global.sql, reconciliationQueries.global.parameters(snapshot))).rows[0] as { debit: string; credit: string };
  if (global.debit !== global.credit) throw new Error('Benchmark fixture is unbalanced');
  await client.query('COMMIT');
  await writeFile('docs/evidence/reconciliation-benchmark.json', JSON.stringify({ databaseName: fixture.databaseName, fixtureSetupMs, metadata, indexes, totals: global, results }, null, 2) + '\n');
  console.log('Saved actual plans to docs/evidence/reconciliation-benchmark.json');
} finally {
  await client.query('ROLLBACK').catch(() => {}); client.release(); await fixture.close();
}
