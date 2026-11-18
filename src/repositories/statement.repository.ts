import type { PoolClient } from 'pg';
import type { StatementIntent } from '../infrastructure/llm.js';
export async function resolveCounterparty(client:PoolClient,userId:string,name:string) {
  return (await client.query<{id:string}>(`SELECT DISTINCT u.id FROM public.users u JOIN public.accounts d ON d.owner_user_id=u.id
    JOIN public.transfers t ON t.destination_account_id=d.id JOIN public.accounts s ON s.id=t.source_account_id
    WHERE s.owner_user_id=$1 AND t.status='posted' AND lower(u.display_name)=lower($2) LIMIT 2`,[userId,name])).rows;
}
export async function answerStatement(client:PoolClient,userId:string,intent:StatementIntent,counterpartyId:string|null) {
  const from=intent.from+'T00:00:00.000Z'; const until=new Date(Date.parse(intent.to+'T00:00:00Z')+86400000).toISOString();
  // Every variant has an unconditional authenticated-owner predicate. The model cannot
  // supply identifiers, SQL fragments, account lists or an alternative principal.
  const filter=intent.type==='total_sent'?'s.owner_user_id=$1 AND d.owner_user_id=$4':
    intent.type==='total_received'?'d.owner_user_id=$1':'(s.owner_user_id=$1 OR d.owner_user_id=$1)';
  const order=intent.type==='largest'?'t.amount_paise DESC,t.id':'t.id';
  const sql=`WITH scoped AS MATERIALIZED (
      SELECT t.id,t.amount_paise FROM public.transfers t JOIN public.accounts s ON s.id=t.source_account_id
      JOIN public.accounts d ON d.id=t.destination_account_id WHERE ${filter} AND t.status='posted'
      AND t.created_at >= $2::timestamptz AND t.created_at < $3::timestamptz ORDER BY ${order} LIMIT 1001
    ) SELECT count(*)::text AS count,coalesce(sum(amount_paise),0)::text AS total,
      (array_agg(amount_paise::text ORDER BY amount_paise DESC,id))[1] AS largest,
      coalesce(jsonb_agg(id::text ORDER BY ${intent.type==='largest'?'amount_paise DESC,id':'id'}),'[]'::jsonb) AS transfer_ids FROM scoped`;
  return (await client.query<{count:string;total:string;largest:string|null;transfer_ids:string[]}>(sql,
    intent.type==='total_sent'?[userId,from,until,counterpartyId]:[userId,from,until])).rows[0]!;
}
