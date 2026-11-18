# Unsafe versus safe transfers: observed concurrency

Reproduce with a dedicated TEST_DATABASE_URL: `npm run test:experiments`, `npm run test:stampede`, then `npm run docs:concurrency`. Evidence contains real database observations and complete SQL, not invented outputs. No unsafe code is imported by src/ or exposed through API routes.

## Unsafe lost update

Observed at 2026-11-18T12:29:29.986Z using separate PIDs 1796 and 1800. Test schema: m2_unsafe_5939cb9c361c4a93b35913f9443cf598. The laboratory has its own accounts/transfers tables with positive-money and nonnegative-balance checks. It has no production ledger/projection protections. Public financial tables, their privileges and triggers are untouched; only a dedicated test database is used.

Both transactions read 50000 paise, check affordability in application code, and approve a 40000-paise outgoing transfer. Both retain the stale computed source value 10000. A writes it; B submits its stale absolute UPDATE while A holds the row lock. A third session actually observed B blocked by PID(s) [1796] through pg_blocking_pids(). A credits its destination and commits; B resumes, overwrites the source with its stale 10000, credits the other destination and commits.

Final actual balances: source 10000, destination A 40000, destination B 40000. Two committed transfers record 80000 paise, but total account money rose from 50000 to 90000: **40000 paise was created by the lost debit update**. The source never needed to go negative for correctness to fail. UPDATE's implicit row lock did not repair a value calculated from an earlier unlocked read.

The test deliberately controls interleaving with barriers and proves real lock contention. It demonstrates a reproducible schedule, not a claim that every random race necessarily fails. This implementation exists only in tests/support/isolation-experiments.ts and cannot be selected by a production route.

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1796}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1800}]

-- submitted 5, completed 7; session A
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 6, completed 9; session B
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 8, completed 11; session A
SELECT balance_paise FROM "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts WHERE id=$1;
-- bind: ["1"]
-- rows: [{"balance_paise":"50000"}]

-- submitted 10, completed 12; session B
SELECT balance_paise FROM "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts WHERE id=$1;
-- bind: ["1"]
-- rows: [{"balance_paise":"50000"}]

-- submitted 13, completed 14; session A
UPDATE "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts SET balance_paise=$2 WHERE id=$1;
-- bind: ["1","10000"]
-- rows: []

-- submitted 15, completed 24; session B
UPDATE "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts SET balance_paise=$2 WHERE id=$1;
-- bind: ["1","10000"]
-- rows: []

-- submitted 16, completed 17; session observer
SELECT pg_blocking_pids($1) AS blockers;
-- bind: [1800]
-- rows: [{"blockers":[1796]}]

-- submitted 18, completed 19; session A
UPDATE "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts SET balance_paise=balance_paise+$2 WHERE id=$1;
-- bind: ["2","40000"]
-- rows: []

-- submitted 20, completed 21; session A
INSERT INTO "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".transfers(source_account_id,destination_account_id,amount_paise) VALUES($1,$2,$3);
-- bind: ["1","2","40000"]
-- rows: []

-- submitted 22, completed 23; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 25, completed 26; session B
UPDATE "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts SET balance_paise=balance_paise+$2 WHERE id=$1;
-- bind: ["3","40000"]
-- rows: []

-- submitted 27, completed 28; session B
INSERT INTO "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".transfers(source_account_id,destination_account_id,amount_paise) VALUES($1,$2,$3);
-- bind: ["1","3","40000"]
-- rows: []

-- submitted 29, completed 30; session B
COMMIT;
-- bind: []
-- rows: []

-- submitted 31, completed 32; session observer
SELECT id,balance_paise FROM "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".accounts ORDER BY id;
-- bind: []
-- rows: [{"id":"1","balance_paise":"10000"},{"id":"2","balance_paise":"40000"},{"id":"3","balance_paise":"40000"}]

-- submitted 33, completed 34; session observer
SELECT count(*) AS count,sum(amount_paise)::text AS amount FROM "m2_unsafe_5939cb9c361c4a93b35913f9443cf598".transfers;
-- bind: []
-- rows: [{"count":"2","amount":"80000"}]
```

</details>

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

Evidence generated at 2026-11-18T12:28:56.841Z. Each run has fresh users/accounts, initial source 50000 paise, 100 distinct destination wallets and 100 distinct request UUIDs. All 100 promises are submitted together through Promise.allSettled. The bounded runtime pool admits 20 genuine PostgreSQL sessions; a test-only first-wave barrier requires 20 simultaneous open transactions before releasing them toward account locks. The remaining requests queue for pool admission, not a sequential request loop.

| Run | Posted | Insufficient | Unexpected | Source final | Outgoing debit | Outgoing credit | PG sessions | Every transfer balanced | ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1242 |
| 2 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 882 |
| 3 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 797 |
| 4 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 745 |
| 5 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 795 |
| 6 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1073 |
| 7 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 833 |
| 8 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 832 |
| 9 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 869 |
| 10 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1143 |
| 11 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 829 |
| 12 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 764 |
| 13 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 769 |
| 14 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1183 |
| 15 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1474 |
| 16 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1071 |
| 17 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1491 |
| 18 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1089 |
| 19 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1086 |
| 20 | 50 | 50 | 0 | 0 | 50000 | 50000 | 20 | true | 1219 |

Each run additionally asserts 50 unique posted transfer IDs, 50 completed request records, 100 outgoing ledger entries, no partial/pending transfers, 50000 paise across destinations, exactly 50 credited destinations and no negative destination. A separate connection samples the source during execution and checks its minimum including the final balance; the unchanged immediate CHECK guarantees nonnegative writes even between samples. With the initial funding journal included, each fixture's debit total and credit total are both 100000 paise. Raw metrics, sample counts, elapsed times and unexpected errors (if any) are in [evidence/stampede.json](evidence/stampede.json).

## Additional coverage and API boundary

The integration suite checks insufficient/zero/negative/fractional/overflow amounts, invalid/missing/closed accounts, same-user different-wallet transfers, unauthorized/inactive principals, system normal sides, amounts beyond JS safe integers, split journals and every ancillary debit. It also tests full rollback after a real first ledger INSERT, trigger/audit consistency, duplicate operation IDs, actual restricted permissions, and 100 opposite-direction concurrent transfers without retrying deadlocks. Existing M1 schema/migration tests remain in the full suite.

GET /health and GET /health/ready are public operational checks. M3 implements authenticated POST /transfers, /transfers/topup, /transfers/withdraw and GET /transfers/{id}, with mandatory UUID keys on POST and exact response replay. POST /internal/transfers is not exposed. Phase 6 implements provisioned user creation, multi-wallet APIs and administrator full reversal; Milestone 5 implements held-transfer decisions. See [submission-checklist.md](submission-checklist.md). Milestone 4 implements nightly reconciliation and durable administrator-triggered runs; see [reconciliation.md](reconciliation.md). Milestone 5 adds production fraud evaluation, administrator risk decisions and bounded mock-provider statement/explanation features; see [fraud-detection.md](fraud-detection.md) and [llm-statement-qa.md](llm-statement-qa.md). These earlier experiments target the posting-only adapter. The PDF remains inaccessible, so no unprovided public API shape is claimed verified.

## Limits

These are finite local acceptance tests, not an unlimited-load proof. Connection/lock timeouts and ambiguous commit outcomes remain explicit failures. Broader future predicate rules may need SERIALIZABLE or a separate guard lock. Future release/reversal workflows must integrate their parent locks with the same account-order policy. Test laboratories and committed fixtures remain only in the dedicated test database; no volume or application financial history is deleted.
