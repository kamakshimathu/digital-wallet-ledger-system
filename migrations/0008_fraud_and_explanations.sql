ALTER TABLE public.fraud_rules ALTER COLUMN created_by_user_id DROP NOT NULL;
ALTER TABLE public.fraud_rules ADD COLUMN threshold_multiplier INTEGER CHECK (threshold_multiplier > 0);
ALTER TABLE public.fraud_rules DROP CONSTRAINT fraud_rules_rule_type_check, DROP CONSTRAINT fraud_rules_action_check, DROP CONSTRAINT fraud_rules_check;
ALTER TABLE public.fraud_rules ADD CHECK (rule_type IN ('amount_threshold','transfer_velocity','amount_spike','new_payee')),
  ADD CHECK ((code<>'velocity' OR (rule_type='transfer_velocity' AND action='hold'))
    AND (code<>'amount_spike' OR (rule_type='amount_spike' AND action='hold'))
    AND (code<>'new_payee_large' OR (rule_type='new_payee' AND action='flag_and_allow'))),
  ADD CHECK (action IN ('hold','reject','flag_and_allow')),
  ADD CHECK (
    (rule_type='amount_threshold' AND threshold_paise IS NOT NULL AND threshold_count IS NULL AND window_second IS NULL AND threshold_multiplier IS NULL) OR
    (rule_type='transfer_velocity' AND threshold_count IS NOT NULL AND window_second IS NOT NULL AND threshold_paise IS NULL AND threshold_multiplier IS NULL) OR
    (rule_type='amount_spike' AND threshold_multiplier IS NOT NULL AND window_second IS NOT NULL AND threshold_paise IS NULL AND threshold_count IS NULL) OR
    (rule_type='new_payee' AND threshold_paise IS NOT NULL AND threshold_count IS NULL AND window_second IS NULL AND threshold_multiplier IS NULL));
CREATE OR REPLACE FUNCTION public.guard_fraud_rule() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW) - 'enabled') IS DISTINCT FROM (to_jsonb(OLD) - 'enabled') THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Create a new fraud rule revision instead';
  END IF;
  RETURN NEW;
END;
$$;
-- System-managed configuration, not a seeded application administrator or financial data.
INSERT INTO public.fraud_rules(code,version,rule_type,threshold_count,window_second,action,enabled)
  VALUES ('velocity',1,'transfer_velocity',5,600,'hold',true);
INSERT INTO public.fraud_rules(code,version,rule_type,threshold_multiplier,window_second,action,enabled)
  VALUES ('amount_spike',1,'amount_spike',5,2592000,'hold',true);
INSERT INTO public.fraud_rules(code,version,rule_type,threshold_paise,action,enabled)
  VALUES ('new_payee_large',1,'new_payee',1000000,'flag_and_allow',true);

ALTER TABLE public.transfer_risk_flags DROP CONSTRAINT transfer_risk_flags_action_check;
ALTER TABLE public.transfer_risk_flags ADD CHECK (action IN ('hold','reject','flag_and_allow')),
  ADD COLUMN explanation TEXT,
  ADD COLUMN explanation_label TEXT CHECK (explanation_label IN ('likely_ok','review','likely_fraud')),
  ADD COLUMN explanation_status TEXT NOT NULL DEFAULT 'pending' CHECK (explanation_status IN ('pending','completed','failed')),
  ADD COLUMN explanation_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (explanation_attempt_count BETWEEN 0 AND 3),
  ADD COLUMN explanation_error_code TEXT,
  ADD COLUMN explained_at TIMESTAMPTZ,
  ADD CHECK ((explanation_status='completed' AND explanation IS NOT NULL AND explanation_label IS NOT NULL AND explained_at IS NOT NULL)
    OR (explanation_status<>'completed' AND explanation IS NULL AND explanation_label IS NULL AND explained_at IS NULL));
DROP TRIGGER a_risk_immutable ON public.transfer_risk_flags;
CREATE FUNCTION public.guard_risk_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Risk evidence is immutable'; END IF;
  IF ROW(NEW.id,NEW.transfer_id,NEW.fraud_rule_id,NEW.evaluation_number,NEW.action,NEW.evidence,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.transfer_id,OLD.fraud_rule_id,OLD.evaluation_number,OLD.action,OLD.evidence,OLD.created_at)
    OR OLD.explanation_status='completed' THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Risk evidence and completed explanations are immutable';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.guard_risk_evidence() OWNER TO wallet_ledger_owner;
REVOKE ALL ON FUNCTION public.guard_risk_evidence() FROM PUBLIC,wallet_ledger_api,wallet_ledger_worker;
CREATE TRIGGER a_risk_immutable BEFORE UPDATE OR DELETE ON public.transfer_risk_flags FOR EACH ROW EXECUTE FUNCTION public.guard_risk_evidence();
GRANT INSERT(threshold_multiplier) ON public.fraud_rules TO wallet_ledger_api;
GRANT SELECT ON public.transfer_risk_flags,public.fraud_rules TO wallet_ledger_worker;
GRANT UPDATE(explanation,explanation_label,explanation_status,explanation_attempt_count,explanation_error_code,explained_at)
  ON public.transfer_risk_flags TO wallet_ledger_worker;
CREATE INDEX transfers_posted_average ON public.transfers(source_account_id,created_at) INCLUDE(amount_paise) WHERE status='posted' AND kind='payment';
CREATE INDEX transfers_posted_payee ON public.transfers(source_account_id,destination_account_id) WHERE status='posted' AND kind='payment';
CREATE INDEX risk_flags_explanation_day ON public.transfer_risk_flags(created_at,id) WHERE explanation_status<>'completed';
