import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { issueToken } from '../src/infrastructure/auth.js';
import { createReconciliationService } from '../src/services/reconciliation.service.js';
import { createReconciliationAdminService } from '../src/services/reconciliation-admin.service.js';
import { createPaymentService } from '../src/services/payment.service.js';
import { readReport } from '../src/repositories/reconciliation.repository.js';
import { createTransferService } from '../src/services/transfer.service.js';
import type { TransferDatabase } from '../src/services/transfer.service.js';
import { getTestDatabaseUrl } from './database-url.js';
import { observeDatabase } from './support/transfer-fixtures.js';
import { isolatedReconciliationFixture, type ReconciliationFixture } from './support/reconciliation-fixtures.js';

describe.skipIf(!getTestDatabaseUrl())('reconciliation on isolated real PostgreSQL databases', () => {
  const fixtures: ReconciliationFixture[] = [];
  const secret = randomUUID() + randomUUID();
  async function fixture(count = 10) { const f = await isolatedReconciliationFixture(count); fixtures.push(f); return f; }
  afterAll(async () => { await Promise.all(fixtures.map((f) => f.close())); });
  async function report(f: ReconciliationFixture, id: string) {
    const client = await f.worker.connect();
    try { return (await readReport(client, id))!; } finally { client.release(); }
  }
  function application(f: ReconciliationFixture, adminDatabase: TransferDatabase = f.api) {
    return createApp({ checkConnection: async () => {} }, { service: createPaymentService(f.api), secret },
      { service: createReconciliationAdminService(adminDatabase), secret });
  }
  const bearer = (id: string) => `Bearer ${issueToken(secret, id, Math.floor(Date.now() / 1000) + 300)}`;
  const post = (f: ReconciliationFixture, key = randomUUID(), user = f.administrator, body: object = {}) =>
    request(application(f)).post('/admin/reconciliation/run').set('Authorization', bearer(user)).set('Idempotency-Key', key).send(body);

  it('runs all five queries under one RR transaction and persists a healthy zero-issue report', async () => {
    const f = await fixture(); const trace: string[] = [];
    const service = createReconciliationService(observeDatabase(f.worker, (e) => { if (e.phase === 'before') trace.push(e.sql); }));
    const outcome = await service.run();
    expect(outcome.status).toBe('completed');
    if (!('reportId' in outcome)) throw new Error('Missing report ID');
    const saved = await report(f, outcome.reportId);
    expect(saved).toMatchObject({ status: 'completed', entryCount: '20', accountCount: '3', issueCount: '0', totalDebitPaise: '1000', totalCreditPaise: '1000', issues: [] });
    expect(saved.checkSummary).toMatchObject({ checkCounts: { global: 0, transfer: 0, balance: 0, overdraft: 0, orphan: 0 } });
    expect(trace[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ');
    expect(trace.some((sql) => sql.includes('FOR UPDATE NOWAIT'))).toBe(true);
    expect(trace.at(-1)).toBe('COMMIT');
  });
  it('reports all violations from exactly three injected problems across 10,000 transfers', async () => {
    const f = await fixture(10000);
    const ids = (await f.admin.query<{ id: string }>('SELECT id FROM public.transfers ORDER BY id LIMIT 2')).rows;
    const first = ids[0]!.id; const second = ids[1]!.id;
    await f.corrupt(async (client) => {
      await client.query("UPDATE public.ledger_entries SET amount_paise=101 WHERE transfer_id=$1 AND direction='debit'", [first]);
      await client.query("DELETE FROM public.ledger_entries WHERE transfer_id=$1 AND direction='credit'", [second]);
      await client.query('UPDATE public.accounts SET balance_paise=7 WHERE id=$1', [f.spare]);
    });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    const saved = await report(f, outcome.reportId);
    expect(saved).toMatchObject({ status: 'completed', entryCount: '19999', issueCount: '7', totalDebitPaise: '1000001', totalCreditPaise: '999900' });
    expect(saved.checkSummary).toMatchObject({ checkCounts: { global: 1, transfer: 2, balance: 3, overdraft: 0, orphan: 1 }, affectedAccountCount: 3, affectedTransferCount: 2 });
    const issues = saved.issues as { checkType: string; transferId: string | null; accountId: string | null }[];
    expect(issues.filter((i) => i.checkType === 'transfer_balance').map((i) => i.transferId).sort()).toEqual([first, second].sort());
    expect(issues.filter((i) => i.checkType === 'stored_balance').map((i) => i.accountId).sort()).toEqual([f.system, f.wallet, f.spare].sort());
    expect((await f.admin.query('SHOW session_replication_role')).rows[0]).toEqual({ session_replication_role: 'origin' });
    await expect(f.api.query('UPDATE public.ledger_entries SET amount_paise=1 WHERE transfer_id=$1', [first])).rejects.toMatchObject({ code: '42501' });
    await expect(f.admin.query('DELETE FROM public.ledger_entries WHERE transfer_id=$1', [first])).rejects.toMatchObject({ code: '23514' });
    await writeFile('docs/evidence/reconciliation-corruption.json', JSON.stringify({
      databaseName: f.databaseName, transferCount: 10000, injectedProblems: [
        { operation: 'modify one debit amount 100 -> 101', transferId: first, associatedAccountId: f.system },
        { operation: 'delete one credit entry', transferId: second, associatedAccountId: f.wallet },
        { operation: 'modify stored balance 0 -> 7', accountId: f.spare },
      ], underlyingInjectedProblemCount: 3, rawViolationCount: 7, report: saved,
    }, null, 2) + '\n');
  }, 60000);
  it('detects ledger-derived wallet overdrafts while allowing negative system balances', async () => {
    const f = await fixture();
    await f.corrupt(async (client) => { await client.query("UPDATE public.ledger_entries SET direction='debit',amount_paise=1001 WHERE id=(SELECT min(id) FROM public.ledger_entries WHERE direction='credit')"); });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    const saved = await report(f, outcome.reportId);
    expect((saved.issues as { checkType: string; accountId: string; actualPaise: string }[]).filter((i) => i.checkType === 'wallet_overdraft')).toEqual([
      expect.objectContaining({ accountId: f.wallet, actualPaise: '-101' }),
    ]);
  });
  it('detects posted transfers with zero entries', async () => {
    const f = await fixture();
    await f.corrupt(async (client) => { await client.query('DELETE FROM public.ledger_entries WHERE transfer_id=(SELECT min(id) FROM public.transfers)'); });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    expect((await report(f, outcome.reportId)).checkSummary).toMatchObject({ checkCounts: { orphan: 1 } });
  });
  it('detects dangling ledger transfer relationships without inserting invalid issue foreign keys', async () => {
    const f = await fixture();
    await f.corrupt(async (client) => { await client.query('DELETE FROM public.transfers WHERE id=(SELECT min(id) FROM public.transfers)'); });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    const saved = await report(f, outcome.reportId);
    expect((saved.issues as { checkType: string }[]).filter((i) => i.checkType === 'orphan_entry')).toHaveLength(2);
  });
  it('does not mistake held/rejected zero-entry lifecycle states for corruption', async () => {
    const f = await fixture();
    // Isolated fixture synthesizes valid terminal/nonposting shapes only; fraud is not implemented.
    await f.corrupt(async (client) => {
      await client.query('DELETE FROM public.ledger_entries');
      await client.query("UPDATE public.transfers SET status=CASE WHEN id % 2=0 THEN 'held' ELSE 'rejected' END,posted_at=NULL");
      await client.query('UPDATE public.accounts SET balance_paise=0');
    });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    expect((await report(f, outcome.reportId)).issueCount).toBe('0');
  });
  it('exits cleanly on actual NOWAIT contention and creates no duplicate report', async () => {
    const f = await fixture(); const first = await f.worker.connect();
    try {
      await first.query('BEGIN'); await first.query('SELECT id FROM public.job_locks WHERE job_name=$1 FOR UPDATE NOWAIT', ['nightly_reconciliation']);
      expect(await createReconciliationService(f.worker).run()).toEqual({ status: 'busy' });
      expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('0');
    } finally { await first.query('ROLLBACK'); first.release(); }
  });
  it('serializes two concurrent job executions with only the winner reporting', async () => {
    const f = await fixture(); let release!: () => void; let ready!: () => void;
    const held = new Promise<void>((r) => { ready = r; }); const proceed = new Promise<void>((r) => { release = r; });
    const observed = observeDatabase(f.worker, async (e) => { if (e.phase === 'after' && e.sql.includes('FOR UPDATE NOWAIT')) { ready(); await proceed; } });
    const first = createReconciliationService(observed).run();
    try { await held; expect(await createReconciliationService(f.worker).run()).toEqual({ status: 'busy' }); }
    finally { release(); }
    expect((await first).status).toBe('completed');
    expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('1');
  });
  it('holds one snapshot while a real transfer commits between checks', async () => {
    const f = await fixture(); let injected = false;
    const observed = observeDatabase(f.worker, async (e) => {
      if (!injected && e.phase === 'after' && e.sql.startsWith('SELECT $1::timestamptz AS snapshot_at')) {
        injected = true;
        await createTransferService(f.api).transfer({ requestId: randomUUID(), principalUserId: f.owner,
          sourceAccountId: f.wallet, destinationAccountId: f.spare, amountPaise: '100' });
      }
    });
    const first = await createReconciliationService(observed).run();
    if (!('reportId' in first)) throw new Error('Missing report');
    expect(await report(f, first.reportId)).toMatchObject({ entryCount: '20', issueCount: '0', totalDebitPaise: '1000' });
    const second = await createReconciliationService(f.worker).run();
    if (!('reportId' in second)) throw new Error('Missing report');
    expect(await report(f, second.reportId)).toMatchObject({ entryCount: '22', issueCount: '0', totalDebitPaise: '1100' });
  });
  it('rolls back partial issues and separately persists failure facts, then releases the lock', async () => {
    const f = await fixture(); await f.corrupt(async (c) => { await c.query('UPDATE public.accounts SET balance_paise=7 WHERE id=$1', [f.spare]); });
    let fault = false;
    const observed = observeDatabase(f.worker, (e) => {
      if (!fault && e.phase === 'after' && e.sql.startsWith('INSERT INTO public.reconciliation_issues')) { fault = true; throw Object.assign(new Error('Injected after real issue insert'), { code: 'TEST_FAILURE' }); }
    });
    const outcome = await createReconciliationService(observed).run();
    expect(outcome.status).toBe('failed');
    if (!('reportId' in outcome)) throw new Error('Missing report');
    expect(await report(f, outcome.reportId)).toMatchObject({ status: 'failed', errorCode: 'TEST_FAILURE', issueCount: null, entryCount: null, issues: [] });
    expect((await createReconciliationService(f.worker).run()).status).toBe('completed');
  });
  it('accepts and durably queues exactly one idempotent manual run with exact 202 replay', async () => {
    const f = await fixture(); const key = randomUUID();
    const first = await post(f, key); expect(first.status).toBe(202); expect(first.body.status).toBe('accepted');
    const replay = await post(f, key); expect(replay.status).toBe(202); expect(replay.text).toBe(first.text);
    expect((await post(f)).status).toBe(409);
    expect((await request(application(f)).get(first.body.statusUrl as string).set('Authorization', bearer(f.administrator))).body.status).toBe('running');
    const outcome = await createReconciliationService(f.worker).run(true);
    expect(outcome).toEqual({ status: 'completed', reportId: first.body.reportId });
    const completed = await request(application(f)).get(first.body.statusUrl as string).set('Authorization', bearer(f.administrator));
    expect(completed.status).toBe(200); expect(completed.body).toMatchObject({ status: 'completed', issueCount: '0', issues: [] });
    expect((await post(f, key)).text).toBe(first.text);
    expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('1');
  });
  it('authorizes both admin routes and requires UUID headers before admission', async () => {
    const f = await fixture(); const applicationInstance = application(f);
    expect((await post(f, randomUUID(), f.owner)).status).toBe(403);
    expect((await request(applicationInstance).post('/admin/reconciliation/run').set('Idempotency-Key', randomUUID()).send({})).status).toBe(401);
    for (const key of [undefined, 'invalid']) {
      const call = request(applicationInstance).post('/admin/reconciliation/run').set('Authorization', bearer(f.administrator));
      if (key) call.set('Idempotency-Key', key);
      expect((await call.send({})).status).toBe(400);
    }
    const accepted = await post(f);
    expect((await request(applicationInstance).get(accepted.body.statusUrl as string).set('Authorization', bearer(f.owner))).status).toBe(403);
    expect((await request(applicationInstance).get(accepted.body.statusUrl as string)).status).toBe(401);
  });
  it('returns 422 across operation identity and caches validation errors without accepting a run', async () => {
    const f = await fixture(); const key = randomUUID();
    const invalid = await post(f, key, f.administrator, { unsupported: true }); expect(invalid.status).toBe(400);
    expect((await post(f, key, f.administrator, { unsupported: true })).text).toBe(invalid.text);
    expect((await post(f, key)).status).toBe(422);
    const payment = await request(application(f)).post('/transfers').set('Authorization', bearer(f.administrator)).set('Idempotency-Key', key)
      .send({ sourceAccountId: f.wallet, destinationAccountId: f.spare, amountPaise: '100' });
    expect(payment.status).toBe(422);
    expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('0');
  });
  it('does not return 202 while the execution lock is held', async () => {
    const f = await fixture(); const lock = await f.worker.connect();
    try {
      await lock.query('BEGIN'); await lock.query('SELECT id FROM public.job_locks FOR UPDATE NOWAIT');
      const result = await post(f); expect(result.status).toBe(409); expect(result.headers['retry-after']).toBe('1');
      expect((await f.admin.query('SELECT count(*)::text AS count FROM public.idempotency_keys WHERE path=$1', ['/admin/reconciliation/run'])).rows[0]!.count).toBe('0');
    } finally { await lock.query('ROLLBACK'); lock.release(); }
  });
  it('uses a completed snapshot on the same UTC day to avoid duplicate nightly reports', async () => {
    const f = await fixture(); const service = createReconciliationService(f.worker);
    expect((await service.run()).status).toBe('completed');
    expect(await service.run(false, new Date().toISOString().slice(0, 10))).toEqual({ status: 'idle' });
    expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('1');
  });
  it('keeps a queued report ID and empty check results when execution fails', async () => {
    const f = await fixture(); const accepted = await post(f);
    const observed = observeDatabase(f.worker, (e) => {
      if (e.phase === 'before' && e.sql.startsWith('SELECT $1::timestamptz AS snapshot_at')) throw Object.assign(new Error('Query failed'), { code: 'TEST_QUERY_FAILURE' });
    });
    expect(await createReconciliationService(observed).run(true)).toEqual({ status: 'failed', reportId: accepted.body.reportId });
    expect(await report(f, accepted.body.reportId as string)).toMatchObject({ status: 'failed', issueCount: null, entryCount: null, issues: [] });
  });
  it('recovers an accepted admission after its COMMIT acknowledgement is lost', async () => {
    const f = await fixture(); const key = randomUUID();
    const observed = observeDatabase(f.api, (e) => { if (e.phase === 'after' && e.sql === 'COMMIT') throw new Error('Lost admission acknowledgement'); });
    const first = await request(application(f, observed)).post('/admin/reconciliation/run').set('Authorization', bearer(f.administrator)).set('Idempotency-Key', key).send({});
    expect(first.status).toBe(503); expect(first.body.code).toBe('COMMIT_OUTCOME_UNKNOWN');
    const replay = await post(f, key); expect(replay.status).toBe(202);
    expect((await f.admin.query('SELECT count(*)::text AS count FROM public.reconciliation_reports')).rows[0]!.count).toBe('1');
  });
  it('does not overwrite completed results after an uncertain reporting COMMIT', async () => {
    const f = await fixture();
    const observed = observeDatabase(f.worker, (e) => { if (e.phase === 'after' && e.sql === 'COMMIT') throw new Error('Lost report acknowledgement'); });
    await expect(createReconciliationService(observed).run()).rejects.toThrow('Lost report acknowledgement');
    const rows = (await f.admin.query('SELECT status,issue_count FROM public.reconciliation_reports')).rows;
    expect(rows).toEqual([{ status: 'completed', issue_count: '0' }]);
  });
  it('fails explicitly if aggregate monetary totals exceed the existing BIGINT report columns', async () => {
    const f = await fixture();
    await f.corrupt(async (client) => { await client.query("UPDATE public.ledger_entries SET amount_paise=9223372036854775807 WHERE id=(SELECT min(id) FROM public.ledger_entries WHERE direction='debit')"); });
    const outcome = await createReconciliationService(f.worker).run();
    if (!('reportId' in outcome)) throw new Error('Missing report');
    expect(await report(f, outcome.reportId)).toMatchObject({ status: 'failed', errorCode: 'REPORT_TOTAL_OVERFLOW', totalDebitPaise: null, issueCount: null, issues: [] });
  });
});
