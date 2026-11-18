# Milestone 4 verification

Implemented and verified locally across 17–18 November 2026 (Australia/Sydney). The assignment PDF remains unavailable; this work follows the supplied Milestone 4 requirements. Repository location remains `C:\Airtribe\digital-wallet-ledger-system`. No other Airtribe repository was modified. No commit, push, PR, database deletion or Docker volume deletion was performed.

## Files created

- `migrations/0007_reconciliation_execution.sql`: operational summary column, admission/read permissions and pending-report index. Original migrations 0001–0006 are unchanged.
- `src/repositories/reconciliation.queries.ts`: five explicit parameterized full-ledger checks.
- `src/repositories/reconciliation.repository.ts`: job lock, report admission/read and issue persistence SQL.
- `src/services/reconciliation.service.ts`: one-client REPEATABLE READ execution, atomic completion and separately persisted rollback failures.
- `src/services/reconciliation-admin.service.ts`: administrator admission, existing idempotency protocol, exact saved 202 replay and report reads.
- `src/controllers/reconciliation.controller.ts`, `src/routes/reconciliation.routes.ts`: protected administrative HTTP contract.
- `src/infrastructure/reconciliation-scheduler.ts`: nightly UTC scheduling, manual queue consumption, singleton/overlap guards and graceful drain.
- `tests/reconciliation.integration.test.ts`: 19 real PostgreSQL integration tests.
- `tests/reconciliation-scheduler.test.ts`: six controlled-clock/configuration tests.
- `tests/support/reconciliation-fixtures.ts`: fresh isolated administrative dataset/corruption harness, excluded from runtime packaging.
- `scripts/benchmark-reconciliation.ts`: isolated million-entry fixture and actual EXPLAIN ANALYZE evidence capture.
- `scripts/render-reconciliation-performance.mjs`: readable plans and analysis generated from real evidence.
- `scripts/verify-reconciliation-worker.ts`: real Docker worker acceptance/consumption/SIGTERM verification against isolated fixtures.
- `docs/reconciliation.md`, `docs/reconciliation-performance.md`, this report.
- `docs/evidence/reconciliation-corruption.json`, `reconciliation-benchmark.json`, `reconciliation-worker.json`.

## Files modified

- `src/worker.ts`: replace idle heartbeat with the scheduler/queue consumer and bounded graceful shutdown.
- `src/app.ts`, `src/server.ts`: dependency-injected admin routes and retry indication for reconciliation contention.
- `src/config/env.ts`, `.env.example`, `compose.yaml`: validated nightly schedule/poll configuration and worker stop grace.
- `src/services/payment.service.ts`: widen only the fingerprint operation type to include the administrative route; payment transaction behavior is unchanged.
- `tests/migrations.integration.test.ts`: account for the new forward migration in the exact legacy-upgrade count (six migrations after the baseline).
- `package.json`: reconciliation test, benchmark, evidence rendering and Docker worker verification commands. No dependency/version change; lockfile remains unchanged.
- `README.md`, `docs/openapi.yaml`, `docs/schema.md`, `docs/payments.md`: current behavior, boundaries and historical-context notes.
- `scripts/render-concurrency-evidence.mjs`, generated `docs/concurrency.md`, `docs/isolation.md` and six existing concurrency JSON artifacts refreshed from the complete regression run.

## Executed commands and actual outcomes

| Command/check | Actual result |
| --- | --- |
| Read supplied Milestone 4 attachment and inspect schema, permissions, worker, auth, payment services, README and tests | Completed before implementation; PDF not available |
| `npm.cmd run typecheck` | Passed, including source, tests and verification scripts |
| `npm.cmd run lint` | Final run passed with zero warnings |
| `npm.cmd run build` | Passed locally and in the Docker build |
| `npm.cmd test -- tests/reconciliation.integration.test.ts` (initial focused run) | 14 tests passed, 4.75 seconds |
| `npm.cmd run test:reconciliation` (focused scheduler/query run) | 20 tests passed, 4.20 seconds; five additional integration cases were added afterward |
| `npm.cmd test` (complete final runtime regression) | **140 tests passed in 13 files, no failures/skips; 20.28 seconds** |
| `npm.cmd run benchmark:reconciliation` | Created fresh isolated dataset; executed all five EXPLAIN ANALYZE queries successfully |
| `npm.cmd run docs:reconciliation-performance` | Generated performance report from captured actual plans |
| `npm.cmd run docs:concurrency` | Regenerated reports from actual passing isolation/stampede measurements |
| `docker compose config --quiet` | Passed |
| `docker compose --progress plain build api` | Passed; full and production npm ci installations reported zero vulnerabilities |
| `docker compose up -d --no-build --wait` | Passed; PostgreSQL/API healthy, worker running; migrate and provision exited 0 |
| Migration container logs | Applied only new `0007_reconciliation_execution.sql`; prior checksums verified by the runner |
| `npm.cmd run verify:reconciliation-worker` | Real Docker worker consumed durable 202 admission, persisted a completed zero-issue report and exited **0 after SIGTERM** |
| OpenAPI YAML and local-reference checks | Parsed version 0.4.0, all local refs resolve; all four POST endpoints declare bearer authentication and UUID idempotency |
| Live GET /health and /health/ready | Both 200; actual PostgreSQL readiness up |
| Live unauthenticated POST /admin/reconciliation/run and GET /admin/reconciliation/runs/1 | Both 401, generic UNAUTHORIZED JSON |
| Application database counts | users=0, accounts=0, transfers=0, ledger entries=0; migration records=7 |
| Runtime filesystem inspection | Neither /app/tests nor /app/scripts is packaged; administrative corruption harness unavailable to runtime code |
| Named-volume inspection | Existing digital-wallet-ledger-system_postgres_data retained; creation timestamp unchanged at 2026-11-17T06:56:44Z |

The complete test suite used the dedicated `wallet_m2_test_20261117` test database through 127.0.0.1:55432. Reconciliation fixtures additionally create fresh `wallet_m4_test_<random>` databases. The benchmark uses a separate `wallet_m4_benchmark_<random>` database. Every administrative loader checks its exact freshly generated database name and a superuser connection before transaction-local trigger suppression. Existing application/test databases are never truncated or reused for corruption/benchmark loading. Generated isolated databases are retained for inspection.

## Corruption acceptance results

The fixture contains **10,000 posted transfers and initially 20,000 balanced entries**. It introduces exactly:

1. One debit ledger amount from 100 to 101 paise.
2. Deletion of a different transfer's single credit entry.
3. A separate account's stored balance from 0 to 7 paise.

The observed report completes with 19,999 entries, debit total 1,000,001 paise, credit total 999,900 paise and **seven persisted raw findings**:

| Check | Raw violations |
| --- | ---: |
| Global balancing | 1 |
| Per-transfer balancing | 2 |
| Stored/derived account balances | 3 |
| Ledger-derived wallet overdrafts | 0 |
| Posted-transfer entry/lifecycle integrity | 1 |

Three underlying injected mutations are known from the harness manifest. The snapshot implicates three accounts and two transfers; raw check failures are not a causal incident count. The report therefore truthfully uses issue_count=7, without suppressing correlated invariant failures to force three. The exact mutation provenance, affected IDs, expected/actual values and persisted report are in [reconciliation-corruption.json](evidence/reconciliation-corruption.json). Origin trigger mode is restored afterward; ordinary privileged DELETE still raises the append-only violation, and the real API role cannot UPDATE entries.

## Million-entry performance results

Fresh isolated benchmark dataset: **500,000 transfers, 1,000,000 ledger entries, 10,000 receiving wallets, one spare wallet and one system account**. Fixture setup took 53.403 seconds including migration/provisioning/loading. Database size measured 928,298,675 bytes. PostgreSQL 17.12; work_mem 4MB, shared_buffers 128MB, max_parallel_workers_per_gather 2. VACUUM ANALYZE preceded plan capture. Totals were 50,000,000 debit and credit paise; all four issue-producing queries returned zero rows.

| Query | Actual execution ms | Observed access |
| --- | ---: | --- |
| Global | 116.488 | Ledger sequential scan; count subplans use existing index-only scans |
| Per transfer | 589.974 | Existing ledger_entries_transfer index scan |
| Stored balance | 446.239 | Sequential scans |
| Wallet overdraft | 284.179 | Sequential scans |
| Orphan/lifecycle | 2005.553 | Mixed sequential/index-only/subquery scans; existing ledger/transfer/account indexes |

Actual query execution times sum to approximately **3.442 seconds**. This excludes client setup and operational report persistence. It is one local SELECT benchmark, not a statistical capacity study or a financial write-throughput measurement. Full plans, buffers, actual rows/loops, existing index definitions, exact SQL/binds and proposed covering-index trade-offs are in [reconciliation-performance.md](reconciliation-performance.md) and its [raw JSON](evidence/reconciliation-benchmark.json). No speculative financial covering index was added or claimed faster.

## Behavioral verification and regressions

The 19 reconciliation integration cases verify a healthy ledger, every query, the 10,000-transfer acceptance fixture, derived wallet overdrafts with permitted negative system balances, missing posted entries, dangling transfer references, legitimate held/rejected zero-entry states, actual NOWAIT contention, two concurrent job executions, snapshot consistency across a real concurrent transfer, partial-issue rollback and separate failed-report persistence, durable/manual exact 202 replay and report retrieval, administrator authorization and mandatory UUIDs, cross-operation 422 and cached validation errors, rejection while the execution lock is held, same-day scheduled deduplication, queued-report failure identity, unknown admission COMMIT recovery, unknown reporting COMMIT without overwriting completion, and explicit aggregate BIGINT overflow failure.

Six scheduler tests cover UTC boundaries, immediate startup queue consumption, scheduled execution, disabled nightly scheduling, duplicate-instance rejection, nonoverlapping ticks, draining shutdown, recovery after a failed tick and configuration validation. The separate real-container verification proves the actual compiled worker consumes a committed queue row, persists completion and shuts down gracefully. Its report ID/logs/result/exit code are saved in [reconciliation-worker.json](evidence/reconciliation-worker.json).

All earlier **115 tests** passed, including Milestone 1 schema/immutability/permission tests, Milestone 2 isolation and safe transfer tests, all 20 stampedes, and Milestone 3 authentication/byte replay/concurrent duplicate/unknown-COMMIT tests. No financial constraints, pool timeouts or concurrency assertions were weakened. Payment transaction orchestration was not changed.

An initial lint check reported one preserve-caught-error violation in a nested failure-persistence error. Adding the original exception as cause resolved it. No executed reconciliation test or full regression test failed. Parser/reference checks are not claimed as a separate full OpenAPI-validator run. GitHub Actions was not run remotely.

## Limits and next milestone

Report_date/started_at describe admission, including queue delay; snapshot_at describes actual execution, not an accounting-day close. UTC 00:05 is an explicit assumption while the PDF remains unavailable. Startup does not backfill missed nights; multiple workers deduplicate successful daily snapshots through the job row and last_run_at. Worker downtime delays durable manual jobs; 202 promises accepted work, not immediate completion or worker health.

Completed reports count raw violations rather than inferring mutation causality. Report totals remain BIGINT; overflow is a failed run, and out-of-range issue values are preserved as exact diagnostic strings. High corruption density can require future streaming/bulk issue persistence. Failure-record persistence can itself fail during database outage or lock contention; such errors are logged rather than inventing a result. No automated financial repairs are performed.

Fraud evaluation, held-transfer release and LLM statement Q&A remain unimplemented. Milestone 5 can build on the existing rule/flag/audit schema and current transactional payment engine after its requirements are approved. Work stops after Milestone 4.
