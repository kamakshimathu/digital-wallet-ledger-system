import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HttpError, jsonResponse, type SavedResponse } from '../domain/http.js';
import { positiveInteger, TransferError, type TransferInput } from '../domain/transfer.js';
import { findPrincipal } from '../repositories/transfer.repository.js';
import { accountKinds, findRequest, reserveRequest, saveResponse, systemAccount, transferDetails, tryRequestLock } from '../repositories/payment.repository.js';
import { postTransfer, type TransferDatabase } from './transfer.service.js';
import type { FraudEvaluator } from './fraud.service.js';

export type PaymentPath = '/transfers' | '/transfers/topup' | '/transfers/withdraw';
const common = { amountPaise: positiveInteger, description: z.string().max(500).optional() };
const payment = z.object({ ...common, sourceAccountId: positiveInteger, destinationAccountId: positiveInteger }).strict();
const walletOperation = z.object({ ...common, accountId: positiveInteger }).strict();

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
export function requestFingerprint(userId: string, path: string, body: unknown): string {
  return createHash('sha256').update(`wallet-http-v1\n${userId}\nPOST\n${path}\n${canonical(body)}`).digest('hex');
}
export function businessError(error: unknown): HttpError | undefined {
  if (error instanceof HttpError) return error;
  if (!(error instanceof TransferError)) return undefined;
  const status = error.code === 'FORBIDDEN' ? 403 : error.code === 'INVALID_PRINCIPAL' ? 401 :
    error.code === 'ACCOUNT_NOT_FOUND' ? 404 : ['INSUFFICIENT_FUNDS', 'ACCOUNT_CLOSED', 'BALANCE_OVERFLOW'].includes(error.code) ? 409 : 400;
  return new HttpError(status, error.code, error.message);
}

/** Posting component: production bootstrap always supplies its rule evaluator. */
export function createPaymentService(database: TransferDatabase, fraud?: FraudEvaluator) {
  return {
    async post(userId: string, key: string, path: PaymentPath, body: unknown): Promise<SavedResponse> {
      const hash = requestFingerprint(userId, path, body);
      const client = await database.connect();
      let started = false;
      let destroy: Error | undefined;
      let committing = false;
      try {
        started = true;
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query("SET LOCAL lock_timeout = '1s'");
        const principal = await findPrincipal(client, userId);
        if (!principal || principal.status !== 'active') throw new HttpError(401, 'UNAUTHORIZED', 'An active user is required');
        if (!await tryRequestLock(client, userId, key)) throw new HttpError(409, 'REQUEST_IN_PROGRESS', 'Request is running; retry with the same key');
        const existing = await findRequest(client, userId, key);
        if (existing) {
          if (existing.request_hash !== hash) throw new HttpError(422, 'IDEMPOTENCY_MISMATCH', 'Key was used for a different request');
          if (existing.status !== 'completed') throw new HttpError(409, 'REQUEST_IN_PROGRESS', 'Request is running; retry with the same key');
          await client.query('ROLLBACK');
          started = false;
          return { status: existing.response_status_code, body: existing.response_body, contentType: existing.response_content_type };
        }
        // The unique constraint remains the final arbiter if an older/noncooperating
        // writer inserts without the advisory lock. lock_timeout bounds that wait.
        const requestId = await reserveRequest(client, userId, key, hash, path);
        await client.query('SAVEPOINT operation');
        let response: SavedResponse;
        try {
          const parsed = (path === '/transfers' ? payment : walletOperation).safeParse(body);
          if (!parsed.success) throw new HttpError(400, 'INVALID_REQUEST', 'Use the documented fields and positive BIGINT decimal strings');
          let input: TransferInput;
          if ('sourceAccountId' in parsed.data) {
            input = { ...parsed.data, principalUserId: userId, requestId: key };
          } else {
            if (path === '/transfers/topup' && principal.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Top-ups require an administrator confirming settled cash-in');
            const system = await systemAccount(client, path === '/transfers/topup' ? 'cash_in' : 'cash_out');
            if (!system) throw new HttpError(503, 'SYSTEM_ACCOUNT_UNAVAILABLE', 'The required system account is not provisioned');
            input = {
              principalUserId: userId, requestId: key, amountPaise: parsed.data.amountPaise,
              ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
              sourceAccountId: path === '/transfers/topup' ? system.id : parsed.data.accountId,
              destinationAccountId: path === '/transfers/topup' ? parsed.data.accountId : system.id,
            };
          }
          // HTTP payments may debit wallets only; system accounts are resolved by
          // the dedicated operations, never accepted as arbitrary client endpoints.
          const endpoints = await accountKinds(client, path === '/transfers' ? [input.sourceAccountId, input.destinationAccountId] : [(parsed.data as z.infer<typeof walletOperation>).accountId]);
          if (endpoints.some((account) => account.kind !== 'user_wallet')) throw new HttpError(400, 'INVALID_REQUEST', 'The supplied accounts must be user wallets');
          const { receipt } = await postTransfer(client, input, requestId, fraud);
          response = jsonResponse(receipt.status === 'held' ? 202 : 201, receipt);
        } catch (error) {
          const failure = businessError(error);
          if (!failure || failure.status >= 500) throw error;
          await client.query('ROLLBACK TO SAVEPOINT operation');
          response = jsonResponse(failure.status, { error: failure.message, code: failure.code });
        }
        await saveResponse(client, requestId, response);
        committing = true;
        await client.query('COMMIT');
        started = false;
        return response;
      } catch (error) {
        if (committing) destroy = error instanceof Error ? error : new Error('Unknown COMMIT outcome');
        if (started) {
          try { await client.query('ROLLBACK'); }
          catch (failure) { destroy = failure instanceof Error ? failure : new Error('Rollback failed'); }
        }
        if (committing) throw new HttpError(503, 'COMMIT_OUTCOME_UNKNOWN', 'Outcome uncertain; retry the identical request with the same key');
        const sqlstate = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (sqlstate === '55P03' || sqlstate === '23505') throw new HttpError(409, 'REQUEST_BUSY', 'Request conflicted with a writer; retry with the same key');
        throw error;
      } finally { client.release(destroy); }
    },
    async get(userId: string, id: string) {
      if (!positiveInteger.safeParse(id).success) throw new HttpError(400, 'INVALID_REQUEST', 'Expected a positive BIGINT transfer ID');
      const client = await database.connect();
      try {
        const principal = await findPrincipal(client, userId);
        if (!principal || principal.status !== 'active') throw new HttpError(401, 'UNAUTHORIZED', 'An active user is required');
        const detail = await transferDetails(client, id, userId, principal.role === 'admin');
        if (!detail) throw new HttpError(404, 'NOT_FOUND', 'Transfer not found');
        return detail;
      } finally { client.release(); }
    },
  };
}
export type PaymentService = ReturnType<typeof createPaymentService>;
