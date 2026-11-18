import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTransferService } from '../src/services/transfer.service.js';
import { getTestDatabaseUrl } from './database-url.js';
import {
  accountBalance, barrier, createTestAccount, observeDatabase, transferFixture, transferRequest,
  transferTestContext, type TransferTestContext,
} from './support/transfer-fixtures.js';

describe.skipIf(!getTestDatabaseUrl())('internal transfer engine using real restricted PostgreSQL connections', () => {
  let context: TransferTestContext;
  beforeAll(async () => { context = await transferTestContext(); }, 30000);
  afterAll(async () => { await context?.close(); });

  it('posts atomically with one projection delta, balanced entries, and generated audit events', async () => {
    const fixture = await transferFixture(context);
    const receipt = await context.service.transfer(transferRequest(fixture));
    expect(receipt).toMatchObject({ status: 'posted', amountPaise: '1000' });
    expect(await accountBalance(context.api, fixture.source)).toBe('49000');
    expect(await accountBalance(context.api, fixture.destinations[0]!)).toBe('1000');
    const entries = await context.api.query('SELECT direction, amount_paise FROM ledger_entries WHERE transfer_id = $1 ORDER BY direction', [receipt.id]);
    expect(entries.rows).toEqual([{ direction: 'credit', amount_paise: '1000' }, { direction: 'debit', amount_paise: '1000' }]);
    const events = await context.api.query('SELECT to_status, action, actor_user_id FROM transfer_status_events WHERE transfer_id = $1 ORDER BY sequence_number', [receipt.id]);
    expect(events.rows).toEqual([
      { to_status: 'pending', action: 'create', actor_user_id: fixture.owner },
      { to_status: 'posted', action: 'post', actor_user_id: fixture.owner },
    ]);
  });

  it('rejects insufficient funds before creating a request or transfer row', async () => {
    const fixture = await transferFixture(context);
    const request = transferRequest(fixture, { amountPaise: '50001' });
    await expect(context.service.transfer(request)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect(await accountBalance(context.api, fixture.source)).toBe('50000');
    expect((await context.api.query('SELECT count(*) FROM idempotency_keys WHERE key = $1', [request.requestId])).rows[0].count).toBe('0');
  });

  it.each(['0', '-1', '1.5', 'NaN', '9223372036854775808'])('rejects invalid paise %s without rounding', async (amountPaise) => {
    const fixture = await transferFixture(context);
    await expect(context.service.transfer(transferRequest(fixture, { amountPaise }))).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects self-transfers', async () => {
    const fixture = await transferFixture(context);
    await expect(context.service.transfer(transferRequest(fixture, { destinationAccountId: fixture.source }))).rejects.toMatchObject({ code: 'SELF_TRANSFER' });
  });

  it('allows two different wallets owned by the same user', async () => {
    const fixture = await transferFixture(context);
    const client = await context.api.connect();
    let second: string;
    try { second = await createTestAccount(client, fixture.owner); } finally { client.release(); }
    await context.service.transfer(transferRequest(fixture, { destinationAccountId: second }));
    expect(await accountBalance(context.api, second)).toBe('1000');
  });

  it.each(['invalid', '0', '-4', '9223372036854775808'])('rejects malformed account ID %s', async (sourceAccountId) => {
    const fixture = await transferFixture(context);
    await expect(context.service.transfer(transferRequest(fixture, { sourceAccountId }))).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects nonexistent and closed accounts', async () => {
    const fixture = await transferFixture(context);
    await expect(context.service.transfer(transferRequest(fixture, { destinationAccountId: '9223372036854775807' }))).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    await context.api.query("UPDATE accounts SET status = 'closed' WHERE id = $1", [fixture.destinations[0]]);
    await expect(context.service.transfer(transferRequest(fixture))).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
  });

  it('rejects spending another user wallet and rejects inactive/nonexistent principals', async () => {
    const fixture = await transferFixture(context);
    await expect(context.service.transfer(transferRequest(fixture, { principalUserId: fixture.recipient }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(context.service.transfer(transferRequest(fixture, { principalUserId: '9223372036854775807' }))).rejects.toMatchObject({ code: 'INVALID_PRINCIPAL' });
    await context.admin.query("UPDATE users SET status = 'disabled' WHERE id = $1", [fixture.owner]);
    await expect(context.service.transfer(transferRequest(fixture))).rejects.toMatchObject({ code: 'INVALID_PRINCIPAL' });
  });

  it('supports system accounts and their normal-side projections without allowing ordinary-user funding', async () => {
    const fixture = await transferFixture(context);
    expect(await accountBalance(context.api, fixture.system)).toBe('-50000');
    await expect(context.service.transfer(transferRequest(fixture, { sourceAccountId: fixture.system }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const client = await context.api.connect();
    let asset: string;
    try { asset = await createTestAccount(client, null, 'debit'); } finally { client.release(); }
    await context.service.transfer(transferRequest(fixture, { principalUserId: fixture.administrator, sourceAccountId: asset }));
    expect(await accountBalance(context.api, asset)).toBe('1000');
  });

  it('handles BIGINT money beyond the safe Number range exactly', async () => {
    const fixture = await transferFixture(context, '9007199254740993');
    const receipt = await context.service.transfer(transferRequest(fixture, { amountPaise: '9007199254740993' }));
    expect(JSON.parse(JSON.stringify(receipt)).amountPaise).toBe('9007199254740993');
    expect(await accountBalance(context.api, fixture.source)).toBe('0');
    expect(await accountBalance(context.api, fixture.destinations[0]!)).toBe('9007199254740993');
  });

  it('rejects destination balance overflow without applying any financial changes', async () => {
    const fixture = await transferFixture(context);
    const client = await context.api.connect();
    let fundingAccount: string;
    try { fundingAccount = await createTestAccount(client, null); } finally { client.release(); }
    await context.service.transfer(transferRequest(fixture, {
      principalUserId: fixture.administrator, sourceAccountId: fundingAccount, amountPaise: '9223372036854775807',
    }));
    await expect(context.service.transfer(transferRequest(fixture, { amountPaise: '1' }))).rejects.toMatchObject({ code: 'BALANCE_OVERFLOW' });
    expect(await accountBalance(context.api, fixture.source)).toBe('50000');
    expect(await accountBalance(context.api, fixture.destinations[0]!)).toBe('9223372036854775807');
  });

  it('allows four balanced legs and checks all debited user wallets', async () => {
    const fixture = await transferFixture(context, '50000', 2);
    const legs = [
      { accountId: fixture.source, direction: 'debit' as const, amountPaise: '600' },
      { accountId: fixture.source, direction: 'debit' as const, amountPaise: '400' },
      { accountId: fixture.destinations[0]!, direction: 'credit' as const, amountPaise: '300' },
      { accountId: fixture.destinations[0]!, direction: 'credit' as const, amountPaise: '700' },
    ];
    const receipt = await context.service.transfer(transferRequest(fixture, { entries: legs }));
    expect((await context.api.query('SELECT count(*) FROM ledger_entries WHERE transfer_id = $1', [receipt.id])).rows[0].count).toBe('4');
    await expect(context.service.transfer(transferRequest(fixture, { principalUserId: fixture.administrator, entries: [
      ...legs, { accountId: fixture.destinations[1]!, direction: 'debit', amountPaise: '1' },
      { accountId: fixture.system, direction: 'credit', amountPaise: '1' },
    ] }))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });

  it('rejects an unbalanced plan and unauthorized ancillary debit', async () => {
    const fixture = await transferFixture(context, '50000', 2);
    const base = [
      { accountId: fixture.source, direction: 'debit' as const, amountPaise: '1000' },
      { accountId: fixture.destinations[0]!, direction: 'credit' as const, amountPaise: '1000' },
    ];
    await expect(context.service.transfer(transferRequest(fixture, { entries: [base[0]!, { ...base[1]!, amountPaise: '999' }] }))).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(context.service.transfer(transferRequest(fixture, { entries: [
      ...base, { accountId: fixture.system, direction: 'debit', amountPaise: '1' },
      { accountId: fixture.destinations[1]!, direction: 'credit', amountPaise: '1' },
    ] }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rolls back ledger, balance, parent, audit and request metadata after an injected post-insert failure', async () => {
    const fixture = await transferFixture(context);
    const request = transferRequest(fixture);
    const service = createTransferService(observeDatabase(context.api, (event) => {
      if (event.phase === 'after' && event.sql.startsWith('INSERT INTO public.ledger_entries')) throw new Error('Injected after real ledger insert');
    }));
    await expect(service.transfer(request)).rejects.toThrow('Injected after real ledger insert');
    expect(await accountBalance(context.api, fixture.source)).toBe('50000');
    expect(await accountBalance(context.api, fixture.destinations[0]!)).toBe('0');
    expect((await context.api.query('SELECT count(*) FROM transfers WHERE source_account_id = $1', [fixture.source])).rows[0].count).toBe('0');
    expect((await context.api.query('SELECT count(*) FROM idempotency_keys WHERE key = $1', [request.requestId])).rows[0].count).toBe('0');
    expect((await context.api.query('SELECT count(*) FROM ledger_entries WHERE account_id = $1', [fixture.destinations[0]])).rows[0].count).toBe('0');
    const audit = await context.api.query('SELECT count(*) FROM transfer_status_events e JOIN transfers t ON t.id=e.transfer_id WHERE t.source_account_id=$1', [fixture.source]);
    expect(audit.rows[0].count).toBe('0');
  });

  it('takes every account lock in numeric ascending order before inserting parent references', async () => {
    const fixture = await transferFixture(context);
    await context.service.transfer(transferRequest(fixture));
    const statements: { sql: string; id: unknown }[] = [];
    const service = createTransferService(observeDatabase(context.api, (event) => {
      if (event.phase === 'before') statements.push({ sql: event.sql, id: event.values?.[0] });
    }));
    await service.transfer(transferRequest(fixture, {
      principalUserId: fixture.administrator, sourceAccountId: fixture.destinations[0]!,
      destinationAccountId: fixture.system, amountPaise: '1',
    }));
    const lockedIds = statements.filter((entry) => entry.sql.endsWith('FOR UPDATE')).map((entry) => entry.id);
    expect(lockedIds).toEqual([fixture.system, fixture.destinations[0]]);
    expect(statements[0]!.sql).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
    const lastLock = statements.findLastIndex((entry) => entry.sql.endsWith('FOR UPDATE'));
    const firstInsert = statements.findIndex((entry) => entry.sql.startsWith('INSERT'));
    expect(firstInsert).toBeGreaterThan(lastLock);
    expect(statements.at(-1)!.sql).toBe('COMMIT');
  });

  it('prevents duplicate internal request IDs from posting twice without pretending to implement replay', async () => {
    const fixture = await transferFixture(context);
    const request = transferRequest(fixture);
    await context.service.transfer(request);
    await expect(context.service.transfer(request)).rejects.toMatchObject({ code: '23505' });
    expect(await accountBalance(context.api, fixture.source)).toBe('49000');
  });

  it('runs 100 opposite-direction transfers without deadlocks, retries, or lost updates', async () => {
    const fixture = await transferFixture(context);
    await context.service.transfer(transferRequest(fixture, {
      principalUserId: fixture.administrator, sourceAccountId: fixture.system,
      destinationAccountId: fixture.destinations[0]!, amountPaise: '50000',
    }));
    const start = barrier(20);
    let started = 0;
    const service = createTransferService(observeDatabase(context.api, async (event) => {
      if (event.phase === 'after' && event.sql.startsWith('BEGIN') && ++started <= 20) await start();
    }));
    const outcomes = await Promise.allSettled(Array.from({ length: 100 }, (_, index) => service.transfer(transferRequest(fixture, {
      principalUserId: fixture.administrator,
      sourceAccountId: index % 2 ? fixture.destinations[0]! : fixture.source,
      destinationAccountId: index % 2 ? fixture.source : fixture.destinations[0]!,
      amountPaise: '100',
    }))));
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toEqual([]);
    expect(await accountBalance(context.api, fixture.source)).toBe('50000');
    expect(await accountBalance(context.api, fixture.destinations[0]!)).toBe('50000');
  }, 30000);

  it('cannot run the engine through the worker role or bypass the balance projection', async () => {
    const fixture = await transferFixture(context);
    await expect(createTransferService(context.worker).transfer(transferRequest(fixture))).rejects.toMatchObject({ code: '42501' });
    await expect(context.api.query('UPDATE accounts SET balance_paise = 1 WHERE id = $1', [fixture.source])).rejects.toMatchObject({ code: '42501' });
  });
});
