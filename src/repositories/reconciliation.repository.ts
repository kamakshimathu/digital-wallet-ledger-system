import type { PoolClient } from 'pg';

export const reconciliationJob = 'nightly_reconciliation';
export interface Report { id: string; started_at: Date; status: string }
export interface Issue {
  issue_type: string; account_id: string | null; transfer_id: string | null;
  expected_paise: string | null; actual_paise: string | null; detail: Record<string, unknown>;
}
export async function lockReconciliation(client: PoolClient) {
  return (await client.query<{ id: string; last_run_at: Date | null }>(
    'SELECT id,last_run_at FROM public.job_locks WHERE job_name = $1 FOR UPDATE NOWAIT', [reconciliationJob],
  )).rows[0];
}
export async function pendingReport(client: PoolClient, jobId: string) {
  return (await client.query<Report>(
    "SELECT id, started_at, status FROM public.reconciliation_reports WHERE job_lock_id = $1 AND status = 'running' ORDER BY id LIMIT 1", [jobId],
  )).rows[0];
}
export async function insertReport(client: PoolClient, jobId: string) {
  return (await client.query<Report>(
    "INSERT INTO public.reconciliation_reports(job_lock_id,report_date) VALUES ($1,(clock_timestamp() AT TIME ZONE 'UTC')::date) RETURNING id,started_at,status", [jobId],
  )).rows[0]!;
}
export async function readReport(client: PoolClient, id: string) {
  return (await client.query<{ report: Record<string, unknown> }>(
    `SELECT jsonb_build_object('id',r.id::text,'jobLockId',r.job_lock_id::text,'reportDate',r.report_date,
       'status',r.status,'startedAt',r.started_at,'completedAt',r.completed_at,'snapshotAt',r.snapshot_at,
       'entryCount',r.entry_count::text,'accountCount',r.account_count::text,'issueCount',r.issue_count::text,
       'totalDebitPaise',r.total_debit_paise::text,'totalCreditPaise',r.total_credit_paise::text,
       'errorCode',r.error_code,'checkSummary',r.check_summary,
       'issues',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id::text,'checkType',i.issue_type,
         'accountId',i.account_id::text,'transferId',i.transfer_id::text,'expectedPaise',i.expected_paise::text,
         'actualPaise',i.actual_paise::text,'detail',i.detail) ORDER BY i.id),'[]'::jsonb)
         FROM public.reconciliation_issues i WHERE i.reconciliation_report_id = r.id)) AS report
     FROM public.reconciliation_reports r WHERE r.id = $1`, [id],
  )).rows[0]?.report;
}
export async function persistIssue(client: PoolClient, reportId: string, issue: Issue) {
  await client.query(
    `INSERT INTO public.reconciliation_issues(reconciliation_report_id,issue_type,account_id,transfer_id,expected_paise,actual_paise,detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [reportId, issue.issue_type, issue.account_id, issue.transfer_id, issue.expected_paise, issue.actual_paise, issue.detail],
  );
}
