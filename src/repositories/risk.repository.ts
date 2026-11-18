import type { PoolClient } from 'pg';
export interface HeldTransfer { id: string; source_account_id: string; destination_account_id: string; amount_paise: string; status: string }
export async function riskTransfer(client: PoolClient,id: string,locked = false) {
  return (await client.query<HeldTransfer>(`SELECT id,source_account_id,destination_account_id,amount_paise,status
    FROM public.transfers WHERE id=$1${locked ? ' FOR UPDATE' : ''}`, [id])).rows[0];
}
export async function decideRisk(client: PoolClient,id: string,administrator: string,action: 'release'|'reject'|'release_failed',reason: string) {
  await client.query(`UPDATE public.transfers SET status=CASE WHEN $3='release' THEN 'posted' WHEN $3='reject' THEN 'rejected' ELSE 'held' END,
    actor_user_id=$2,actor_kind='admin',action=$3,reason=$4 WHERE id=$1`,[id,administrator,action,reason]);
}
export async function riskQueue(client: PoolClient,after: string,limit: number) {
  return (await client.query<{ item: unknown }>(`SELECT jsonb_build_object('id',t.id::text,'amountPaise',t.amount_paise::text,
    'sourceAccountId',t.source_account_id::text,'destinationAccountId',t.destination_account_id::text,
    'sourceBalancePaise',a.balance_paise::text,'createdAt',t.created_at,'description',t.description,
    'flags',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id::text,'rule',r.code,'version',r.version,
      'action',f.action,'evidence',f.evidence,'explanationStatus',f.explanation_status,'explanation',f.explanation,
      'label',f.explanation_label) ORDER BY f.id),'[]'::jsonb)
      FROM public.transfer_risk_flags f JOIN public.fraud_rules r ON r.id=f.fraud_rule_id WHERE f.transfer_id=t.id)) AS item
    FROM public.transfers t JOIN public.accounts a ON a.id=t.source_account_id
    WHERE t.status='held' AND t.id>$1 ORDER BY t.id LIMIT $2`,[after,limit])).rows.map((row)=>row.item);
}
