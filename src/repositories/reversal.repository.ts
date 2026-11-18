import type {PoolClient} from 'pg';
import type {LedgerLeg} from '../domain/transfer.js';
export interface OriginalTransfer {id:string;status:string;kind:string;source_account_id:string;destination_account_id:string;amount_paise:string}
export async function originalTransfer(client:PoolClient,id:string,lock=false) {
  return (await client.query<OriginalTransfer>(`SELECT id,status,kind,source_account_id,destination_account_id,amount_paise
    FROM public.transfers WHERE id=$1${lock?' FOR UPDATE':''}`,[id])).rows[0];
}
export async function effectiveReversal(client:PoolClient,id:string) {
  return (await client.query('SELECT id FROM public.transfers WHERE reversal_of_transfer_id=$1 AND status=ANY($2::text[])',[id,['pending','held','posted']])).rows[0];
}
export async function inverseLegs(client:PoolClient,id:string):Promise<LedgerLeg[]> {
  return (await client.query<LedgerLeg>(`SELECT account_id::text AS "accountId",CASE direction WHEN 'debit' THEN 'credit' ELSE 'debit' END AS direction,
    amount_paise::text AS "amountPaise" FROM public.ledger_entries WHERE transfer_id=$1 ORDER BY id`,[id])).rows;
}
export async function insertReversal(client:PoolClient,original:OriginalTransfer,userId:string,keyId:string,reason:string) {
  return (await client.query<{id:string}>(`INSERT INTO public.transfers(requested_by_user_id,idempotency_key_id,source_account_id,
    destination_account_id,amount_paise,kind,reversal_of_transfer_id,description,actor_user_id,actor_kind)
    VALUES ($1,$2,$3,$4,$5,'reversal',$6,$7,$1,'admin') RETURNING id`,
    [userId,keyId,original.destination_account_id,original.source_account_id,original.amount_paise,original.id,reason])).rows[0]!.id;
}
export async function postReversal(client:PoolClient,id:string,reason:string) {
  await client.query("UPDATE public.transfers SET status='posted',action='post',reason=$2 WHERE id=$1",[id,reason]);
}
