import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { FraudEvaluator } from './fraud.service.js';
import { storeRiskFlag } from '../repositories/fraud.repository.js';
import {
  compareAccountIds, MAX_BIGINT, MIN_BIGINT, planTransfer, TransferError, transferInputSchema,
  type LedgerLeg, type TransferReceipt, type TransferInput,
} from '../domain/transfer.js';
import {
  completeInternalRequest, findPrincipal, insertInternalRequest, insertLedgerEntry, insertTransfer,
  lockAccount, markTransferPosted, readLockedAccounts, type AccountRow,
} from '../repositories/transfer.repository.js';

export interface TransferDatabase { connect(): Promise<PoolClient> }

/** Caller owns BEGIN/COMMIT and, for HTTP requests, the idempotency reservation. */
export async function postTransfer(client: PoolClient, input: TransferInput, reservedRequestId?: string, fraud?: FraudEvaluator): Promise<{ receipt: Omit<TransferReceipt, 'status'> & { status: 'held' | 'posted' }; requestId: string }> {
  const entries = planTransfer(input);
  const ids = [...new Set([input.sourceAccountId, input.destinationAccountId, ...entries.map((entry) => entry.accountId)])]
    .sort(compareAccountIds);
  const principal = await findPrincipal(client, input.principalUserId);
  if (!principal || principal.status !== 'active') throw new TransferError('INVALID_PRINCIPAL', 'An active trusted principal is required');
  for (const id of ids) {
    if (!await lockAccount(client, id)) throw new TransferError('ACCOUNT_NOT_FOUND', `Account ${id} does not exist`);
  }
  const accounts = new Map((await readLockedAccounts(client, ids)).map((account) => [account.id, account]));
  for (const account of accounts.values()) {
    if (account.status !== 'active') throw new TransferError('ACCOUNT_CLOSED', `Account ${account.id} is closed`);
    if (account.currency !== 'INR') throw new TransferError('INVALID_REQUEST', 'Only INR accounts are supported');
  }
  validateLockedFunds(accounts, entries, principal);
  const matches = fraud ? await fraud(client, input, accounts) : [];
  const hash = createHash('sha256').update(JSON.stringify({
    version: 'internal-transfer-v1', principalUserId: input.principalUserId,
    sourceAccountId: input.sourceAccountId, destinationAccountId: input.destinationAccountId,
    amountPaise: input.amountPaise, description: input.description ?? null, entries,
  })).digest('hex');
  const requestId = reservedRequestId ?? await insertInternalRequest(client, input, hash);
  const id = await insertTransfer(client, input, requestId, principal.role);
  for (const match of matches) await storeRiskFlag(client, id, match.rule, match.evidence);
  if (matches.some((match) => match.rule.action === 'hold')) {
    await client.query("UPDATE public.transfers SET status='held',action='hold',reason='Rule-based fraud review' WHERE id=$1", [id]);
    return { requestId, receipt: { id, status: 'held', sourceAccountId: input.sourceAccountId, destinationAccountId: input.destinationAccountId, amountPaise: input.amountPaise } };
  }
  for (const entry of entries) await insertLedgerEntry(client, id, entry);
  await markTransferPosted(client, id);
  return { requestId, receipt: { id, status: 'posted', sourceAccountId: input.sourceAccountId,
    destinationAccountId: input.destinationAccountId, amountPaise: input.amountPaise } };
}

export function validateLockedFunds(accounts: Map<string, AccountRow>, entries: LedgerLeg[], principal: { id: string; role: string }) {
  const grossDebit = new Map<string, bigint>();
  for (const entry of entries) {
    if (entry.direction === 'debit') grossDebit.set(entry.accountId, (grossDebit.get(entry.accountId) ?? 0n) + BigInt(entry.amountPaise));
  }
  for (const [id, amount] of grossDebit) {
    const account = accounts.get(id)!;
    if (principal.role !== 'admin' && (account.kind === 'system' || account.owner_user_id !== principal.id)) {
      throw new TransferError('FORBIDDEN', 'Every debited account requires its owner or an administrator');
    }
    if (account.kind === 'user_wallet' && BigInt(account.balance_paise) < amount) {
      throw new TransferError('INSUFFICIENT_FUNDS', `Account ${id} has insufficient funds`);
    }
  }
  const projected = new Map([...accounts].map(([id, account]) => [id, BigInt(account.balance_paise)]));
  for (const entry of entries) {
    const account = accounts.get(entry.accountId)!;
    const next = projected.get(entry.accountId)! +
      (account.normal_side === entry.direction ? BigInt(entry.amountPaise) : -BigInt(entry.amountPaise));
    if (next < MIN_BIGINT || next > MAX_BIGINT) throw new TransferError('BALANCE_OVERFLOW', 'Posting exceeds the BIGINT balance range');
    projected.set(entry.accountId, next);
  }
}

/** Trusted internal adapter retained for fixtures and M2 concurrency evidence. No HTTP replay here. */
export function createTransferService(database: TransferDatabase) {
  return {
    async transfer(rawInput: unknown): Promise<TransferReceipt> {
      const parsed = transferInputSchema.safeParse(rawInput);
      if (!parsed.success) throw new TransferError('INVALID_REQUEST', parsed.error.message);
      const input = parsed.data;
      const client = await database.connect();
      let started = false;
      let releaseError: Error | undefined;
      try {
        started = true;
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query("SET LOCAL lock_timeout = '10s'");
        const { receipt, requestId } = await postTransfer(client, input);
        if (receipt.status !== 'posted') throw new Error('Internal posting adapter cannot hold transfers');
        const posted: TransferReceipt = { ...receipt, status: 'posted' };
        await completeInternalRequest(client, requestId, posted);
        await client.query('COMMIT'); // Includes the unchanged M1 deferred consistency checks.
        started = false;
        return posted;
      } catch (error) {
        if (started) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) { releaseError = rollbackError instanceof Error ? rollbackError : new Error('Rollback failed'); }
        }
        throw error; // Preserve SQLSTATE and uncertain commit outcomes; never blindly retry money.
      } finally {
        client.release(releaseError);
      }
    },
  };
}
