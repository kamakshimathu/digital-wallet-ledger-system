CREATE FUNCTION public.reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = TG_TABLE_NAME || ' is append-only';
END;
$$;

CREATE FUNCTION public.guard_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_paise <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Accounts must start at zero';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.owner_user_id, NEW.kind, NEW.system_code, NEW.currency, NEW.normal_side, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.owner_user_id, OLD.kind, OLD.system_code, OLD.currency, OLD.normal_side, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Account identity and accounting convention are immutable';
  END IF;
  IF NEW.balance_paise IS DISTINCT FROM OLD.balance_paise AND
    NOT (current_user = 'wallet_ledger_owner' AND pg_trigger_depth() = 2) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Only the ledger projection trigger may change balance';
  END IF;
  IF NEW.status = 'closed' AND (NEW.balance_paise <> 0 OR EXISTS (
    SELECT 1 FROM public.transfers WHERE status = 'held' AND
      (source_account_id = NEW.id OR destination_account_id = NEW.id)
  )) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Cannot close a funded account or an account with held requests';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_account_guard BEFORE INSERT OR UPDATE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.guard_account();

CREATE FUNCTION public.guard_idempotency() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'processing' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Idempotency claim must start processing';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'completed' OR ROW(NEW.id, NEW.user_id, NEW.key, NEW.request_hash, NEW.method, NEW.path, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.user_id, OLD.key, OLD.request_hash, OLD.method, OLD.path, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Idempotency identity and completed responses are immutable';
  END IF;
  NEW.updated_at := clock_timestamp();
  IF NEW.status = 'completed' THEN NEW.completed_at := clock_timestamp(); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_idempotency_guard BEFORE INSERT OR UPDATE ON public.idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION public.guard_idempotency();
CREATE TRIGGER a_idempotency_delete BEFORE DELETE ON public.idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_idempotency_truncate BEFORE TRUNCATE ON public.idempotency_keys
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();

CREATE FUNCTION public.validate_idempotency_completion() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.idempotency_keys WHERE id = NEW.id AND status <> 'completed') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'An idempotency claim must save its final HTTP response before commit';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER z_idempotency_complete AFTER INSERT OR UPDATE ON public.idempotency_keys
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_idempotency_completion();

CREATE FUNCTION public.guard_transfer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  original public.transfers%ROWTYPE;
  actor public.users%ROWTYPE;
  source public.accounts%ROWTYPE;
BEGIN
  IF NEW.actor_user_id IS NOT NULL THEN
    SELECT * INTO actor FROM public.users WHERE id = NEW.actor_user_id;
    IF NOT FOUND OR actor.status <> 'active' OR (NEW.actor_kind = 'admin' AND actor.role <> 'admin') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid transition actor';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.event_sequence <> 0 OR NEW.action <> 'create' OR NEW.posted_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transfer must start pending with a creation event';
    END IF;
    IF NEW.actor_user_id IS DISTINCT FROM NEW.requested_by_user_id THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Request actor must be its idempotency principal';
    END IF;
    IF NEW.kind = 'reversal' THEN
      SELECT * INTO original FROM public.transfers WHERE id = NEW.reversal_of_transfer_id FOR NO KEY UPDATE;
      IF NOT FOUND OR original.status <> 'posted' OR original.kind = 'reversal' OR
        ROW(NEW.source_account_id, NEW.destination_account_id, NEW.amount_paise, NEW.currency)
        IS DISTINCT FROM ROW(original.destination_account_id, original.source_account_id, original.amount_paise, original.currency) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Reversal must mirror a posted non-reversal transfer';
      END IF;
    END IF;
    SELECT * INTO source FROM public.accounts WHERE id = NEW.source_account_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Source account does not exist'; END IF;
    IF NEW.actor_kind <> 'admin' AND (source.kind = 'system' OR source.owner_user_id <> NEW.requested_by_user_id) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Source account requires its owner or administrator';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.requested_by_user_id, NEW.idempotency_key_id, NEW.source_account_id, NEW.destination_account_id,
    NEW.amount_paise, NEW.currency, NEW.kind, NEW.reversal_of_transfer_id, NEW.description, NEW.created_at, NEW.posted_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.requested_by_user_id, OLD.idempotency_key_id, OLD.source_account_id, OLD.destination_account_id,
    OLD.amount_paise, OLD.currency, OLD.kind, OLD.reversal_of_transfer_id, OLD.description, OLD.created_at, OLD.posted_at)
    OR NEW.event_sequence <> OLD.event_sequence THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transfer facts and audit sequence are immutable';
  END IF;
  IF NOT (
    (OLD.status = 'pending' AND ((NEW.status = 'posted' AND NEW.action = 'post') OR
      (NEW.status = 'held' AND NEW.action = 'hold') OR (NEW.status = 'rejected' AND NEW.action = 'reject'))) OR
    (OLD.status = 'held' AND NEW.actor_kind = 'admin' AND length(btrim(coalesce(NEW.reason, ''))) > 0 AND
      ((NEW.status = 'posted' AND NEW.action = 'release') OR (NEW.status = 'rejected' AND NEW.action = 'reject') OR
       (NEW.status = 'held' AND NEW.action = 'release_failed')))
  ) THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid transfer state/action transition'; END IF;
  NEW.event_sequence := OLD.event_sequence + 1;
  NEW.updated_at := clock_timestamp();
  IF NEW.status = 'posted' THEN NEW.posted_at := clock_timestamp(); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_transfer_guard BEFORE INSERT OR UPDATE ON public.transfers
  FOR EACH ROW EXECUTE FUNCTION public.guard_transfer();
CREATE TRIGGER a_transfer_delete BEFORE DELETE ON public.transfers FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_transfer_truncate BEFORE TRUNCATE ON public.transfers FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();

CREATE FUNCTION public.record_transfer_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.transfer_status_events
    (transfer_id, sequence_number, from_status, to_status, action, actor_user_id, actor_kind, reason)
  VALUES (NEW.id, NEW.event_sequence, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END,
    NEW.status, NEW.action, NEW.actor_user_id, NEW.actor_kind, NEW.reason);
  RETURN NULL;
END;
$$;
CREATE TRIGGER b_transfer_audit AFTER INSERT OR UPDATE ON public.transfers
  FOR EACH ROW EXECUTE FUNCTION public.record_transfer_event();
CREATE TRIGGER a_event_immutable BEFORE UPDATE OR DELETE ON public.transfer_status_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_event_truncate BEFORE TRUNCATE ON public.transfer_status_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();

CREATE FUNCTION public.guard_ledger_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE parent_status TEXT; account_status TEXT;
BEGIN
  SELECT status INTO parent_status FROM public.transfers WHERE id = NEW.transfer_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Transfer does not exist'; END IF;
  IF parent_status NOT IN ('pending', 'held') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Cannot append entries to a terminal transfer';
  END IF;
  SELECT status INTO account_status FROM public.accounts WHERE id = NEW.account_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Ledger account does not exist'; END IF;
  IF account_status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Cannot post to a closed account';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_ledger_insert_guard BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.guard_ledger_insert();
CREATE TRIGGER a_ledger_immutable BEFORE UPDATE OR DELETE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();
CREATE TRIGGER a_ledger_truncate BEFORE TRUNCATE ON public.ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();

CREATE FUNCTION public.project_ledger_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.accounts SET balance_paise = balance_paise +
    CASE WHEN normal_side = NEW.direction THEN NEW.amount_paise ELSE -NEW.amount_paise END
  WHERE id = NEW.account_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER b_ledger_balance AFTER INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.project_ledger_balance();

CREATE FUNCTION public.validate_transfer_posting() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  transfer_id_value BIGINT;
  parent public.transfers%ROWTYPE;
  entry_count BIGINT;
  debit_total NUMERIC;
  credit_total NUMERIC;
  source_net NUMERIC;
  destination_net NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'transfers' THEN transfer_id_value := NEW.id;
  ELSE transfer_id_value := NEW.transfer_id; END IF;
  SELECT * INTO parent FROM public.transfers WHERE id = transfer_id_value FOR NO KEY UPDATE;
  SELECT count(*), coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'), 0),
    coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'), 0),
    coalesce(sum(CASE WHEN direction = 'debit' THEN amount_paise::numeric ELSE -amount_paise::numeric END)
      FILTER (WHERE account_id = parent.source_account_id), 0),
    coalesce(sum(CASE WHEN direction = 'credit' THEN amount_paise::numeric ELSE -amount_paise::numeric END)
      FILTER (WHERE account_id = parent.destination_account_id), 0)
  INTO entry_count, debit_total, credit_total, source_net, destination_net
  FROM public.ledger_entries WHERE transfer_id = parent.id;
  IF parent.status = 'pending' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Pending transfer cannot commit';
  ELSIF parent.status <> 'posted' THEN
    IF entry_count <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Held and rejected transfers cannot move money';
    END IF;
  ELSIF entry_count < 2 OR debit_total <> credit_total OR source_net <> parent.amount_paise OR destination_net <> parent.amount_paise THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Posted transfer requires at least two balanced entries and matching endpoint net amounts';
  ELSIF parent.kind = 'reversal' AND EXISTS (
    SELECT 1 FROM (
      SELECT account_id, direction, sum(amount_paise) AS total FROM public.ledger_entries
        WHERE transfer_id = parent.id GROUP BY account_id, direction
    ) AS actual FULL JOIN (
      SELECT account_id, CASE direction WHEN 'debit' THEN 'credit' ELSE 'debit' END AS direction, sum(amount_paise) AS total
        FROM public.ledger_entries WHERE transfer_id = parent.reversal_of_transfer_id GROUP BY account_id, direction
    ) AS expected USING (account_id, direction)
    WHERE actual.total IS DISTINCT FROM expected.total
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Reversal must compensate every original ledger leg';
  END IF;
  RETURN NULL;
END;
$$;
-- Parent coverage rejects a posted transfer with zero entries. Entry coverage rejects
-- adding entries without changing status. Both re-read final state, never queued NEW.status.
CREATE CONSTRAINT TRIGGER z_transfer_posting AFTER INSERT OR UPDATE ON public.transfers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_transfer_posting();
CREATE CONSTRAINT TRIGGER z_ledger_posting AFTER INSERT ON public.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_transfer_posting();
