import type { PoolClient } from 'pg';
export interface FraudRule { id: string; code: string; version: number; action: 'hold' | 'flag_and_allow'; threshold_count: number | null; window_second: number | null; threshold_multiplier: number | null; threshold_paise: string | null }
export const fraudSql = {
  velocity: `SELECT count(*)::text AS prior_count FROM public.transfers WHERE source_account_id=$1
    AND kind='payment' AND status IN ('posted','held','rejected') AND created_at >= $2::timestamptz - make_interval(secs=>$3::integer) AND created_at < $2`,
  spike: `SELECT count(*)::text AS sample_count,coalesce(sum(amount_paise),0)::text AS total_paise FROM public.transfers
    WHERE source_account_id=$1 AND status='posted' AND kind='payment'
    AND created_at >= $2::timestamptz - make_interval(secs=>$3::integer) AND created_at < $2`,
  payee: `SELECT EXISTS(SELECT 1 FROM public.transfers WHERE source_account_id=$1 AND status='posted' AND kind='payment'
    AND destination_account_id IN (SELECT id FROM public.accounts WHERE owner_user_id=$2)) AS known`,
};
export async function activeFraudRules(client: PoolClient) {
  return (await client.query<FraudRule>(`SELECT id,code,version,action,threshold_count,window_second,threshold_multiplier,threshold_paise
    FROM public.fraud_rules WHERE enabled AND code=ANY($1::text[]) ORDER BY code`, [['velocity','amount_spike','new_payee_large']])).rows;
}
export async function storeRiskFlag(client: PoolClient, transferId: string, rule: FraudRule, evidence: Record<string, unknown>) {
  await client.query(`INSERT INTO public.transfer_risk_flags(transfer_id,fraud_rule_id,evaluation_number,action,evidence)
    VALUES ($1,$2,1,$3,$4)`, [transferId,rule.id,rule.action,evidence]);
}
