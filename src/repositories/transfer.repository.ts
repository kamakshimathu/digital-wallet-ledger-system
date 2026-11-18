import type { PoolClient } from 'pg';
import type { LedgerLeg, TransferInput, TransferReceipt } from '../domain/transfer.js';

export interface AccountRow {
  id: string;
  owner_user_id: string | null;
  kind: 'user_wallet' | 'system';
  normal_side: 'debit' | 'credit';
  balance_paise: string;
  status: 'active' | 'closed';
  currency: string;
}

export async function findPrincipal(client: PoolClient, id: string) {
  const result = await client.query<{ id: string; role: 'user' | 'admin'; status: string }>(
    'SELECT id, role, status FROM public.users WHERE id = $1', [id],
  );
  return result.rows[0];
}

export async function lockAccount(client: PoolClient, id: string) {
  const result = await client.query<{ id: string }>('SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE', [id]);
  return result.rows[0];
}

export async function readLockedAccounts(client: PoolClient, ids: string[]) {
  return (await client.query<AccountRow>(
    `SELECT id, owner_user_id, kind, normal_side, balance_paise, status, currency
     FROM public.accounts WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids],
  )).rows;
}

/** Required M1 request metadata only: no claim/replay/conflict-resolution protocol. */
export async function insertInternalRequest(client: PoolClient, input: TransferInput, hash: string) {
  const result = await client.query<{ id: string }>(
    `INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id`,
    [input.principalUserId, input.requestId, hash],
  );
  return result.rows[0]!.id;
}

export async function insertTransfer(client: PoolClient, input: TransferInput, requestId: string, actorKind: 'user' | 'admin') {
  const result = await client.query<{ id: string }>(
    `INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id`,
    [input.principalUserId, requestId, input.sourceAccountId, input.destinationAccountId,
      input.amountPaise, input.description ?? null, actorKind],
  );
  return result.rows[0]!.id;
}

export async function insertLedgerEntry(client: PoolClient, transferId: string, entry: LedgerLeg) {
  await client.query(
    'INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4)',
    [transferId, entry.accountId, entry.direction, entry.amountPaise],
  );
}

export async function markTransferPosted(client: PoolClient, id: string) {
  await client.query("UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1", [id]);
}

export async function completeInternalRequest(client: PoolClient, id: string, receipt: TransferReceipt) {
  await client.query(
    `UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1`,
    [id, Buffer.from(JSON.stringify(receipt), 'utf8')],
  );
}
