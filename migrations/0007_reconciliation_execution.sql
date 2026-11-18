-- Operational metadata and narrowly scoped admission/read permissions only.
ALTER TABLE public.reconciliation_reports ADD COLUMN check_summary JSONB NOT NULL DEFAULT '{}'::jsonb;
GRANT SELECT ON public.job_locks, public.reconciliation_reports, public.reconciliation_issues TO wallet_ledger_api;
-- PostgreSQL requires UPDATE privilege on a column to acquire FOR UPDATE.
GRANT UPDATE (last_run_at) ON public.job_locks TO wallet_ledger_api;
GRANT INSERT (job_lock_id, report_date) ON public.reconciliation_reports TO wallet_ledger_api;
GRANT INSERT (started_at, check_summary) ON public.reconciliation_reports TO wallet_ledger_worker;
GRANT UPDATE (check_summary) ON public.reconciliation_reports TO wallet_ledger_worker;
CREATE INDEX reconciliation_reports_pending ON public.reconciliation_reports(job_lock_id, id) WHERE status = 'running';
