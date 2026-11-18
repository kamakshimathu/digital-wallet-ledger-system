import { mkdir, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TransferError } from '../src/domain/transfer.js';
import { createTransferService } from '../src/services/transfer.service.js';
import { getTestDatabaseUrl } from './database-url.js';
import {
  accountBalance, barrier, observeDatabase, transferFixture, transferRequest, transferTestContext, type TransferTestContext,
} from './support/transfer-fixtures.js';

describe.skipIf(!getTestDatabaseUrl())('20 consecutive real concurrent stampedes', () => {
  let context: TransferTestContext;
  beforeAll(async () => { context = await transferTestContext(); }, 30000);
  afterAll(async () => { await context?.close(); });

  it('submits 100 concurrent requests per run: exactly 50 post and 50 lack funds', async () => {
    const evidence: { generatedAt: string; concurrency: number; connectionPoolMax: number; runs: unknown[] } = {
      generatedAt: new Date().toISOString(), concurrency: 100, connectionPoolMax: 20, runs: [],
    };
    await mkdir('docs/evidence', { recursive: true });
    for (let run = 1; run <= 20; run++) {
      const fixture = await transferFixture(context, '50000', 100);
      const requests = Array.from({ length: 100 }, (_, index) => transferRequest(fixture, { destinationAccountId: fixture.destinations[index]! }));
      const firstWave = barrier(20);
      const backends = new Set<number>();
      let started = 0;
      const service = createTransferService(observeDatabase(context.api, async (event) => {
        if (event.phase === 'after' && event.sql.startsWith('BEGIN')) {
          backends.add((await event.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
          if (++started <= 20) await firstWave();
        }
      }));
      const monitor = await context.admin.connect();
      let observing = true;
      let minimum = 50000n;
      let samples = 0;
      const sampling = (async () => {
        while (observing) {
          const balance = BigInt((await monitor.query<{ balance_paise: string }>('SELECT balance_paise FROM accounts WHERE id = $1', [fixture.source])).rows[0]!.balance_paise);
          if (balance < minimum) minimum = balance;
          samples++;
        }
      })();
      const began = performance.now();
      let outcomes: PromiseSettledResult<Awaited<ReturnType<typeof service.transfer>>>[];
      try {
        // All 100 promises are submitted together; none is awaited in a sequential request loop.
        outcomes = await Promise.allSettled(requests.map((request) => service.transfer(request)));
      } finally {
        observing = false;
        try { await sampling; } finally { monitor.release(); }
      }
      const successes = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
      const insufficient = failures.filter((outcome) => outcome.reason instanceof TransferError && outcome.reason.code === 'INSUFFICIENT_FUNDS');
      const unexpected = failures.filter((outcome) => !(outcome.reason instanceof TransferError && outcome.reason.code === 'INSUFFICIENT_FUNDS'))
        .map((outcome) => ({ code: String((outcome.reason as { code?: unknown })?.code ?? 'UNKNOWN'), message: String((outcome.reason as { message?: unknown })?.message ?? outcome.reason) }));
      const requestKeys = requests.map((request) => request.requestId);
      const postings = await context.api.query<{ id: string; status: string; entry_count: number; debit: string; credit: string }>(
        `SELECT t.id, t.status, count(e.id)::int AS entry_count,
          coalesce(sum(e.amount_paise) FILTER (WHERE e.direction='debit'),0)::text AS debit,
          coalesce(sum(e.amount_paise) FILTER (WHERE e.direction='credit'),0)::text AS credit
         FROM transfers t JOIN idempotency_keys k ON k.id=t.idempotency_key_id
         LEFT JOIN ledger_entries e ON e.transfer_id=t.id
         WHERE k.user_id=$1 AND k.key=ANY($2::uuid[]) GROUP BY t.id ORDER BY t.id`,
        [fixture.owner, requestKeys],
      );
      const metadata = await context.api.query('SELECT count(*) FROM idempotency_keys WHERE user_id=$1 AND key=ANY($2::uuid[])', [fixture.owner, requestKeys]);
      const destinations = await context.api.query<{ balance_paise: string }>('SELECT balance_paise FROM accounts WHERE id=ANY($1::bigint[])', [fixture.destinations]);
      const finalBalance = await accountBalance(context.api, fixture.source);
      if (BigInt(finalBalance) < minimum) minimum = BigInt(finalBalance);
      const fixtureTotals = await context.api.query<{ debit: string; credit: string }>(
        `SELECT coalesce(sum(amount_paise) FILTER (WHERE direction='debit'),0)::text AS debit,
          coalesce(sum(amount_paise) FILTER (WHERE direction='credit'),0)::text AS credit
         FROM ledger_entries WHERE transfer_id=ANY($1::bigint[])`, [[fixture.funding.id, ...postings.rows.map((row) => row.id)]],
      );
      const result = {
        run, successful: successes.length, insufficientFunds: insufficient.length, unexpectedErrors: unexpected,
        finalSourcePaise: finalBalance, minimumObservedSourcePaise: minimum.toString(), balanceSamples: samples,
        distinctBackendSessions: backends.size, postedTransfers: postings.rowCount,
        committedRequestRecords: metadata.rows[0].count,
        uniqueTransferIds: new Set(postings.rows.map((row) => row.id)).size,
        ledgerEntries: postings.rows.reduce((sum, row) => sum + row.entry_count, 0),
        everyTransferBalanced: postings.rows.every((row) => row.status === 'posted' && row.entry_count >= 2 && row.debit === row.credit),
        outgoingDebitPaise: postings.rows.reduce((sum, row) => sum + BigInt(row.debit), 0n).toString(),
        outgoingCreditPaise: postings.rows.reduce((sum, row) => sum + BigInt(row.credit), 0n).toString(),
        destinationTotalPaise: destinations.rows.reduce((sum, row) => sum + BigInt(row.balance_paise), 0n).toString(),
        negativeDestinationCount: destinations.rows.filter((row) => BigInt(row.balance_paise) < 0n).length,
        creditedDestinationCount: destinations.rows.filter((row) => row.balance_paise === '1000').length,
        fixtureTotalsIncludingFunding: fixtureTotals.rows[0],
        elapsedMs: Math.round(performance.now() - began),
      };
      evidence.runs.push(result);
      await writeFile('docs/evidence/stampede.json', JSON.stringify(evidence, null, 2) + '\n');
      console.info(`Stampede ${run}: ${result.successful} posted, ${result.insufficientFunds} insufficient, ${unexpected.length} unexpected, balance ${finalBalance}, ${backends.size} sessions`);
      expect(result).toMatchObject({
        successful: 50, insufficientFunds: 50, unexpectedErrors: [], finalSourcePaise: '0',
        postedTransfers: 50, committedRequestRecords: '50', uniqueTransferIds: 50, ledgerEntries: 100,
        everyTransferBalanced: true, outgoingDebitPaise: '50000', outgoingCreditPaise: '50000',
        destinationTotalPaise: '50000', negativeDestinationCount: 0, creditedDestinationCount: 50,
        fixtureTotalsIncludingFunding: { debit: '100000', credit: '100000' },
      });
      expect(minimum).toBeGreaterThanOrEqual(0n);
      expect(backends.size).toBe(20);
      expect(samples).toBeGreaterThan(0);
    }
    expect(evidence.runs).toHaveLength(20);
  }, 180000);
});
