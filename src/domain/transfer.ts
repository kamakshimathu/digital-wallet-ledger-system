import { z } from 'zod';

export const MAX_BIGINT = 9223372036854775807n;
export const MIN_BIGINT = -9223372036854775808n;

export const positiveInteger = z.string().superRefine((value, context) => {
  if (!/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > MAX_BIGINT) {
    context.addIssue({ code: 'custom', message: 'Expected a positive BIGINT decimal string' });
  }
});
export const transferInputSchema = z.object({
  requestId: z.uuid(),
  principalUserId: positiveInteger,
  sourceAccountId: positiveInteger,
  destinationAccountId: positiveInteger,
  amountPaise: positiveInteger,
  description: z.string().max(500).optional(),
  entries: z.array(z.object({
    accountId: positiveInteger,
    direction: z.enum(['debit', 'credit']),
    amountPaise: positiveInteger,
  })).min(2).optional(),
}).strict();

export type TransferInput = z.infer<typeof transferInputSchema>;
export type LedgerLeg = NonNullable<TransferInput['entries']>[number];
export interface TransferReceipt {
  id: string;
  status: 'posted';
  sourceAccountId: string;
  destinationAccountId: string;
  amountPaise: string;
}
export class TransferError extends Error {
  constructor(
    public readonly code: 'INVALID_REQUEST' | 'SELF_TRANSFER' | 'ACCOUNT_NOT_FOUND' | 'ACCOUNT_CLOSED' |
      'INVALID_PRINCIPAL' | 'FORBIDDEN' | 'INSUFFICIENT_FUNDS' | 'BALANCE_OVERFLOW',
    message: string,
  ) { super(message); this.name = 'TransferError'; }
}

export function compareAccountIds(left: string, right: string) {
  return BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0;
}

export function planTransfer(input: TransferInput): LedgerLeg[] {
  if (input.sourceAccountId === input.destinationAccountId) throw new TransferError('SELF_TRANSFER', 'Source and destination must differ');
  const entries = input.entries ?? [
    { accountId: input.sourceAccountId, direction: 'debit', amountPaise: input.amountPaise },
    { accountId: input.destinationAccountId, direction: 'credit', amountPaise: input.amountPaise },
  ];
  let debit = 0n;
  let credit = 0n;
  let sourceNet = 0n;
  let destinationNet = 0n;
  for (const entry of entries) {
    const amount = BigInt(entry.amountPaise);
    const signed = entry.direction === 'debit' ? amount : -amount;
    if (entry.direction === 'debit') debit += amount; else credit += amount;
    if (entry.accountId === input.sourceAccountId) sourceNet += signed;
    if (entry.accountId === input.destinationAccountId) destinationNet -= signed;
  }
  if (debit !== credit || sourceNet !== BigInt(input.amountPaise) || destinationNet !== BigInt(input.amountPaise)) {
    throw new TransferError('INVALID_REQUEST', 'Entries must balance and match both endpoint net amounts');
  }
  // Deterministic insertion order as well as lock order. Wallet debits precede credits;
  // affordability is checked against all gross debits, not incoming money in this batch.
  return [...entries].sort((left, right) => compareAccountIds(left.accountId, right.accountId) ||
    (left.direction === right.direction ? 0 : left.direction === 'debit' ? -1 : 1));
}
