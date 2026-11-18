DO $$
DECLARE role_name TEXT; function_record RECORD; table_record RECORD;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['wallet_ledger_owner', 'wallet_ledger_api', 'wallet_ledger_worker'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', role_name);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name AND
      (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Unsafe preexisting role: %', role_name;
    END IF;
  END LOOP;
  IF pg_has_role('wallet_ledger_api', 'wallet_ledger_owner', 'MEMBER') OR
     pg_has_role('wallet_ledger_worker', 'wallet_ledger_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Runtime roles must not inherit the financial owner';
  END IF;
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  GRANT USAGE, CREATE ON SCHEMA public TO wallet_ledger_owner;
  GRANT USAGE ON SCHEMA public TO wallet_ledger_api, wallet_ledger_worker;
  FOR table_record IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO wallet_ledger_owner', table_record.tablename);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, wallet_ledger_api, wallet_ledger_worker', table_record.tablename);
  END LOOP;
  FOR function_record IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prorettype = 'trigger'::regtype LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO wallet_ledger_owner', function_record.signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, wallet_ledger_api, wallet_ledger_worker', function_record.signature);
  END LOOP;
END;
$$;

GRANT SELECT ON public.users, public.accounts, public.idempotency_keys, public.transfers,
  public.ledger_entries, public.transfer_status_events, public.fraud_rules, public.transfer_risk_flags TO wallet_ledger_api;
GRANT INSERT (email, display_name, role, status) ON public.users TO wallet_ledger_api;
GRANT INSERT (owner_user_id, kind, system_code, name, currency, normal_side) ON public.accounts TO wallet_ledger_api;
GRANT UPDATE (name, status) ON public.accounts TO wallet_ledger_api;
GRANT INSERT (user_id, key, request_hash, method, path) ON public.idempotency_keys TO wallet_ledger_api;
GRANT UPDATE (status, response_status_code, response_body, response_content_type) ON public.idempotency_keys TO wallet_ledger_api;
GRANT INSERT (requested_by_user_id, idempotency_key_id, source_account_id, destination_account_id,
  amount_paise, currency, kind, reversal_of_transfer_id, description, actor_user_id, actor_kind) ON public.transfers TO wallet_ledger_api;
GRANT UPDATE (status, actor_user_id, actor_kind, action, reason) ON public.transfers TO wallet_ledger_api;
GRANT INSERT (transfer_id, account_id, direction, amount_paise) ON public.ledger_entries TO wallet_ledger_api;
GRANT INSERT (code, version, rule_type, threshold_paise, threshold_count, window_second, action, created_by_user_id) ON public.fraud_rules TO wallet_ledger_api;
GRANT UPDATE (enabled) ON public.fraud_rules TO wallet_ledger_api;
GRANT INSERT (transfer_id, fraud_rule_id, evaluation_number, action, evidence) ON public.transfer_risk_flags TO wallet_ledger_api;

GRANT SELECT ON public.accounts, public.transfers, public.ledger_entries, public.job_locks,
  public.reconciliation_reports, public.reconciliation_issues TO wallet_ledger_worker;
GRANT UPDATE (last_run_at) ON public.job_locks TO wallet_ledger_worker;
GRANT INSERT (job_lock_id, report_date, status, snapshot_at, entry_count, account_count, issue_count,
  total_debit_paise, total_credit_paise, completed_at, error_code) ON public.reconciliation_reports TO wallet_ledger_worker;
GRANT UPDATE (status, snapshot_at, entry_count, account_count, issue_count, total_debit_paise,
  total_credit_paise, completed_at, error_code) ON public.reconciliation_reports TO wallet_ledger_worker;
GRANT INSERT (reconciliation_report_id, account_id, transfer_id, issue_type, expected_paise, actual_paise, detail)
  ON public.reconciliation_issues TO wallet_ledger_worker;
