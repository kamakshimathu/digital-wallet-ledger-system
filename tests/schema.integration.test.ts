import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { createPool } from '../src/infrastructure/database/pool.js';
import { runMigrations } from '../src/infrastructure/database/migrations.js';
import { provisionRuntimeLogins } from '../src/infrastructure/database/runtimeLogins.js';
import { getTestDatabaseUrl } from './database-url.js';

const databaseUrl = getTestDatabaseUrl();
type Leg = { account: string; direction: 'debit' | 'credit'; amount: string };
let admin: Pool;
let api: Pool;
let worker: Pool;

async function transaction(pool: Pool, test: (client: PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await test(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
async function user(client: PoolClient, role = 'admin') {
  const result = await client.query<{ id: string }>(
    'INSERT INTO users(email, display_name, role) VALUES ($1, $2, $3) RETURNING id',
    [`${randomUUID()}@integration.invalid`, 'Integration fixture', role],
  );
  return result.rows[0]!.id;
}
async function account(client: PoolClient, owner: string | null) {
  const result = await client.query<{ id: string }>(
    'INSERT INTO accounts(owner_user_id, kind, system_code, name) VALUES ($1, $2, $3, $4) RETURNING id',
    [owner, owner ? 'user_wallet' : 'system', owner ? null : randomUUID(), 'Integration fixture'],
  );
  return result.rows[0]!.id;
}
async function claim(client: PoolClient, principal: string, key: string = randomUUID()) {
  const result = await client.query<{ id: string }>(
    'INSERT INTO idempotency_keys(user_id, key, request_hash, path) VALUES ($1, $2, $3, $4) RETURNING id',
    [principal, key, 'a'.repeat(64), '/transfers'],
  );
  return result.rows[0]!.id;
}
async function complete(client: PoolClient, id: string, body = Buffer.from('{}\n')) {
  await client.query(
    `UPDATE idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1`, [id, body],
  );
}
async function pending(client: PoolClient, principal: string, source: string, destination: string, amount = '50000', reversal: string | null = null) {
  const keyId = await claim(client, principal);
  const result = await client.query<{ id: string }>(
    `INSERT INTO transfers(requested_by_user_id, idempotency_key_id, source_account_id, destination_account_id,
      amount_paise, kind, reversal_of_transfer_id, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $1, 'admin') RETURNING id`,
    [principal, keyId, source, destination, amount, reversal ? 'reversal' : 'payment', reversal],
  );
  await complete(client, keyId);
  return { id: result.rows[0]!.id, keyId };
}
async function entries(client: PoolClient, id: string, legs: Leg[]) {
  const ordered = [...legs].sort((left, right) => BigInt(left.account) < BigInt(right.account) ? -1 : BigInt(left.account) > BigInt(right.account) ? 1 : 0);
  for (const leg of ordered) await client.query('SELECT id FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [leg.account]);
  for (const leg of ordered) {
    await client.query('INSERT INTO ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4)',
      [id, leg.account, leg.direction, leg.amount]);
  }
}
async function post(client: PoolClient, principal: string, source: string, destination: string, amount = '50000', legs?: Leg[], reversal: string | null = null) {
  const transfer = await pending(client, principal, source, destination, amount, reversal);
  await entries(client, transfer.id, legs ?? [
    { account: source, direction: 'debit', amount }, { account: destination, direction: 'credit', amount },
  ]);
  await client.query("UPDATE transfers SET status = 'posted', action = 'post' WHERE id = $1", [transfer.id]);
  return transfer;
}
async function fixture(client: PoolClient) {
  const principal = await user(client);
  const other = await user(client, 'user');
  const system = await account(client, null);
  const source = await account(client, principal);
  const destination = await account(client, other);
  const funding = await post(client, principal, system, source, '100000');
  return { principal, other, system, source, destination, funding };
}
async function validate(client: PoolClient) { await client.query('SET CONSTRAINTS ALL IMMEDIATE'); }

describe.skipIf(!databaseUrl)('PostgreSQL financial schema (real restricted logins)', () => {
  beforeAll(async () => {
    admin = createPool(databaseUrl!);
    await runMigrations(admin);
    const password = randomUUID();
    const names = await provisionRuntimeLogins(admin, { api: password, worker: password }, `_test_${randomUUID().replaceAll('-', '')}`);
    const apiUrl = new URL(databaseUrl!);
    apiUrl.username = names.api;
    apiUrl.password = password;
    api = createPool(apiUrl.toString());
    apiUrl.username = names.worker;
    worker = createPool(apiUrl.toString());
  }, 30000);
  afterAll(async () => { await Promise.all([admin?.end(), api?.end(), worker?.end()]); });

  it('has generated BIGINT primary keys on every table and no Q&A persistence', async () => {
    const result = await admin.query<{ table_name: string; data_type: string; identity_generation: string }>(
      `SELECT c.table_name, c.data_type, c.identity_generation FROM information_schema.columns c
       JOIN information_schema.table_constraints t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.constraint_type = 'PRIMARY KEY'
       JOIN information_schema.key_column_usage k ON k.constraint_schema = t.constraint_schema AND k.constraint_name = t.constraint_name AND k.column_name = c.column_name
       WHERE c.table_schema = 'public' ORDER BY c.table_name`,
    );
    expect(result.rows).toHaveLength(12);
    for (const row of result.rows) expect(row).toMatchObject({ data_type: 'bigint', identity_generation: 'ALWAYS' });
    expect(result.rows.some((row) => row.table_name.includes('statement_question'))).toBe(false);
  });

  it('validates a four-entry transfer without limiting entries per direction', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await post(client, f.principal, f.source, f.destination, '50000', [
      { account: f.source, direction: 'debit', amount: '30000' },
      { account: f.source, direction: 'debit', amount: '20000' },
      { account: f.destination, direction: 'credit', amount: '10000' },
      { account: f.destination, direction: 'credit', amount: '40000' },
    ]);
    await validate(client);
    const result = await client.query('SELECT balance_paise FROM accounts WHERE id IN ($1, $2) ORDER BY id', [f.source, f.destination]);
    expect(result.rows.map((row: { balance_paise: string }) => row.balance_paise)).toEqual(['50000', '50000']);
    const count = await client.query('SELECT count(*) FROM ledger_entries WHERE transfer_id = $1', [transfer.id]);
    expect(count.rows[0].count).toBe('4');
  }));

  it.each(['zero', 'one', 'unbalanced', 'wrong_endpoint'] as const)('rejects a posted transfer with %s entries/state at the boundary', async (kind) => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination);
    if (kind !== 'zero') await entries(client, transfer.id, [{ account: f.source, direction: 'debit', amount: '50000' }]);
    if (kind === 'unbalanced') await entries(client, transfer.id, [{ account: f.destination, direction: 'credit', amount: '49999' }]);
    if (kind === 'wrong_endpoint') await entries(client, transfer.id, [{ account: f.system, direction: 'credit', amount: '50000' }]);
    await client.query("UPDATE transfers SET status = 'posted', action = 'post' WHERE id = $1", [transfer.id]);
    await expect(validate(client)).rejects.toMatchObject({ code: '23514' });
  }));

  it('rejects committed construction state', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    await pending(client, f.principal, f.source, f.destination);
    await expect(validate(client)).rejects.toMatchObject({ code: '23514' });
  }));

  it('rolls back all financial and audit effects when actual COMMIT fails', async () => {
    let principal = '';
    await transaction(api, async (client) => {
      const f = await fixture(client);
      principal = f.principal;
      const transfer = await pending(client, f.principal, f.source, f.destination);
      await entries(client, transfer.id, [{ account: f.source, direction: 'debit', amount: '50000' }]);
      await client.query("UPDATE transfers SET status = 'posted', action = 'post' WHERE id = $1", [transfer.id]);
      await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    });
    const result = await admin.query('SELECT count(*) FROM users WHERE id = $1', [principal]);
    expect(result.rows[0].count).toBe('0');
  });

  it('rejects an overdraft and restores the projection on savepoint rollback', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination, '100001');
    await client.query('SAVEPOINT bad_debit');
    await expect(entries(client, transfer.id, [{ account: f.source, direction: 'debit', amount: '100001' }])).rejects.toMatchObject({ code: '23514', constraint: 'wallet_nonnegative' });
    await client.query('ROLLBACK TO SAVEPOINT bad_debit');
    expect((await client.query('SELECT balance_paise FROM accounts WHERE id = $1', [f.source])).rows[0].balance_paise).toBe('100000');
    expect((await client.query('SELECT count(*) FROM ledger_entries WHERE transfer_id = $1', [transfer.id])).rows[0].count).toBe('0');
    await client.query("UPDATE transfers SET status = 'rejected', action = 'reject' WHERE id = $1", [transfer.id]);
    await validate(client);
  }));

  it.each(['0', '-1'])('rejects nonpositive ledger amount %s', async (amount) => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination);
    await expect(entries(client, transfer.id, [{ account: f.destination, direction: 'credit', amount }])).rejects.toMatchObject({ code: '23514' });
  }));

  it('round-trips money beyond Number.MAX_SAFE_INTEGER without rounding', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const amount = '9007199254740993';
    await post(client, f.principal, f.system, f.destination, amount);
    await validate(client);
    expect((await client.query('SELECT balance_paise FROM accounts WHERE id = $1', [f.destination])).rows[0].balance_paise).toBe(amount);
  }));

  it('rejects BIGINT overflow instead of rounding or partially posting', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    await expect(pending(client, f.principal, f.source, f.destination, '9223372036854775808')).rejects.toMatchObject({ code: '22003' });
  }));

  it('rejects nonzero opening balance even through the privileged connection', async () => transaction(admin, async (client) => {
    await expect(client.query("INSERT INTO accounts(kind, system_code, name, balance_paise) VALUES ('system', $1, 'invalid', 1)", [randomUUID()])).rejects.toMatchObject({ code: '23514' });
  }));

  it.each(['UPDATE ledger_entries SET amount_paise = amount_paise + 1', 'DELETE FROM ledger_entries', 'TRUNCATE ledger_entries'])('blocks immutable-ledger mutation even for the migration connection: %s', async (sql) => transaction(admin, async (client) => {
    await fixture(client);
    await validate(client);
    await expect(client.query(sql)).rejects.toMatchObject({ code: '23514' });
  }));

  it('commits a complete posting with its projection and audit history atomically', async () => {
    let id = '';
    await transaction(api, async (client) => {
      const f = await fixture(client);
      id = (await post(client, f.principal, f.source, f.destination)).id;
      await client.query('COMMIT');
    });
    expect((await admin.query('SELECT status FROM transfers WHERE id = $1', [id])).rows[0].status).toBe('posted');
    expect((await admin.query('SELECT count(*) FROM ledger_entries WHERE transfer_id = $1', [id])).rows[0].count).toBe('2');
    expect((await admin.query('SELECT count(*) FROM transfer_status_events WHERE transfer_id = $1', [id])).rows[0].count).toBe('2');
  });

  it('rejects financial transfer fact edits and status history edits even as migration owner', async () => transaction(admin, async (client) => {
    const f = await fixture(client);
    await client.query('SAVEPOINT fact_edit');
    await expect(client.query('UPDATE transfers SET amount_paise = 1 WHERE id = $1', [f.funding.id])).rejects.toMatchObject({ code: '23514' });
    await client.query('ROLLBACK TO SAVEPOINT fact_edit');
    await expect(client.query("UPDATE transfer_status_events SET reason = 'rewrite' WHERE transfer_id = $1", [f.funding.id])).rejects.toMatchObject({ code: '23514' });
  }));

  it('rechecks funds on held release after other spending and records a failed release', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const held = await pending(client, f.principal, f.source, f.destination);
    await client.query("UPDATE transfers SET status = 'held', action = 'hold' WHERE id = $1", [held.id]);
    await post(client, f.principal, f.source, f.destination, '90000');
    await client.query('SAVEPOINT release_attempt');
    await expect(entries(client, held.id, [{ account: f.source, direction: 'debit', amount: '50000' }])).rejects.toMatchObject({ code: '23514', constraint: 'wallet_nonnegative' });
    await client.query('ROLLBACK TO SAVEPOINT release_attempt');
    await client.query("UPDATE transfers SET action = 'release_failed', reason = 'Insufficient current funds' WHERE id = $1", [held.id]);
    await validate(client);
    expect((await client.query('SELECT status FROM transfers WHERE id = $1', [held.id])).rows[0].status).toBe('held');
    expect((await client.query('SELECT count(*) FROM ledger_entries WHERE transfer_id = $1', [held.id])).rows[0].count).toBe('0');
  }));

  it('scopes user-creation POST to an existing provisioner rather than the not-yet-created user', async () => transaction(api, async (client) => {
    const provisioner = await user(client);
    const result = await client.query<{ id: string }>(
      "INSERT INTO idempotency_keys(user_id, key, request_hash, path) VALUES ($1, $2, $3, '/users') RETURNING id",
      [provisioner, randomUUID(), 'b'.repeat(64)],
    );
    const createdUser = await user(client, 'user');
    const keyId = result.rows[0]!.id;
    await complete(client, keyId, Buffer.from(JSON.stringify({ id: createdUser })));
    await validate(client);
    const stored = (await client.query('SELECT user_id, response_body FROM idempotency_keys WHERE id = $1', [keyId])).rows[0];
    expect(stored.user_id).toBe(provisioner);
    expect(stored.user_id).not.toBe(createdUser);
    expect(stored.response_body.toString('utf8')).toBe(JSON.stringify({ id: createdUser }));
  }));

  it('rejects deleting referenced accounts through foreign-key integrity', async () => transaction(admin, async (client) => {
    const f = await fixture(client);
    await expect(client.query('DELETE FROM accounts WHERE id = $1', [f.source])).rejects.toMatchObject({ code: '23503' });
  }));

  it('rejects nonexistent ledger account references', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination);
    await expect(entries(client, transfer.id, [{ account: '9223372036854775807', direction: 'credit', amount: '1' }])).rejects.toMatchObject({ code: '23503' });
  }));

  it('holds move no money and cannot commit ledger entries without release', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination);
    await client.query("UPDATE transfers SET status = 'held', action = 'hold' WHERE id = $1", [transfer.id]);
    await validate(client);
    expect((await client.query('SELECT balance_paise FROM accounts WHERE id = $1', [f.destination])).rows[0].balance_paise).toBe('0');
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    await entries(client, transfer.id, [{ account: f.destination, direction: 'credit', amount: '50000' }]);
    await expect(validate(client)).rejects.toMatchObject({ code: '23514' });
  }));

  it('preserves exact saved status/body after the held resource is released', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const keyId = await claim(client, f.principal);
    const saved = Buffer.from(' { "status" : "held", "value": 50000 }\n');
    await complete(client, keyId, saved);
    const row = await client.query<{ id: string }>(
      `INSERT INTO transfers(requested_by_user_id, idempotency_key_id, source_account_id, destination_account_id, amount_paise, actor_user_id, actor_kind)
       VALUES ($1, $2, $3, $4, 50000, $1, 'admin') RETURNING id`, [f.principal, keyId, f.source, f.destination],
    );
    const id = row.rows[0]!.id;
    await client.query("UPDATE transfers SET status = 'held', action = 'hold' WHERE id = $1", [id]);
    await entries(client, id, [{ account: f.source, direction: 'debit', amount: '50000' }, { account: f.destination, direction: 'credit', amount: '50000' }]);
    await client.query("UPDATE transfers SET status = 'posted', action = 'release', reason = 'Reviewed' WHERE id = $1", [id]);
    await validate(client);
    const response = (await client.query('SELECT response_status_code, response_body FROM idempotency_keys WHERE id = $1', [keyId])).rows[0];
    expect(response.response_status_code).toBe(201);
    expect(response.response_body).toEqual(saved);
    const history = await client.query('SELECT to_status, action FROM transfer_status_events WHERE transfer_id = $1 ORDER BY sequence_number', [id]);
    expect(history.rows).toEqual([{ to_status: 'pending', action: 'create' }, { to_status: 'held', action: 'hold' }, { to_status: 'posted', action: 'release' }]);
  }));

  it('rejects a held release without administrator reason', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const transfer = await pending(client, f.principal, f.source, f.destination);
    await client.query("UPDATE transfers SET status = 'held', action = 'hold' WHERE id = $1", [transfer.id]);
    await expect(client.query("UPDATE transfers SET status = 'posted', action = 'release' WHERE id = $1", [transfer.id])).rejects.toMatchObject({ code: '23514' });
  }));

  it('allows repeated UUID keys for different users but rejects duplicates per user', async () => transaction(api, async (client) => {
    const principal = await user(client);
    const other = await user(client);
    const key = randomUUID();
    await complete(client, await claim(client, principal, key));
    await complete(client, await claim(client, other, key));
    await validate(client);
    await expect(claim(client, principal, key)).rejects.toMatchObject({ code: '23505' });
  }));

  it('rejects non-UUID idempotency keys', async () => transaction(api, async (client) => {
    await expect(claim(client, await user(client), 'invalid')).rejects.toMatchObject({ code: '22P02' });
  }));

  it('rejects processing claims at commit boundary', async () => transaction(api, async (client) => {
    await claim(client, await user(client));
    await expect(validate(client)).rejects.toMatchObject({ code: '23514' });
  }));

  it('rejects completed response replacement', async () => transaction(api, async (client) => {
    const id = await claim(client, await user(client));
    await complete(client, id);
    await expect(client.query('UPDATE idempotency_keys SET response_body = $2 WHERE id = $1', [id, Buffer.from('different')])).rejects.toMatchObject({ code: '23514' });
  }));

  it('rejects attaching another principal idempotency record', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const id = await claim(client, f.other);
    await expect(client.query(`INSERT INTO transfers(requested_by_user_id, idempotency_key_id, source_account_id, destination_account_id, amount_paise, actor_user_id, actor_kind)
      VALUES ($1, $2, $3, $4, 1, $1, 'admin')`, [f.principal, id, f.source, f.destination])).rejects.toMatchObject({ code: '23503' });
  }));

  it('validates a full reversal without modifying original entries', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const original = await post(client, f.principal, f.source, f.destination);
    const before = (await client.query('SELECT * FROM ledger_entries WHERE transfer_id = $1 ORDER BY id', [original.id])).rows;
    await post(client, f.principal, f.destination, f.source, '50000', undefined, original.id);
    await validate(client);
    expect((await client.query('SELECT * FROM ledger_entries WHERE transfer_id = $1 ORDER BY id', [original.id])).rows).toEqual(before);
  }));

  it('rejects a reversal with mismatched endpoints/amount', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const original = await post(client, f.principal, f.source, f.destination);
    await expect(pending(client, f.principal, f.destination, f.source, '49999', original.id)).rejects.toMatchObject({ code: '23514' });
  }));

  it('rejects a reversal that omits additional original ledger legs', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const extra = await account(client, null);
    const original = await post(client, f.principal, f.source, f.destination, '50000', [
      { account: f.source, direction: 'debit', amount: '50000' }, { account: f.destination, direction: 'credit', amount: '50000' },
      { account: f.system, direction: 'debit', amount: '100' }, { account: extra, direction: 'credit', amount: '100' },
    ]);
    await post(client, f.principal, f.destination, f.source, '50000', undefined, original.id);
    await expect(validate(client)).rejects.toMatchObject({ code: '23514' });
  }));

  it('rejects a second effective reversal', async () => transaction(api, async (client) => {
    const f = await fixture(client);
    const original = await post(client, f.principal, f.source, f.destination);
    await post(client, f.principal, f.destination, f.source, '50000', undefined, original.id);
    await expect(pending(client, f.principal, f.destination, f.source, '50000', original.id)).rejects.toMatchObject({ code: '23505' });
  }));

  it.each([
    'UPDATE accounts SET balance_paise = 1', 'UPDATE ledger_entries SET amount_paise = 1',
    'DELETE FROM ledger_entries', 'TRUNCATE ledger_entries', 'ALTER TABLE ledger_entries DISABLE TRIGGER ALL',
    'SET ROLE wallet_ledger_owner', 'SET session_replication_role = replica',
    'CREATE TABLE public.runtime_bypass(id BIGINT)', 'SELECT * FROM schema_migrations',
    'INSERT INTO transfer_status_events(transfer_id, sequence_number, to_status, action, actor_kind) VALUES (1, 1, \'posted\', \'post\', \'system\')',
  ])('restricted API login cannot bypass protections: %s', async (sql) => transaction(api, async (client) => {
    await expect(client.query(sql)).rejects.toMatchObject({ code: '42501' });
  }));

  it('restricted worker cannot write ledger entries', async () => transaction(worker, async (client) => {
    await expect(client.query("INSERT INTO ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES (1, 1, 'credit', 1)")).rejects.toMatchObject({ code: '42501' });
  }));

  it('uses the required NOWAIT row lock without lease/scheduler abstractions', async () => {
    const first = await worker.connect();
    const second = await worker.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      await first.query("SELECT id FROM job_locks WHERE job_name = 'nightly_reconciliation' FOR UPDATE NOWAIT");
      await expect(second.query("SELECT id FROM job_locks WHERE job_name = 'nightly_reconciliation' FOR UPDATE NOWAIT")).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await first.query('ROLLBACK'); await second.query('ROLLBACK');
      first.release(); second.release();
    }
  });
});
