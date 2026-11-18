import type {PoolClient} from 'pg';

export async function createUser(client:PoolClient,email:string,displayName:string) {
  return (await client.query<{id:string;email:string;display_name:string}>(
    `INSERT INTO public.users(email,display_name) VALUES ($1,$2) ON CONFLICT(email) DO NOTHING RETURNING id,email,display_name`,[email,displayName])).rows[0];
}
export async function createWallet(client:PoolClient,owner:string,name:string) {
  return (await client.query<{id:string}>(`INSERT INTO public.accounts(owner_user_id,kind,name)
    VALUES ($1,'user_wallet',$2) RETURNING id`,[owner,name])).rows[0]!;
}
export async function accessibleWallet(client:PoolClient,id:string,userId:string) {
  return (await client.query<{id:string;balance_paise:string;currency:string}>(`SELECT a.id,a.balance_paise,a.currency
    FROM public.accounts a JOIN public.users u ON u.id=$2 AND u.status='active'
    WHERE a.id=$1 AND a.kind='user_wallet' AND (a.owner_user_id=$2 OR u.role='admin')`,[id,userId])).rows[0];
}
export const walletStatementSql=`SELECT e.id,e.transfer_id::text AS "transferId",e.direction,e.amount_paise::text AS "amountPaise",
  e.created_at AS "createdAt",t.description,t.kind FROM public.ledger_entries e JOIN public.transfers t ON t.id=e.transfer_id
  WHERE e.account_id=$1 AND EXISTS(SELECT 1 FROM public.accounts a JOIN public.users u ON u.id=$2 AND u.status='active'
    WHERE a.id=e.account_id AND a.kind='user_wallet' AND (a.owner_user_id=$2 OR u.role='admin'))
  ORDER BY e.created_at DESC,e.id DESC LIMIT $3 OFFSET $4`;
export async function walletStatement(client:PoolClient,id:string,userId:string,limit:number,offset:number) {
  return (await client.query(walletStatementSql,[id,userId,limit,offset])).rows;
}
