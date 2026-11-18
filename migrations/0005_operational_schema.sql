CREATE TABLE public.fraud_rules (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL CHECK (length(btrim(code)) > 0),
  version INTEGER NOT NULL CHECK (version > 0),
  rule_type TEXT NOT NULL CHECK (rule_type IN ('amount_threshold', 'transfer_velocity')),
  threshold_paise BIGINT CHECK (threshold_paise > 0),
  threshold_count INTEGER CHECK (threshold_count > 0),
  window_second INTEGER CHECK (window_second > 0),
  action TEXT NOT NULL CHECK (action IN ('hold', 'reject')),
  enabled BOOLEAN NOT NULL DEFAULT false,
  created_by_user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (code, version),
  CHECK ((rule_type = 'amount_threshold' AND threshold_paise IS NOT NULL AND threshold_count IS NULL AND window_second IS NULL) OR
    (rule_type = 'transfer_velocity' AND threshold_paise IS NULL AND threshold_count IS NOT NULL AND window_second IS NOT NULL))
);
CREATE UNIQUE INDEX fraud_rules_enabled_code ON public.fraud_rules(code) WHERE enabled;
CREATE TABLE public.transfer_risk_flags (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id BIGINT NOT NULL REFERENCES public.transfers(id) ON DELETE RESTRICT,
  fraud_rule_id BIGINT NOT NULL REFERENCES public.fraud_rules(id) ON DELETE RESTRICT,
  evaluation_number INTEGER NOT NULL CHECK (evaluation_number > 0),
  action TEXT NOT NULL CHECK (action IN ('hold', 'reject')),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (transfer_id, fraud_rule_id, evaluation_number)
);
CREATE TRIGGER a_risk_immutable BEFORE UPDATE OR DELETE ON public.transfer_risk_flags
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_risk_truncate BEFORE TRUNCATE ON public.transfer_risk_flags
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();
CREATE FUNCTION public.guard_fraud_rule() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF ROW(NEW.id, NEW.code, NEW.version, NEW.rule_type, NEW.threshold_paise, NEW.threshold_count, NEW.window_second,
    NEW.action, NEW.created_by_user_id, NEW.created_at) IS DISTINCT FROM
    ROW(OLD.id, OLD.code, OLD.version, OLD.rule_type, OLD.threshold_paise, OLD.threshold_count, OLD.window_second,
    OLD.action, OLD.created_by_user_id, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Create a new fraud rule revision instead';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_rule_revision BEFORE UPDATE ON public.fraud_rules FOR EACH ROW EXECUTE FUNCTION public.guard_fraud_rule();
CREATE TRIGGER a_rule_delete BEFORE DELETE ON public.fraud_rules FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_rule_truncate BEFORE TRUNCATE ON public.fraud_rules FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();

CREATE TABLE public.job_locks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_name TEXT NOT NULL UNIQUE CHECK (length(btrim(job_name)) > 0),
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
-- Operational metadata only, not sample financial data. Future workers hold this
-- row with SELECT ... FOR UPDATE NOWAIT for the entire protected transaction.
INSERT INTO public.job_locks(job_name) VALUES ('nightly_reconciliation');
CREATE TABLE public.reconciliation_reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_lock_id BIGINT NOT NULL REFERENCES public.job_locks(id) ON DELETE RESTRICT,
  report_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  snapshot_at TIMESTAMPTZ,
  entry_count BIGINT CHECK (entry_count >= 0),
  account_count BIGINT CHECK (account_count >= 0),
  issue_count BIGINT CHECK (issue_count >= 0),
  total_debit_paise BIGINT CHECK (total_debit_paise >= 0),
  total_credit_paise BIGINT CHECK (total_credit_paise >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  error_code TEXT,
  CHECK ((status = 'running' AND completed_at IS NULL) OR
    (status = 'completed' AND completed_at IS NOT NULL AND snapshot_at IS NOT NULL AND entry_count IS NOT NULL AND
      account_count IS NOT NULL AND issue_count IS NOT NULL AND total_debit_paise IS NOT NULL AND total_credit_paise IS NOT NULL) OR
    (status = 'failed' AND completed_at IS NOT NULL AND error_code IS NOT NULL))
);
CREATE INDEX reconciliation_reports_job_date ON public.reconciliation_reports(job_lock_id, report_date, id);
CREATE TABLE public.reconciliation_issues (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reconciliation_report_id BIGINT NOT NULL REFERENCES public.reconciliation_reports(id) ON DELETE RESTRICT,
  account_id BIGINT REFERENCES public.accounts(id) ON DELETE RESTRICT,
  transfer_id BIGINT REFERENCES public.transfers(id) ON DELETE RESTRICT,
  issue_type TEXT NOT NULL CHECK (length(btrim(issue_type)) > 0),
  expected_paise BIGINT,
  actual_paise BIGINT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((expected_paise IS NULL) = (actual_paise IS NULL))
);
CREATE INDEX reconciliation_issues_report ON public.reconciliation_issues(reconciliation_report_id, id);
