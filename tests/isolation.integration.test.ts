import { mkdir, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getTestDatabaseUrl } from './database-url.js';
import { snapshotExperiment, unsafeLostUpdateExperiment, writeSkewExperiment } from './support/isolation-experiments.js';
import { transferTestContext, type TransferTestContext } from './support/transfer-fixtures.js';

async function save(name: string, value: unknown) {
  await mkdir('docs/evidence', { recursive: true });
  await writeFile(`docs/evidence/${name}.json`, JSON.stringify({ observedAt: new Date().toISOString(), result: value }, null, 2)+'\n');
}

describe.skipIf(!getTestDatabaseUrl())('two-session PostgreSQL isolation and unsafe laboratory', () => {
  let context: TransferTestContext;
  beforeAll(async () => { context = await transferTestContext(); }, 30000);
  afterAll(async () => { await context?.close(); });

  it('records READ COMMITTED changing snapshots after a real committed transfer', async () => {
    const result = await snapshotExperiment(context, 'READ COMMITTED');
    await save('read-committed',result);
    expect(result.pidA).not.toBe(result.pidB);
    expect(result).toMatchObject({ firstReadPaise:'50000', secondReadPaise:'40000', afterCommitPaise:'40000' });
  });
  it('records REPEATABLE READ retaining the snapshot until transaction end', async () => {
    const result = await snapshotExperiment(context, 'REPEATABLE READ');
    await save('repeatable-read',result);
    expect(result.pidA).not.toBe(result.pidB);
    expect(result).toMatchObject({ firstReadPaise:'50000', secondReadPaise:'50000', afterCommitPaise:'40000' });
  });
  it('records REPEATABLE READ retaining the snapshot across an accounts/users JOIN', async () => {
    const result = await snapshotExperiment(context, 'REPEATABLE READ', true);
    await save('repeatable-read-join',result);
    expect(result.pidA).not.toBe(result.pidB);
    expect(result).toMatchObject({ firstReadPaise:'50000', secondReadPaise:'50000', afterCommitPaise:'40000' });
  });
  it('contrasts real write skew under REPEATABLE READ with a SERIALIZABLE read/write-dependency rejection', async () => {
    const control = await writeSkewExperiment(context,'REPEATABLE READ');
    const serializable = await writeSkewExperiment(context,'SERIALIZABLE');
    await save('serializable',{ control, serializable });
    expect(control.pidA).not.toBe(control.pidB);
    expect(serializable.pidA).not.toBe(serializable.pidB);
    expect(control).toMatchObject({ readA:'20000',readB:'20000',finalReservePaise:'0',preventedError:null,transactionB:'committed' });
    expect(serializable).toMatchObject({ readA:'20000',readB:'20000',finalReservePaise:'10000',preventedError:{ code:'40001' },transactionB:'rolled_back' });
    expect(serializable.preventedError!.message).toContain('read/write dependencies');
  });
  it('reproduces a real lost update only in an isolated test schema', async () => {
    const result = await unsafeLostUpdateExperiment(context);
    await save('unsafe-lost-update',result);
    expect(result.pidA).not.toBe(result.pidB);
    expect(result.observedBlockers).toContain(result.pidA);
    expect(result).toMatchObject({ readA:'50000',readB:'50000',initialTotalPaise:'50000',finalTotalPaise:'90000',createdPaise:'40000',transfers:{ count:'2',amount:'80000' } });
    expect(result.balances.map((row) => row.balance_paise)).toEqual(['10000','40000','40000']);
  });
});
