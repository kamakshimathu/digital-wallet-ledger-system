import type { PoolClient } from 'pg';
import { MAX_BIGINT, MIN_BIGINT } from '../domain/transfer.js';
import { reconciliationQueries } from '../repositories/reconciliation.queries.js';
import { insertReport, lockReconciliation, pendingReport, persistIssue, type Issue, type Report } from '../repositories/reconciliation.repository.js';
import type { TransferDatabase } from './transfer.service.js';

type Outcome = { status: 'completed' | 'failed'; reportId: string } | { status: 'busy' | 'idle' };
function sqlstate(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'RECONCILIATION_FAILED';
}
async function cleanup(client: PoolClient, error?: Error) {
  let destroy = error;
  try { await client.query('ROLLBACK'); } catch (failure) { destroy = failure instanceof Error ? failure : new Error('Rollback failed'); }
  client.release(destroy);
}
function fits(value: string) { return BigInt(value) >= MIN_BIGINT && BigInt(value) <= MAX_BIGINT; }

export function createReconciliationService(database: TransferDatabase) {
  return {
    async run(queuedOnly = false, scheduledDay?: string): Promise<Outcome> {
      const client = await database.connect();
      let jobId: string | undefined;
      let report: Report | undefined;
      let lockAcquired = false;
      let committing = false;
      const startedAt = new Date();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await client.query("SET LOCAL statement_timeout = '120s'");
        await client.query("SET LOCAL transaction_timeout = '120s'");
        const job = await lockReconciliation(client);
        if (!job) throw new Error('Reconciliation job lock is not provisioned');
        jobId = job.id; lockAcquired = true;
        report = await pendingReport(client, jobId);
        if (!report && queuedOnly) { await cleanup(client); return { status: 'idle' }; }
        if (!report && scheduledDay && job.last_run_at && job.last_run_at.toISOString().slice(0, 10) >= scheduledDay) {
          await cleanup(client); return { status: 'idle' };
        }
        report ??= await insertReport(client, jobId);
        const snapshot = (await client.query<{ at: Date; snapshot: string }>(
          'SELECT clock_timestamp() AS at, pg_current_snapshot()::text AS snapshot',
        )).rows[0]!;
        const at = snapshot.at.toISOString();
        const global = (await client.query<{ entry_count: string; account_count: string; transfer_count: string; debit: string; credit: string }>(
          reconciliationQueries.global.sql, reconciliationQueries.global.parameters(at),
        )).rows[0]!;
        if (!fits(global.debit) || !fits(global.credit)) throw Object.assign(new Error('Report totals exceed existing BIGINT schema'), { code: 'REPORT_TOTAL_OVERFLOW' });
        const issues: Issue[] = [];
        const checkCounts: Record<string, number> = { global: 0 };
        if (global.debit !== global.credit) {
          issues.push({ issue_type: 'global_balance', account_id: null, transfer_id: null,
            expected_paise: global.debit, actual_paise: global.credit, detail: { meaning: 'expected debit total equals actual credit total' } });
          checkCounts.global = 1;
        }
        for (const name of ['transfer', 'balance', 'overdraft', 'orphan'] as const) {
          const query = reconciliationQueries[name];
          const rows = (await client.query<Issue>(query.sql, query.parameters(at))).rows;
          checkCounts[name] = rows.length;
          issues.push(...rows);
        }
        // A corrupt reference must remain diagnostic text, not create a new invalid FK.
        const referencedTransfers = [...new Set(issues.flatMap((issue) => issue.transfer_id ? [issue.transfer_id] : []))];
        const validTransfers = new Set((await client.query<{ id: string }>(
          'SELECT id FROM public.transfers WHERE id = ANY($1::bigint[])', [referencedTransfers],
        )).rows.map((row) => row.id));
        for (const issue of issues) {
          if (issue.transfer_id && !validTransfers.has(issue.transfer_id)) {
            issue.detail.missingTransferId = issue.transfer_id; issue.transfer_id = null;
          }
          if (issue.expected_paise !== null && (!fits(issue.expected_paise) || !fits(issue.actual_paise!))) {
            issue.detail.exactExpectedPaise = issue.expected_paise; issue.detail.exactActualPaise = issue.actual_paise;
            issue.expected_paise = null; issue.actual_paise = null;
          }
          await persistIssue(client, report.id, issue);
        }
        const summary = { checkCounts, transferCount: global.transfer_count, snapshot: snapshot.snapshot,
          affectedAccountCount: new Set(issues.flatMap((issue) => issue.account_id ? [issue.account_id] : [])).size,
          affectedTransferCount: new Set(issues.flatMap((issue) => issue.transfer_id ? [issue.transfer_id] : [])).size,
          issueSemantics: 'raw invariant violations; causal incidents cannot be inferred from a snapshot' };
        await client.query(`UPDATE public.reconciliation_reports SET status='completed',snapshot_at=$2,
          entry_count=$3,account_count=$4,issue_count=$5,total_debit_paise=$6,total_credit_paise=$7,
          check_summary=$8,completed_at=clock_timestamp() WHERE id=$1`,
        [report.id, snapshot.at, global.entry_count, global.account_count, issues.length, global.debit, global.credit, summary]);
        await client.query('UPDATE public.job_locks SET last_run_at = $2 WHERE id = $1', [jobId, snapshot.at]);
        committing = true;
        await client.query('COMMIT');
        client.release();
        return { status: 'completed', reportId: report.id };
      } catch (error) {
        await cleanup(client, committing ? new Error('Unknown report COMMIT outcome') : undefined);
        if (!lockAcquired && ['55P03', '40001'].includes(sqlstate(error))) return { status: 'busy' };
        if (committing) throw error; // Do not overwrite a possibly committed completed report.
        if (!jobId) throw error;
        // The check transaction and all its issues have rolled back. Persist only failure
        // facts in a fresh transaction, reacquiring the same lock before touching the report.
        const failureClient = await database.connect();
        try {
          await failureClient.query('BEGIN');
          const job = await lockReconciliation(failureClient);
          if (!job) throw new Error('Missing reconciliation job lock', { cause: error });
          let failed = report && (await failureClient.query<Report>(
            'SELECT id,started_at,status FROM public.reconciliation_reports WHERE id=$1', [report.id],
          )).rows[0];
          if (failed && failed.status !== 'running') throw error;
          if (!failed) {
            failed = (await failureClient.query<Report>(`INSERT INTO public.reconciliation_reports(job_lock_id,report_date,started_at)
              VALUES ($1,($2::timestamptz AT TIME ZONE 'UTC')::date,$2) RETURNING id,started_at,status`, [jobId, startedAt])).rows[0]!;
          }
          await failureClient.query(`UPDATE public.reconciliation_reports SET status='failed',completed_at=clock_timestamp(),
            error_code=$2 WHERE id=$1`, [failed.id, sqlstate(error)]);
          await failureClient.query('COMMIT');
          failureClient.release();
          return { status: 'failed', reportId: failed.id };
        } catch (failure) { await cleanup(failureClient); throw failure; }
      }
    },
  };
}
