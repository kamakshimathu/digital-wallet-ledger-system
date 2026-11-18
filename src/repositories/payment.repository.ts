import type { PoolClient } from 'pg';
import type { SavedResponse } from '../domain/http.js';

export interface RequestRecord {
  id: string; request_hash: string; status: string; response_status_code: number;
  response_body: Buffer; response_content_type: string;
}
export async function tryRequestLock(client: PoolClient, userId: string, key: string) {
  return (await client.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 73003)) AS acquired',
    [`wallet-http-v1:${userId}:${key}`],
  )).rows[0]!.acquired;
}
export async function findRequest(client: PoolClient, userId: string, key: string) {
  return (await client.query<RequestRecord>(
    `SELECT id, request_hash, status, response_status_code, response_body, response_content_type
     FROM public.idempotency_keys WHERE user_id = $1 AND key = $2`, [userId, key],
  )).rows[0];
}
export async function reserveRequest(client: PoolClient, userId: string, key: string, hash: string, path: string) {
  return (await client.query<{ id: string }>(
    `INSERT INTO public.idempotency_keys(user_id, key, request_hash, method, path)
     VALUES ($1, $2, $3, 'POST', $4) RETURNING id`, [userId, key, hash, path],
  )).rows[0]!.id;
}
export async function saveResponse(client: PoolClient, id: string, response: SavedResponse) {
  await client.query(
    `UPDATE public.idempotency_keys SET status = 'completed', response_status_code = $2,
     response_body = $3, response_content_type = $4 WHERE id = $1`,
    [id, response.status, response.body, response.contentType],
  );
}
export async function systemAccount(client: PoolClient, code: string) {
  return (await client.query<{ id: string }>(
    "SELECT id FROM public.accounts WHERE kind = 'system' AND system_code = $1 AND status = 'active'", [code],
  )).rows[0];
}
export async function accountKinds(client: PoolClient, ids: string[]) {
  return (await client.query<{ id: string; kind: string }>(
    'SELECT id, kind FROM public.accounts WHERE id = ANY($1::bigint[])', [ids],
  )).rows;
}
export async function transferDetails(client: PoolClient, id: string, userId: string, administrator: boolean) {
  // One statement gives details, entries and audit events one MVCC snapshot.
  return (await client.query<{ detail: unknown }>(
    `SELECT jsonb_build_object(
       'id', t.id::text, 'status', t.status, 'kind', t.kind, 'currency', t.currency,
       'sourceAccountId', t.source_account_id::text, 'destinationAccountId', t.destination_account_id::text,
       'amountPaise', t.amount_paise::text, 'description', t.description,
       'reversalOfTransferId', t.reversal_of_transfer_id::text,
       'createdAt', t.created_at, 'postedAt', t.posted_at,
       'ledgerEntries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id::text,
         'accountId', e.account_id::text, 'direction', e.direction, 'amountPaise', e.amount_paise::text)
         ORDER BY e.id), '[]'::jsonb) FROM public.ledger_entries e WHERE e.transfer_id = t.id),
       'statusHistory', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', h.id::text,
         'sequenceNumber', h.sequence_number::text, 'fromStatus', h.from_status, 'toStatus', h.to_status,
         'action', h.action, 'actorUserId', h.actor_user_id::text, 'actorKind', h.actor_kind,
         'reason', h.reason, 'createdAt', h.created_at) ORDER BY h.sequence_number), '[]'::jsonb)
         FROM public.transfer_status_events h WHERE h.transfer_id = t.id)) AS detail
     FROM public.transfers t JOIN public.accounts s ON s.id = t.source_account_id
     JOIN public.accounts d ON d.id = t.destination_account_id
     WHERE t.id = $1 AND ($3::boolean OR s.owner_user_id = $2 OR d.owner_user_id = $2)`,
    [id, userId, administrator],
  )).rows[0]?.detail;
}
