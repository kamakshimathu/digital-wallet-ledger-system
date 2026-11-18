import type { PoolClient } from 'pg';
import { HttpError, jsonResponse, type SavedResponse } from '../domain/http.js';
import { findPrincipal } from '../repositories/transfer.repository.js';
import { findRequest, reserveRequest, saveResponse, tryRequestLock } from '../repositories/payment.repository.js';
import { requestFingerprint } from './payment.service.js';
import type { TransferDatabase } from './transfer.service.js';

/** New non-payment POSTs reuse the same key scope, hashing, savepoint and BYTEA protocol. */
export async function idempotentOperation(database: TransferDatabase, userId: string, key: string, path: string, body: unknown,
  adminOnly: boolean, operation: (client: PoolClient,requestId:string) => Promise<SavedResponse>): Promise<SavedResponse> {
  const client = await database.connect(); let committing = false; let destroy: Error | undefined;
  try {
    await client.query('BEGIN'); await client.query("SET LOCAL lock_timeout='1s'");
    const principal = await findPrincipal(client,userId);
    if (!principal || principal.status !== 'active') throw new HttpError(401,'UNAUTHORIZED','An active user is required');
    if (adminOnly && principal.role !== 'admin') throw new HttpError(403,'FORBIDDEN','Administrator access is required');
    if (!await tryRequestLock(client,userId,key)) throw new HttpError(409,'REQUEST_IN_PROGRESS','Retry the identical request with the same key');
    const hash = requestFingerprint(userId,path,body); const previous = await findRequest(client,userId,key);
    if (previous) {
      if (previous.request_hash !== hash) throw new HttpError(422,'IDEMPOTENCY_MISMATCH','Key was used for another request');
      if (previous.status !== 'completed') throw new HttpError(409,'REQUEST_IN_PROGRESS','Retry with the same key');
      await client.query('ROLLBACK');
      return { status:previous.response_status_code,body:previous.response_body,contentType:previous.response_content_type };
    }
    const id = await reserveRequest(client,userId,key,hash,path);
    await client.query('SAVEPOINT operation'); let result: SavedResponse;
    try { result = await operation(client,id); }
    catch (error) {
      if (!(error instanceof HttpError) || error.status >= 500) throw error;
      await client.query('ROLLBACK TO SAVEPOINT operation');
      result = jsonResponse(error.status,{error:error.message,code:error.code});
    }
    await saveResponse(client,id,result); committing = true; await client.query('COMMIT'); return result;
  } catch (error) {
    if (committing) destroy = new Error('Unknown COMMIT outcome');
    try { await client.query('ROLLBACK'); } catch (failure) { destroy = failure instanceof Error ? failure : new Error('Rollback failed'); }
    if (committing) throw new HttpError(503,'COMMIT_OUTCOME_UNKNOWN','Retry the identical request with the same key');
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === '55P03' || code === '23505') throw new HttpError(409,'REQUEST_BUSY','Retry the identical request with the same key');
    throw error;
  } finally { client.release(destroy); }
}
