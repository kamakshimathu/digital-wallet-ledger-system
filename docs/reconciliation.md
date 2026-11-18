# Ledger reconciliation

Milestone 4 implements scheduled read-only financial checks, durable manual admission and persisted operational reports. The assignment PDF remains unavailable; the supplied Milestone 4 request is the requirements source. Fraud, held-transfer release and LLM features are not implemented.

## SQL checks

The five explicit parameterized queries live in `src/repositories/reconciliation.queries.ts`. Each executes against the full ledger visible to one REPEATABLE READ snapshot. There is no timestamp filter that could compare yesterday's ledger with today's stored balances. Zero-opening accounts and all committed postings, including future reversal postings, use the same accounting convention.

| Check | Query and interpretation |
| --- | --- |
| Global | Count entries and sum debit/credit amounts independently; unequal totals create one global issue. Also record account/transfer counts. SUM uses PostgreSQL NUMERIC internally, preserving exact integer arithmetic |
| Per transfer | GROUP BY transfer_id and HAVING debit total <> credit total; one issue per unbalanced group, including a corrupt missing-parent group |
| Stored balance | LEFT JOIN all accounts to entries; starting at zero, add entries on the account's normal side and subtract the opposite side. Compare with stored balance. Includes user and system accounts, and accounts with no entries |
| Overdraft | Group user-owned user_wallet accounts and flag negative derived balances. Negative system balances are legitimate and excluded |
| Orphans/lifecycle | Posted transfers need at least two entries; pending must not survive commit; held/rejected must have zero entries. Find entries lacking transfer or account references through anti-joins. Enforced FKs normally make dangling references impossible |

The balance checks respect credit-normal user wallets and each system account's configured normal side. A stored nonnegative wallet CHECK does not alone prove that a maliciously corrupted ledger derives a nonnegative balance; the independent overdraft check covers that case. Immutable-entry triggers, FK constraints and deferred posting checks ordinarily prevent the corruption fixture's states. They remain enabled in production.

This is an invariant report, not an automated repair mechanism. No runtime reconciliation statement changes users, accounts, transfers, entries or status history. The five checks do not attempt to certify external bank settlement, fraudulent intent or every possible administrative mutation. Existing posting constraints remain the primary write-time defense.

## Snapshot and job lock

The service checks out exactly one pg client, begins REPEATABLE READ and sets local statement and total transaction timeouts to 120 seconds. Its first data read acquires the named `nightly_reconciliation` row with `SELECT ... FOR UPDATE NOWAIT`. This establishes the shared MVCC snapshot and holds the job lock through all checks, issue inserts, report completion and COMMIT. No pool.query is used inside the transaction. A later clock timestamp labels the snapshot, while pg_current_snapshot is also recorded; the timestamp is observational metadata, not an exact historical visibility boundary.

PostgreSQL [REPEATABLE READ](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-REPEATABLE-READ) keeps the same snapshot across statements. Writers can commit while checks execute without appearing in only some totals. A real integration test commits a transfer between the global and account checks: the first report sees 20 entries and the next sees 22, both consistent. Queries take no financial row locks for scanning; issue foreign keys can acquire their normal reference locks. Long snapshots retain old versions, so operational timeouts bound their impact.

NOWAIT lock contention (55P03), or a serialization conflict while obtaining that RR lock (40001), returns a clean busy outcome and creates no report. These are distinct from failed checks. All cooperating worker instances, manual admissions and scheduled runs use the same job row. An in-process scheduler guard also rejects a second scheduler and prevents overlapping ticks.

On success, issues and report counters commit atomically. `last_run_at` records the successful snapshot timestamp. A failed SQL/check transaction rolls back its partial report and every issue, releases/discards the connection as appropriate, then uses a fresh transaction and reacquires the job lock to save failure facts. Failed reports have no invented counts/totals/snapshot. If another worker already finished the queued report, it is never overwritten with failure. If the failure-record transaction cannot acquire a lock or database access, the error is logged and queued work remains recoverable; no false success is returned.

An unknown reporting COMMIT outcome is logged and its connection discarded; a possibly completed report is not overwritten or blindly repeated. A queued item remains running if the transaction rolled back, allowing later retry. On success its status is terminal. An uncertain scheduled execution may leave no report or a completed report; there is no financial mutation in either case.

## Reports and issue semantics

`reconciliation_reports` stores generated BIGINT ID, job FK, UTC admission date, admission/start time, actual snapshot timestamp, completion time, status, entry/account counts, raw issue count and exact debit/credit totals. A manual report can wait in the queue, so started_at includes queue delay and report_date is its admission date; snapshot_at identifies actual check execution time. Migration 0007 adds check_summary JSONB for per-check hit counts, transfer count, PostgreSQL snapshot ID and distinct affected resolvable account/transfer counts. It also adds the pending-report lookup index and narrowly scoped administrative admission/read permissions. No financial schema or invariant is changed.

Status `running` means durably accepted and awaiting or undergoing execution. It is intentionally not a separate public queued-versus-running claim: the existing table has three statuses. `completed` means all checks ran and the persisted results are available, even when discrepancies exist. `failed` means the job could not finish; it is not a clean ledger result.

Each raw violation is persisted as one reconciliation_issues row with its check type, affected FK when valid, expected/actual paise when meaningful, and JSON diagnostics. Lifecycle counts are diagnostics, not falsely labeled monetary amounts. Missing referenced entities appear as strings in diagnostics rather than invalid FKs. Derived monetary values outside signed BIGINT are retained exactly as diagnostic decimal strings with both optional monetary columns null. Aggregate report totals still use the existing BIGINT columns: exceeding that range fails explicitly with REPORT_TOTAL_OVERFLOW rather than truncating or changing monetary types.

`issue_count` counts raw invariant violations, not guessed causal incidents. Account and transfer counts deduplicate valid IDs within their own categories; they do not infer how many mutations caused a discrepancy. Causality generally requires external evidence or an administrative mutation audit.

## Durable manual-run API

Both routes use the existing signed bearer boundary and require an active database administrator. Ordinary users receive 403; missing/invalid tokens receive 401. Responses are JSON and no-store. All BIGINT IDs, money and database counters serialize as decimal strings; small diagnostic collection sizes are ordinary JSON integers.

`POST /admin/reconciliation/run` requires a UUID Idempotency-Key, no query parameters and an empty JSON object body. On a new valid request:

1. Begin a short READ COMMITTED admission transaction and verify administrator access.
2. Use the existing user/key advisory request lock and SHA-256 canonical fingerprint, including the distinct admin operation path. Resolve identical replay or 422 mismatch before admitting another job.
3. Acquire the job row NOWAIT. A currently executing run returns 409 RECONCILIATION_BUSY with Retry-After: 1. Under this lock, an already-running report also returns 409; no additional report or committed key is created.
4. Insert the durable running report, save the exact 202 response bytes and COMMIT together. Only then send HTTP 202. The body contains reportId, status accepted and statusUrl. No fire-and-forget in-memory promise is treated as durable acceptance.

The worker independently polls for these reports, even with nightly scheduling disabled. Worker downtime delays execution but does not lose accepted work; restart resumes it. The API does not claim that a worker is currently healthy or provide an execution SLA. A replay returns the original 202 bytes even after the report completes; callers use statusUrl for current results. Validation errors are cached without accepting work. Contention rolls back admission and can be retried with the same key. Unknown admission COMMIT returns 503 and requires the identical request/key to resolve whether acceptance committed.

`GET /admin/reconciliation/runs/{id}` returns the persisted report and all associated issues from one SQL snapshot; unknown IDs return 404. No endpoint launches checks on the request's database client. The API role may read operational reports, insert an admission using only job/date columns, and lock the job row. It cannot complete reports or insert issues. The worker retains no financial write privileges or access to application users/authentication keys.

Example using an administrator token already held privately in ADMIN_TOKEN (POSIX shell):

```sh
curl -i http://localhost:3000/admin/reconciliation/run \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Idempotency-Key: 1443b879-169e-4b80-9e2a-3c53318c4945' \
  -H 'Content-Type: application/json' --data '{}'
# Use the actual reportId/statusUrl returned above.
curl -i http://localhost:3000/admin/reconciliation/runs/123 \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

## Nightly scheduling and shutdown

The independent Compose worker defaults to **00:05 UTC daily**, without daylight-saving changes. RECONCILIATION_HOUR_UTC and RECONCILIATION_MINUTE_UTC control that time; RECONCILIATION_SCHEDULE_ENABLED=false disables nightly triggers while retaining manual consumption. RECONCILIATION_POLL_MS defaults to 5000. Scheduling uses UTC Date arithmetic and one timer, without a lease server or external scheduler dependency.

Startup resumes queued manual work immediately, then polls every interval. A scheduled boundary requests a run under the same job lock. A completed snapshot already taken on that UTC day satisfies the nightly check, preventing sequential duplicate runs across worker processes. Busy scheduled attempts are skipped because another accepted/executing reconciliation is in progress. A failed run is reported/logged; there is no unbounded immediate retry loop. Startup schedules the next future boundary and does not invent historical backfill reports for missed nights. These are full-ledger as-of-execution reports, not an accounting-day close.

Shutdown stops the timer, waits for the active job and ends the pool. The total job transaction timeout is 120 seconds; process and Compose grace periods are now 180 seconds to include the bounded Milestone 5 explanation batch. A forced stop rolls back an active transaction and releases its database row lock; a durable running admission remains available for the next worker. Unit tests control the clock and timers to verify startup, disabled scheduling, one scheduler, overlap prevention and drain-on-stop.

## Corruption acceptance and performance

The guarded administrative harness exists only under tests/support, and benchmark code imports it from scripts. It creates a fresh database whose name must match wallet_m4_test_<random> or wallet_m4_benchmark_<random>, then verifies that exact current_database and a superuser connection before using SET LOCAL session_replication_role=replica. This disables triggers/FKs only within that isolated transaction; CHECK constraints remain effective. COMMIT/ROLLBACK restores the setting; table definitions and trigger-enabled flags never change. Production/runtime code cannot invoke the harness or set that GUC. No existing database is selected for destructive fixture loading, and no existing databases or volumes are deleted.

The 10,000-transfer fixture injects exactly three mutations: one debit 100 -> 101; deletion of a different transfer's credit; and an unrelated stored balance 0 -> 7. The observed report contains **seven raw violations**: global 1, per-transfer 2, stored balance 3, overdraft 0, lifecycle/orphan 1. Those implicate three existing accounts and two transfers. The mutation manifest establishes three underlying injected problems; the snapshot alone cannot infer that causal count. No check result is suppressed to force issue_count to three. Full IDs, expected/actual values, issue rows and mutation provenance are in docs/evidence/reconciliation-corruption.json.

Additional isolated fixtures test derived overdrafts, absent posted entries and dangling transfer references that production constraints prohibit. Actual runtime-role and ordinary privileged immutability checks are repeated after the harness restores origin mode. The application database receives no sample financial data.

The one-million-entry benchmark runs separately from the regression suite, on a newly created isolated database. [reconciliation-performance.md](reconciliation-performance.md) contains actual EXPLAIN ANALYZE plans, row counts, scan/index choices, timings and capacity limitations. It is a SELECT benchmark, not a transfer-throughput claim.


## Phase 6 acceptance investigation

The independent three-mutation manifest remains ground truth only for the controlled test. All seven raw findings are retained; grouping by affected entities is diagnostic, not a proof of exactly three production root causes. The supplied Milestone 4 instructions do not require issue_count=3; they explicitly distinguish underlying incidents and raw failures. A literal-three raw-count interpretation is unconfirmed because the PDF is unavailable. The [final release audit](release-audit.md) supplies read-only parent/entry/account associations explaining all seven findings from the three known injections. No check was suppressed and no fake incident count was added.
