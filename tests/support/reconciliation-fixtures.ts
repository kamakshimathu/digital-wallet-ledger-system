import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { createPool } from '../../src/infrastructure/database/pool.js';
import { runMigrations } from '../../src/infrastructure/database/migrations.js';
import { provisionRuntimeLogins } from '../../src/infrastructure/database/runtimeLogins.js';
import { getTestDatabaseUrl } from '../database-url.js';

/** Never imported from src. Only fresh, specifically named administrative test DBs. */
export async function isolatedReconciliationFixture(transferCount = 10, kind: 'test' | 'benchmark' = 'test') {
  const baseUrl = getTestDatabaseUrl();
  if (!baseUrl) throw new Error('TEST_DATABASE_URL is required');
  if (!Number.isSafeInteger(transferCount) || transferCount < 1 || transferCount > 1000000) throw new Error('Invalid fixture size');
  const databaseName = `wallet_m4_${kind}_${randomUUID().replaceAll('-', '')}`;
  if (!/^wallet_m4_(test|benchmark)_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe fixture database name');
  const cluster = createPool(baseUrl, 1);
  try { await cluster.query(`CREATE DATABASE "${databaseName}"`); } finally { await cluster.end(); }
  const url = new URL(baseUrl); url.pathname = `/${databaseName}`;
  const admin = createPool(url.toString(), 3);
  await runMigrations(admin);
  const password = randomUUID();
  const names = await provisionRuntimeLogins(admin, { api: password, worker: password }, `_test_${randomUUID().replaceAll('-', '')}`);
  url.username = names.api; url.password = password;
  const api = createPool(url.toString(), 10);
  url.username = names.worker;
  const worker = createPool(url.toString(), 4);
  const client = await admin.connect();
  let released = false;
  let administrator: string; let owner: string; let system: string; let wallet: string; let spare: string;
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '0'");
    const users = (await client.query<{ id: string }>(`INSERT INTO public.users(email,display_name,role)
      VALUES ('admin@isolated.invalid','Isolated administrator','admin'),('owner@isolated.invalid','Isolated owner','user') RETURNING id`)).rows;
    administrator = users[0]!.id; owner = users[1]!.id;
    system = (await client.query<{ id: string }>("INSERT INTO public.accounts(kind,system_code,name) VALUES ('system','fixture_control','Isolated control') RETURNING id")).rows[0]!.id;
    const wallets = (await client.query<{ id: string }>("INSERT INTO public.accounts(owner_user_id,kind,name) VALUES ($1,'user_wallet','Isolated wallet'),($1,'user_wallet','Spare wallet') RETURNING id", [owner])).rows;
    wallet = wallets[0]!.id; spare = wallets[1]!.id;
    if (kind === 'benchmark') {
      await client.query("INSERT INTO public.accounts(owner_user_id,kind,name) SELECT $1,'user_wallet','Benchmark wallet ' || n::text FROM generate_series(1,9999) n", [owner]);
    }
    const destinationIds = (await client.query<{ id: string }>('SELECT id FROM public.accounts WHERE owner_user_id=$1 AND id<>$2 ORDER BY id', [owner, spare])).rows.map((row) => row.id);
    await assertIsolated(client, databaseName);
    // SET LOCAL restores automatically on both COMMIT and ROLLBACK. Table trigger
    // definitions/enabled flags never change; production runtime cannot set this GUC.
    await client.query("SET LOCAL session_replication_role = 'replica'");
    await client.query(`INSERT INTO public.idempotency_keys(user_id,key,request_hash,path)
      SELECT $1,md5($2 || n::text)::uuid,repeat('a',64),'/test-fixture' FROM generate_series(1,$3::integer) n`,
    [administrator, databaseName, transferCount]);
    await client.query(`INSERT INTO public.transfers(requested_by_user_id,idempotency_key_id,source_account_id,
      destination_account_id,amount_paise,status,posted_at,event_sequence,actor_user_id,actor_kind,action)
      SELECT $1,id,$2,($3::bigint[])[(id % cardinality($3::bigint[]) + 1)::integer],100,'posted',clock_timestamp(),1,$1,'admin','post'
      FROM public.idempotency_keys WHERE user_id=$1`, [administrator, system, destinationIds]);
    await client.query(`INSERT INTO public.ledger_entries(transfer_id,account_id,direction,amount_paise)
      SELECT id,source_account_id,'debit',amount_paise FROM public.transfers
      UNION ALL SELECT id,destination_account_id,'credit',amount_paise FROM public.transfers`);
    await client.query(`INSERT INTO public.transfer_status_events(transfer_id,sequence_number,from_status,to_status,action,actor_user_id,actor_kind)
      SELECT id,0,NULL,'pending','create',requested_by_user_id,'admin' FROM public.transfers
      UNION ALL SELECT id,1,'pending','posted','post',requested_by_user_id,'admin' FROM public.transfers`);
    await client.query('UPDATE public.accounts SET balance_paise=$2 WHERE id=$1', [system, (-BigInt(transferCount) * 100n).toString()]);
    await client.query(`UPDATE public.accounts a SET balance_paise=q.balance FROM
      (SELECT account_id,sum(amount_paise)::bigint AS balance FROM public.ledger_entries WHERE direction='credit' GROUP BY account_id) q
      WHERE a.id=q.account_id AND a.kind='user_wallet'`);
    await client.query(`UPDATE public.idempotency_keys k SET status='completed',response_status_code=201,
      response_content_type='application/json; charset=utf-8',completed_at=clock_timestamp(),
      response_body=convert_to(json_build_object('id',t.id::text,'status','posted','sourceAccountId',t.source_account_id::text,
        'destinationAccountId',t.destination_account_id::text,'amountPaise',t.amount_paise::text)::text,'UTF8')
      FROM public.transfers t WHERE t.idempotency_key_id=k.id`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK'); client.release(); released = true;
    await Promise.all([admin.end(), api.end(), worker.end()]); throw error;
  } finally { if (!released) client.release(); }
  return { databaseName, admin, api, worker, administrator, owner, system, wallet, spare, transferCount,
    async corrupt(operation: (client: PoolClient) => Promise<void>) {
      const connection = await admin.connect();
      try {
        await connection.query('BEGIN'); await assertIsolated(connection, databaseName);
        await connection.query("SET LOCAL session_replication_role = 'replica'");
        await operation(connection); await connection.query('COMMIT');
      } catch (error) { await connection.query('ROLLBACK'); throw error; }
      finally { connection.release(); }
    },
    async close() { await Promise.all([admin.end(), api.end(), worker.end()]); },
  };
}
async function assertIsolated(client: PoolClient, expected: string) {
  const row = (await client.query<{ name: string; superuser: boolean }>(
    'SELECT current_database() AS name, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser',
  )).rows[0]!;
  if (row.name !== expected || !/^wallet_m4_(test|benchmark)_[a-f0-9]{32}$/.test(row.name) || !row.superuser) {
    throw new Error('Administrative fixture access refused outside its fresh isolated test database');
  }
}
export type ReconciliationFixture = Awaited<ReturnType<typeof isolatedReconciliationFixture>>;
