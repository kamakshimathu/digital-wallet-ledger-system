import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { createPool } from '../../src/infrastructure/database/pool.js';
import { runMigrations } from '../../src/infrastructure/database/migrations.js';
import { provisionRuntimeLogins } from '../../src/infrastructure/database/runtimeLogins.js';
import { createTransferService, type TransferDatabase } from '../../src/services/transfer.service.js';
import type { TransferInput } from '../../src/domain/transfer.js';
import { getTestDatabaseUrl } from '../database-url.js';

export async function transferTestContext() {
  const url = getTestDatabaseUrl();
  if (!url) throw new Error('TEST_DATABASE_URL is required');
  const admin = createPool(url, 4);
  await runMigrations(admin);
  const password = randomUUID();
  const names = await provisionRuntimeLogins(admin, { api: password, worker: password }, `_test_${randomUUID().replaceAll('-', '')}`);
  const runtimeUrl = new URL(url);
  runtimeUrl.username = names.api;
  runtimeUrl.password = password;
  const api = createPool(runtimeUrl.toString(), 20);
  runtimeUrl.username = names.worker;
  const worker = createPool(runtimeUrl.toString(), 2);
  return { admin, api, worker, service: createTransferService(api), async close() { await Promise.all([admin.end(), api.end(), worker.end()]); } };
}
export type TransferTestContext = Awaited<ReturnType<typeof transferTestContext>>;

export async function createTestUser(client: PoolClient, role: 'user' | 'admin' = 'user') {
  return (await client.query<{ id: string }>(
    'INSERT INTO public.users(email, display_name, role) VALUES ($1, $2, $3) RETURNING id',
    [`${randomUUID()}@m2-test.invalid`, 'M2 test fixture', role],
  )).rows[0]!.id;
}
export async function createTestAccount(client: PoolClient, owner: string | null, normalSide = 'credit') {
  return (await client.query<{ id: string }>(
    `INSERT INTO public.accounts(owner_user_id, kind, system_code, name, normal_side)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [owner, owner ? 'user_wallet' : 'system', owner ? null : randomUUID(), 'M2 test fixture', normalSide],
  )).rows[0]!.id;
}

export async function transferFixture(context: TransferTestContext, initialPaise = '50000', destinationCount = 1) {
  const client = await context.api.connect();
  let administrator: string;
  let owner: string;
  let recipient: string;
  let system: string;
  let source: string;
  const destinations: string[] = [];
  try {
    await client.query('BEGIN');
    administrator = await createTestUser(client, 'admin');
    owner = await createTestUser(client);
    recipient = await createTestUser(client);
    system = await createTestAccount(client, null);
    source = await createTestAccount(client, owner);
    for (let i = 0; i < destinationCount; i++) destinations.push(await createTestAccount(client, recipient));
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
  const funding = await context.service.transfer({
    requestId: randomUUID(), principalUserId: administrator, sourceAccountId: system,
    destinationAccountId: source, amountPaise: initialPaise,
  });
  return { administrator, owner, recipient, system, source, destinations, funding };
}

export function transferRequest(fixture: Awaited<ReturnType<typeof transferFixture>>, overrides: Partial<TransferInput> = {}): TransferInput {
  return {
    requestId: randomUUID(), principalUserId: fixture.owner,
    sourceAccountId: fixture.source, destinationAccountId: fixture.destinations[0]!, amountPaise: '1000', ...overrides,
  };
}

export async function accountBalance(pool: Pool, id: string): Promise<string> {
  return (await pool.query<{ balance_paise: string }>('SELECT balance_paise FROM public.accounts WHERE id = $1', [id])).rows[0]!.balance_paise;
}

export interface QueryObservation {
  phase: 'before' | 'after';
  client: PoolClient;
  sql: string;
  values: unknown[] | undefined;
  result?: QueryResult;
}
/** Test-only instrumentation around real pg clients, never a production failure hook. */
export function observeDatabase(pool: Pool, observe: (event: QueryObservation) => void | Promise<void>): TransferDatabase {
  return {
    async connect() {
      const client = await pool.connect();
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') return async (sql: string, values?: unknown[]) => {
            await observe({ phase: 'before', client, sql, values });
            const result = await client.query(sql, values);
            await observe({ phase: 'after', client, sql, values, result });
            return result;
          };
          const value: unknown = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
}

export function barrier(parties: number) {
  let arrive = 0;
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
  const timeout = setTimeout(() => reject(new Error(`Barrier timed out: ${arrive}/${parties}`)), 10000).unref();
  return async () => {
    arrive++;
    if (arrive === parties) { clearTimeout(timeout); resolve(); }
    await ready;
  };
}
