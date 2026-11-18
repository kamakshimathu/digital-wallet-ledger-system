import { mkdir, readFile, writeFile } from 'node:fs/promises';

async function evidence(name) {
  return JSON.parse(await readFile(`docs/evidence/${name}.json`, 'utf8'));
}
function parameter(value) {
  if (value && typeof value === 'object' && value.type === 'Buffer') {
    return `bytea hex: ${value.data.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  return value;
}
function sqlTrace(result) {
  return result.trace.map((event) => {
    const outcome = event.error
      ? `-- ERROR ${event.error.code}: ${event.error.message}\n${event.error.detail ? `-- DETAIL: ${event.error.detail}\n` : ''}${event.error.hint ? `-- HINT: ${event.error.hint}\n` : ''}`
      : `-- rows: ${JSON.stringify(event.rows)}\n`;
    return `-- submitted ${event.submitted}, completed ${event.completed}; session ${event.session}\n${event.sql.trim()};\n-- bind: ${JSON.stringify(event.parameters.map(parameter))}\n${outcome}`;
  }).join('\n');
}
function detail(result) {
  return `<details>\n<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>\n\n\`\`\`sql\n${sqlTrace(result)}\`\`\`\n\n</details>\n`;
}

const rc = await evidence('read-committed');
const rr = await evidence('repeatable-read');
const join = await evidence('repeatable-read-join');
const serial = await evidence('serializable');
const unsafeFile = await evidence('unsafe-lost-update');
const stampede = await evidence('stampede');
if (stampede.runs.length !== 20) throw new Error('Need evidence for all 20 runs before rendering');

const isolation = `# PostgreSQL isolation: observed two-session experiments

These are captured database results, not hypothetical transcripts. Run \`npm run test:experiments\` and \`npm run test:stampede\` with a dedicated TEST_DATABASE_URL, then \`npm run docs:concurrency\` to regenerate both reports. Source: tests/isolation.integration.test.ts and tests/support/isolation-experiments.ts. JSON evidence lives in docs/evidence. Snapshot runs modify real public accounts through the restricted transfer engine and unchanged ledger triggers; they do not write balance_paise directly.

Each experiment pins two separate PostgreSQL clients and records pg_backend_pid(). The ordered trace records query submission/completion counters, actual SQL, actual bind values and returned rows/errors. Bind comments correspond to pg parameters; use prepared statements or substitute properly quoted values when replaying in psql. BYTEA bind values are rendered as hex. Fixture creation/funding happens before the traced sessions. Money below is integer paise.

| Scenario | Session A PID | Session B PID | A first read | A read after B commits | A read after its own COMMIT |
| --- | --- | --- | --- | --- | --- |
| READ COMMITTED | ${rc.result.pidA} | ${rc.result.pidB} | ${rc.result.firstReadPaise} | ${rc.result.secondReadPaise} | ${rc.result.afterCommitPaise} |
| REPEATABLE READ | ${rr.result.pidA} | ${rr.result.pidB} | ${rr.result.firstReadPaise} | ${rr.result.secondReadPaise} | ${rr.result.afterCommitPaise} |
| REPEATABLE READ with JOIN | ${join.result.pidA} | ${join.result.pidB} | ${join.result.firstReadPaise} | ${join.result.secondReadPaise} | ${join.result.afterCommitPaise} |

## 1. READ COMMITTED

Observed at ${rc.observedAt}. A begins READ COMMITTED and reads source account ${rc.result.sourceAccountId}. B begins its own transaction, locks accounts, posts 10000 paise with balanced ledger entries, saves required request metadata and commits. A reads again before committing. Its second statement sees B's committed balance. No dirty read is involved.

${detail(rc.result)}
## 2. REPEATABLE READ

Observed at ${rr.observedAt}. The same schedule uses source ${rr.result.sourceAccountId}. A's ordinary SELECT retains the transaction snapshot established by its first data query, so the second read stays ${rr.result.secondReadPaise} despite B's commit. After A commits, a new statement sees ${rr.result.afterCommitPaise}. This is a read experiment; it does not imply stale-snapshot writes are always allowed.

${detail(rr.result)}
## 3. SERIALIZABLE: prevent write skew, not just a same-row update conflict

Two wallets each begin with 10000 paise. The hypothetical shared policy is to retain at least 10000 across the pair. Both transactions read the pair's sum before either writes, then each withdraws 10000 from a different wallet into a different system account. There are no shared sink writes. Every individual wallet remains nonnegative and every journal is balanced, so local CHECKs alone cannot enforce this cross-wallet policy.

Control at REPEATABLE READ: A read ${serial.result.control.readA}, B read ${serial.result.control.readB}; both committed and the pair ended at ${serial.result.control.finalReservePaise}. This is genuine aggregate-policy write skew, not a negative-wallet anomaly.

SERIALIZABLE: A PID ${serial.result.serializable.pidA}, B PID ${serial.result.serializable.pidB}; both read ${serial.result.serializable.readA}. A committed, B ${serial.result.serializable.transactionB}, and the final reserve was ${serial.result.serializable.finalReservePaise}.

Actual PostgreSQL error:

\`\`\`text
SQLSTATE ${serial.result.serializable.preventedError?.code}
${serial.result.serializable.preventedError?.message}
${serial.result.serializable.preventedError?.detail}
${serial.result.serializable.preventedError?.hint}
\`\`\`

The error is captured where PostgreSQL actually raised it in the trace. SSI detects the read/write dependency cycle; it does not merely acquire more account locks. A whole-transaction retry can be appropriate for serializable workflows, but external effects and uncertain COMMIT outcomes require idempotency. The M2 internal engine performs no automatic retries.

### REPEATABLE READ control transcript

${detail(serial.result.control)}
### SERIALIZABLE transcript

${detail(serial.result.serializable)}
## 4. REPEATABLE READ with a JOIN

Observed at ${join.observedAt}. The query joins accounts to users on owner_user_id. The account balance remains ${join.result.secondReadPaise} within A and becomes ${join.result.afterCommitPaise} after COMMIT. A JOIN does not opt individual tables out of the transaction snapshot. The owner row is present in both reads; the changed financial value is the account balance.

${detail(join.result)}
## Implementation choice

The implemented fixed-account transfer uses READ COMMITTED plus ascending FOR UPDATE locks on every affected account and an explicit re-read while those locks remain held. Its affordability predicates concern those locked rows. It does not claim to enforce arbitrary aggregate/window policies such as this write-skew example; future fraud predicates need their own concurrency design. SERIALIZABLE offers broader anomaly detection with additional bookkeeping and possible 40001 transaction aborts.

PostgreSQL 17 primary references: [transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html), [explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html). The transcripts are local experimental evidence.
`;

const unsafe = unsafeFile.result;
const rows = stampede.runs.map((run) => `| ${run.run} | ${run.successful} | ${run.insufficientFunds} | ${run.unexpectedErrors.length} | ${run.finalSourcePaise} | ${run.outgoingDebitPaise} | ${run.outgoingCreditPaise} | ${run.distinctBackendSessions} | ${run.everyTransferBalanced} | ${run.elapsedMs} |`).join('\n');
const concurrency = `# Unsafe versus safe transfers: observed concurrency

Reproduce with a dedicated TEST_DATABASE_URL: \`npm run test:experiments\`, \`npm run test:stampede\`, then \`npm run docs:concurrency\`. Evidence contains real database observations and complete SQL, not invented outputs. No unsafe code is imported by src/ or exposed through API routes.

## Unsafe lost update

Observed at ${unsafeFile.observedAt} using separate PIDs ${unsafe.pidA} and ${unsafe.pidB}. Test schema: ${unsafe.schema}. The laboratory has its own accounts/transfers tables with positive-money and nonnegative-balance checks. It has no production ledger/projection protections. Public financial tables, their privileges and triggers are untouched; only a dedicated test database is used.

Both transactions read ${unsafe.readA} paise, check affordability in application code, and approve a 40000-paise outgoing transfer. Both retain the stale computed source value 10000. A writes it; B submits its stale absolute UPDATE while A holds the row lock. A third session actually observed B blocked by PID(s) ${JSON.stringify(unsafe.observedBlockers)} through pg_blocking_pids(). A credits its destination and commits; B resumes, overwrites the source with its stale 10000, credits the other destination and commits.

Final actual balances: source ${unsafe.balances[0].balance_paise}, destination A ${unsafe.balances[1].balance_paise}, destination B ${unsafe.balances[2].balance_paise}. Two committed transfers record ${unsafe.transfers.amount} paise, but total account money rose from ${unsafe.initialTotalPaise} to ${unsafe.finalTotalPaise}: **${unsafe.createdPaise} paise was created by the lost debit update**. The source never needed to go negative for correctness to fail. UPDATE's implicit row lock did not repair a value calculated from an earlier unlocked read.

The test deliberately controls interleaving with barriers and proves real lock contention. It demonstrates a reproducible schedule, not a claim that every random race necessarily fails. This implementation exists only in tests/support/isolation-experiments.ts and cannot be selected by a production route.

${detail(unsafe)}
## Safe internal engine

One checked-out pg client owns the transaction:

1. Validate positive BIGINT-string identifiers/amounts, different endpoints, and a balanced posting plan.
2. BEGIN ISOLATION LEVEL READ COMMITTED; set a bounded local lock timeout; resolve the trusted principal from users.
3. SELECT id FROM public.accounts WHERE id=$1 FOR UPDATE, separately for each distinct numeric ID in ascending order, including all ancillary legs. Acquire these before transfer INSERTs create account FK key-share locks; otherwise two transactions can hold compatible FK locks and then deadlock while upgrading to FOR UPDATE.
4. Re-read account balances/status/currency after all locks are held. Authorize every debited account. Require each user wallet to cover its gross debits without relying on same-batch incoming credits. Check integer range for each projected step.
5. Insert the M1-required internal request metadata, pending transfer and two or more balanced entries. Never directly UPDATE balance_paise: the unchanged ledger trigger applies one delta. The unchanged audit trigger records creation/posting.
6. Mark posted and save the required immutable response bytes, then COMMIT. M1 deferred checks validate final accounting/request state. Return success only after COMMIT returns successfully. On error, ROLLBACK and release the client; destroy it if rollback fails.

The internal adapter has no automatic retry or HTTP replay. Repeated internal request IDs cannot create another committed posting; they fail uniqueness if prechecks pass, or can fail an earlier affordability/authorization check. They are never replayed. These internal metadata writes satisfy the existing M1 schema and are not the M3 HTTP claim/hash-match/replay protocol. Unknown network outcomes during COMMIT must not be retried with a new operation ID. M3 now integrates claim/replay in one financial transaction by calling the shared postTransfer operation, without a nested transaction or separately committed key. See [payments.md](payments.md) for the authenticated HTTP protocol. Account locks serialize shared-wallet transfers; unrelated wallets can proceed independently. Ascending numeric order prevents account-lock cycles among engine calls; it is not a universal guarantee about unrelated future workflows taking other locks.

System accounts retain their configured normal side and may have signed balances under M1. Debiting a system account requires an administrator in this internal engine; real external settlement is not implemented. The alternative serializable policy and write-skew control are documented in [isolation.md](isolation.md).

## Stampede: all 20 consecutive runs

Evidence generated at ${stampede.generatedAt}. Each run has fresh users/accounts, initial source 50000 paise, 100 distinct destination wallets and 100 distinct request UUIDs. All 100 promises are submitted together through Promise.allSettled. The bounded runtime pool admits 20 genuine PostgreSQL sessions; a test-only first-wave barrier requires 20 simultaneous open transactions before releasing them toward account locks. The remaining requests queue for pool admission, not a sequential request loop.

| Run | Posted | Insufficient | Unexpected | Source final | Outgoing debit | Outgoing credit | PG sessions | Every transfer balanced | ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows}

Each run additionally asserts 50 unique posted transfer IDs, 50 completed request records, 100 outgoing ledger entries, no partial/pending transfers, 50000 paise across destinations, exactly 50 credited destinations and no negative destination. A separate connection samples the source during execution and checks its minimum including the final balance; the unchanged immediate CHECK guarantees nonnegative writes even between samples. With the initial funding journal included, each fixture's debit total and credit total are both 100000 paise. Raw metrics, sample counts, elapsed times and unexpected errors (if any) are in [evidence/stampede.json](evidence/stampede.json).

## Additional coverage and API boundary

The integration suite checks insufficient/zero/negative/fractional/overflow amounts, invalid/missing/closed accounts, same-user different-wallet transfers, unauthorized/inactive principals, system normal sides, amounts beyond JS safe integers, split journals and every ancillary debit. It also tests full rollback after a real first ledger INSERT, trigger/audit consistency, duplicate operation IDs, actual restricted permissions, and 100 opposite-direction concurrent transfers without retrying deadlocks. Existing M1 schema/migration tests remain in the full suite.

GET /health and GET /health/ready are public operational checks. M3 implements authenticated POST /transfers, /transfers/topup, /transfers/withdraw and GET /transfers/{id}, with mandatory UUID keys on POST and exact response replay. POST /internal/transfers is not exposed. Phase 6 implements provisioned user creation, multi-wallet APIs and administrator full reversal; Milestone 5 implements held-transfer decisions. See [submission-checklist.md](submission-checklist.md). Milestone 4 implements nightly reconciliation and durable administrator-triggered runs; see [reconciliation.md](reconciliation.md). Milestone 5 adds production fraud evaluation, administrator risk decisions and bounded mock-provider statement/explanation features; see [fraud-detection.md](fraud-detection.md) and [llm-statement-qa.md](llm-statement-qa.md). These earlier experiments target the posting-only adapter. The PDF remains inaccessible, so no unprovided public API shape is claimed verified.

## Limits

These are finite local acceptance tests, not an unlimited-load proof. Connection/lock timeouts and ambiguous commit outcomes remain explicit failures. Broader future predicate rules may need SERIALIZABLE or a separate guard lock. Future release/reversal workflows must integrate their parent locks with the same account-order policy. Test laboratories and committed fixtures remain only in the dedicated test database; no volume or application financial history is deleted.
`;

await mkdir('docs', { recursive: true });
await writeFile('docs/isolation.md', isolation);
await writeFile('docs/concurrency.md', concurrency);
