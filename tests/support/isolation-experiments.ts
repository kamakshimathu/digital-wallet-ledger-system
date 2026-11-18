import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { compareAccountIds, type TransferInput, type TransferReceipt } from '../../src/domain/transfer.js';
import { createTransferService } from '../../src/services/transfer.service.js';
import {
  completeInternalRequest, findPrincipal, insertInternalRequest, insertLedgerEntry,
  insertTransfer, lockAccount, markTransferPosted,
} from '../../src/repositories/transfer.repository.js';
import { barrier, createTestAccount, transferFixture, type TransferTestContext } from './transfer-fixtures.js';

export interface SqlObservation {
  submitted: number;
  completed?: number;
  session: string;
  sql: string;
  parameters: unknown[];
  rows?: unknown[];
  error?: { code: string; message: string; detail?: string; hint?: string };
}
export function errorEvidence(error: unknown) {
  const value = error as { code?: string; message?: string; detail?: string; hint?: string };
  return { code: value.code ?? 'UNKNOWN', message: value.message ?? String(error),
    ...(value.detail ? { detail: value.detail } : {}), ...(value.hint ? { hint: value.hint } : {}) };
}
function recordSessions() {
  const trace: SqlObservation[] = [];
  let order = 0;
  return {
    trace,
    session(name: string, client: PoolClient): PoolClient {
      return new Proxy(client, {
        get(target, property) {
          if (property === 'release') return () => {}; // Pinned sessions are released by the experiment owner.
          if (property === 'query') return async (sql: string, parameters: unknown[] = []) => {
            const event: SqlObservation = { submitted: ++order, session: name, sql, parameters };
            trace.push(event);
            try {
              const result = await target.query(sql, parameters);
              event.rows = result.rows;
              event.completed = ++order;
              return result;
            } catch (error) { event.error = errorEvidence(error); event.completed = ++order; throw error; }
          };
          const value: unknown = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
}
async function cleanup(clients: PoolClient[]) {
  for (const client of clients) {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}

export async function snapshotExperiment(context: TransferTestContext, isolation: 'READ COMMITTED' | 'REPEATABLE READ', join = false) {
  const fixture = await transferFixture(context);
  const realA = await context.api.connect();
  const realB = await context.api.connect();
  const recorder = recordSessions();
  const a = recorder.session('A', realA);
  const b = recorder.session('B', realB);
  try {
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const sql = join
      ? 'SELECT a.balance_paise, u.display_name FROM public.accounts a JOIN public.users u ON u.id=a.owner_user_id WHERE a.id=$1'
      : 'SELECT balance_paise FROM public.accounts WHERE id=$1';
    await a.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    const first = (await a.query(sql, [fixture.source])).rows[0] as { balance_paise: string };
    const serviceB = createTransferService({ async connect() { return b; } });
    await serviceB.transfer({
      requestId: randomUUID(), principalUserId: fixture.owner,
      sourceAccountId: fixture.source, destinationAccountId: fixture.destinations[0], amountPaise: '10000',
    });
    const second = (await a.query(sql, [fixture.source])).rows[0] as { balance_paise: string };
    await a.query('COMMIT');
    const outside = (await a.query(sql, [fixture.source])).rows[0] as { balance_paise: string };
    return { isolation, join, pidA, pidB, sourceAccountId: fixture.source,
      firstReadPaise: first.balance_paise, secondReadPaise: second.balance_paise,
      afterCommitPaise: outside.balance_paise, trace: recorder.trace };
  } finally { await cleanup([realA, realB]); }
}

/** Test SQL in an already-open experiment transaction, not a production engine entry point. */
async function stagePosting(client: PoolClient, input: TransferInput) {
  for (const id of [input.sourceAccountId, input.destinationAccountId].sort(compareAccountIds)) await lockAccount(client, id);
  const principal = await findPrincipal(client, input.principalUserId);
  if (!principal) throw new Error('Experiment principal missing');
  const requestId = await insertInternalRequest(client, input, createHash('sha256').update(JSON.stringify(input)).digest('hex'));
  const id = await insertTransfer(client, input, requestId, principal.role);
  for (const entry of [
    { accountId: input.sourceAccountId, direction: 'debit' as const, amountPaise: input.amountPaise },
    { accountId: input.destinationAccountId, direction: 'credit' as const, amountPaise: input.amountPaise },
  ].sort((left, right) => compareAccountIds(left.accountId, right.accountId))) await insertLedgerEntry(client, id, entry);
  await markTransferPosted(client, id);
  const receipt: TransferReceipt = { id, status: 'posted', sourceAccountId: input.sourceAccountId,
    destinationAccountId: input.destinationAccountId, amountPaise: input.amountPaise };
  await completeInternalRequest(client, requestId, receipt);
}

export async function writeSkewExperiment(context: TransferTestContext, isolation: 'REPEATABLE READ' | 'SERIALIZABLE') {
  const fixture = await transferFixture(context, '10000');
  await context.service.transfer({ requestId: randomUUID(), principalUserId: fixture.administrator,
    sourceAccountId: fixture.system, destinationAccountId: fixture.destinations[0], amountPaise: '10000' });
  const setup = await context.api.connect();
  let sinkA: string;
  let sinkB: string;
  try { sinkA = await createTestAccount(setup, null); sinkB = await createTestAccount(setup, null); }
  finally { setup.release(); }
  const realA = await context.api.connect();
  const realB = await context.api.connect();
  const recorder = recordSessions();
  const a = recorder.session('A', realA);
  const b = recorder.session('B', realB);
  try {
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    await a.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    await b.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    const reserveSql = 'SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[])';
    const accountIds = [fixture.source, fixture.destinations[0]!];
    const readA = (await a.query(reserveSql, [accountIds])).rows[0].reserve_paise as string;
    const readB = (await b.query(reserveSql, [accountIds])).rows[0].reserve_paise as string;
    if (BigInt(readA) < 20000n || BigInt(readB) < 20000n) throw new Error('Shared reserve fixture invalid');
    // Hypothetical aggregate policy: leave at least 10000 paise across both wallets.
    // Each transaction reads the pair but writes a different wallet and different sink.
    await stagePosting(a, { requestId: randomUUID(), principalUserId: fixture.owner,
      sourceAccountId: fixture.source, destinationAccountId: sinkA, amountPaise: '10000' });
    await a.query('COMMIT');
    let preventedError: ReturnType<typeof errorEvidence> | null = null;
    try {
      await stagePosting(b, { requestId: randomUUID(), principalUserId: fixture.recipient,
        sourceAccountId: fixture.destinations[0]!, destinationAccountId: sinkB, amountPaise: '10000' });
      await b.query('COMMIT');
    } catch (error) {
      preventedError = errorEvidence(error);
      await b.query('ROLLBACK');
      if (preventedError.code !== '40001') throw error;
    }
    const final = (await a.query(reserveSql, [accountIds])).rows[0].reserve_paise as string;
    return { isolation, pidA, pidB, accountIds, readA, readB, finalReservePaise: final, preventedError,
      transactionA: 'committed', transactionB: preventedError ? 'rolled_back' : 'committed', trace: recorder.trace };
  } finally { await cleanup([realA, realB]); }
}

export async function unsafeLostUpdateExperiment(context: TransferTestContext) {
  const schema = `m2_unsafe_${randomUUID().replaceAll('-', '')}`;
  if (!/^m2_unsafe_[0-9a-f]+$/.test(schema)) throw new Error('Unsafe lab identifier');
  // Separate test-only schema. Public financial tables, roles and triggers are untouched.
  await context.admin.query(`CREATE SCHEMA "${schema}"`);
  await context.admin.query(`CREATE TABLE "${schema}".accounts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, balance_paise BIGINT NOT NULL CHECK (balance_paise>=0))`);
  await context.admin.query(`CREATE TABLE "${schema}".transfers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_account_id BIGINT NOT NULL REFERENCES "${schema}".accounts(id),
    destination_account_id BIGINT NOT NULL REFERENCES "${schema}".accounts(id), amount_paise BIGINT NOT NULL CHECK (amount_paise>0))`);
  const initial = await context.admin.query<{ id: string }>(`INSERT INTO "${schema}".accounts(balance_paise) VALUES (50000),(0),(0) RETURNING id`);
  const source = initial.rows[0]!.id;
  const destinationA = initial.rows[1]!.id;
  const destinationB = initial.rows[2]!.id;
  const initialTotal = (await context.admin.query(`SELECT sum(balance_paise)::text AS total FROM "${schema}".accounts`)).rows[0].total as string;
  const realA = await context.admin.connect();
  const realB = await context.admin.connect();
  const realObserver = await context.admin.connect();
  const recorder = recordSessions();
  const a = recorder.session('A', realA);
  const b = recorder.session('B', realB);
  const observer = recorder.session('observer', realObserver);
  const bothRead = barrier(2);
  let aUpdated!: () => void;
  let bSubmitted!: () => void;
  const updatedA = new Promise<void>((resolve) => { aUpdated = resolve; });
  const submittedB = new Promise<void>((resolve) => { bSubmitted = resolve; });
  try {
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    let readA = '';
    let readB = '';
    let observedBlockers: number[] = [];
    const tasks = [
      (async () => {
        await a.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        readA = (await a.query(`SELECT balance_paise FROM "${schema}".accounts WHERE id=$1`, [source])).rows[0].balance_paise as string;
        if (BigInt(readA) < 40000n) throw new Error('Unaffordable unsafe fixture');
        await bothRead();
        await a.query(`UPDATE "${schema}".accounts SET balance_paise=$2 WHERE id=$1`, [source, (BigInt(readA)-40000n).toString()]);
        aUpdated();
        await submittedB;
        const began = performance.now();
        do {
          observedBlockers = (await observer.query('SELECT pg_blocking_pids($1) AS blockers', [pidB])).rows[0].blockers as number[];
        } while (!observedBlockers.includes(pidA) && performance.now()-began < 2000);
        if (!observedBlockers.includes(pidA)) throw new Error('Did not observe competing update waiting on A');
        await a.query(`UPDATE "${schema}".accounts SET balance_paise=balance_paise+$2 WHERE id=$1`, [destinationA, '40000']);
        await a.query(`INSERT INTO "${schema}".transfers(source_account_id,destination_account_id,amount_paise) VALUES($1,$2,$3)`, [source,destinationA,'40000']);
        await a.query('COMMIT');
      })(),
      (async () => {
        await b.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        readB = (await b.query(`SELECT balance_paise FROM "${schema}".accounts WHERE id=$1`, [source])).rows[0].balance_paise as string;
        if (BigInt(readB) < 40000n) throw new Error('Unaffordable unsafe fixture');
        await bothRead();
        await updatedA;
        const blocked = b.query(`UPDATE "${schema}".accounts SET balance_paise=$2 WHERE id=$1`, [source, (BigInt(readB)-40000n).toString()]);
        bSubmitted();
        await blocked;
        await b.query(`UPDATE "${schema}".accounts SET balance_paise=balance_paise+$2 WHERE id=$1`, [destinationB,'40000']);
        await b.query(`INSERT INTO "${schema}".transfers(source_account_id,destination_account_id,amount_paise) VALUES($1,$2,$3)`, [source,destinationB,'40000']);
        await b.query('COMMIT');
      })(),
    ];
    await Promise.all(tasks);
    const balances = (await observer.query(`SELECT id,balance_paise FROM "${schema}".accounts ORDER BY id`)).rows as { id: string; balance_paise: string }[];
    const transfers = (await observer.query(`SELECT count(*) AS count,sum(amount_paise)::text AS amount FROM "${schema}".transfers`)).rows[0] as { count: string; amount: string };
    const total = balances.reduce((sum, row) => sum+BigInt(row.balance_paise),0n).toString();
    return { schema, pidA, pidB, readA, readB, initialTotalPaise: initialTotal,
      finalTotalPaise: total, balances, transfers, observedBlockers, createdPaise: (BigInt(total)-BigInt(initialTotal)).toString(), trace: recorder.trace };
  } finally { await cleanup([realA,realB,realObserver]); }
}
