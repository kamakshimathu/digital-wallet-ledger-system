# Milestone 2 verification

Verified locally on 17 November 2026 against PostgreSQL 17. No remote GitHub Actions execution, commit, push or PR was performed. The assignment PDF was unavailable; implementation follows the user's pasted Milestone 2 requirements and preserves the existing six migrations.

## Executed commands and outcomes

| Command/check | Actual result |
| --- | --- |
| `docker compose exec -T postgres createdb -U wallet wallet_m2_test_20261117` | Created a new dedicated test database; existing application/test databases retained |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd run lint` | Passed, including the evidence renderer |
| `npm.cmd test` with TEST_DATABASE_URL | **9 files passed, 90 tests passed, 0 failed, 0 skipped** |
| `npm.cmd run build` | Passed |
| Targeted transfer-engine integration tests | Passed through actual restricted API/worker logins |
| Targeted isolation/unsafe integration tests | All 5 passed: three snapshot cases, write-skew/SSI contrast, unsafe lost update |
| Stampede integration test | All 20 consecutive runs passed; executed in a targeted run and again in the complete regression suite |
| `npm.cmd run docs:concurrency` | Generated readable reports from captured JSON observations |
| `npm.cmd run migrate:production` | Database is up to date; no schema migration changed or was added |
| `docker compose config --quiet` | Passed |
| `docker compose --progress plain build api` | Passed, including npm ci, production dependency install and TypeScript build; npm audit reported zero vulnerabilities |
| `docker compose up -d --no-build` | Passed: healthy PostgreSQL -> migrate -> provision -> API/worker |
| Live GET /health | HTTP 200, status ok |
| Live GET /health/ready | HTTP 200, status ok, database up |
| Live POST /transfers and /internal/transfers | Both returned 404; no incomplete public payment endpoint exposed |
| Runtime API identity | wallet_ledger_api_login; superuser=false, create-role=false |
| Runtime image test inclusion | /app/tests absent; unsafe demonstration not packaged |

The final complete run took approximately 21 seconds. Subsequent changes were documentation/script wording and JSON formatting; lint and report generation were rerun after those changes. No production engine logic changed after the complete passing run.

## Isolation: observed results

All scenarios use two pinned genuine PostgreSQL clients and capture distinct backend PIDs, submitted/completed statement order, SQL, parameters, rows and errors.

| Scenario | A first read | A read after B commits | A after COMMIT |
| --- | --- | --- | --- |
| READ COMMITTED | 50000 | 40000 | 40000 |
| REPEATABLE READ | 50000 | 50000 | 40000 |
| REPEATABLE READ with accounts/users JOIN | 50000 | 50000 | 40000 |

The serializable experiment uses two different funded wallets and different sinks. Each transaction reads a shared 20000-paise reserve and independently decides to withdraw 10000, intending to retain a combined 10000. REPEATABLE READ control commits both, leaving zero. SERIALIZABLE commits A and rejects B with actual SQLSTATE 40001:

```text
could not serialize access due to read/write dependencies among transactions
Reason code: Canceled on identification as a pivot, during write.
The transaction might succeed if retried.
```

The serializable case retains 10000 and all committed journals stay balanced. This is a prevented write-skew anomaly, not merely concurrent UPDATE of the same row. Full observed transcripts are in [isolation.md](isolation.md) and the linked JSON evidence.

## Unsafe experiment

The demonstration creates a separate m2_unsafe_* schema only inside the dedicated test database. It never modifies public financial constraints or grants. Two transactions both read 50000, check affordability, and calculate the stale replacement balance 10000 for a 40000 transfer. An observer session confirms B is actually blocked by A's update using pg_blocking_pids.

Both transactions commit. Source ends at 10000, destinations at 40000 each, and two transfer records total 80000. Total money grows from 50000 to 90000: a genuine 40000-paise lost-debit anomaly. A nonnegative source CHECK alone did not prevent it. Full actual SQL and outputs appear in [concurrency.md](concurrency.md). No unsafe code is imported from src or exposed by the application.

## Stampede acceptance

The final [stampede evidence](evidence/stampede.json) records **every one of 20 consecutive runs** and [concurrency.md](concurrency.md) lists all 20 rows. Each isolated fixture starts at 50000 paise and submits 100 independent 1000-paise operations to distinct destination wallets with distinct UUIDs.

For every run:

- 50 operations posted and exactly 50 failed with the service's INSUFFICIENT_FUNDS error; no other errors occurred.
- Source finished at zero; an independent sampler saw no negative balance, and the unchanged immediate database CHECK protects all intervening writes.
- Exactly 50 unique posted transfers, 50 completed request records and 100 outgoing ledger entries committed. No pending/partial transfer remained.
- Outgoing debit and credit totals were each 50000; destination balances totalled 50000 and exactly 50 destinations received 1000.
- Including the initial funding journal, fixture debit and credit totals were each 100000.
- A first-wave barrier proved 20 simultaneous open transactions on distinct PostgreSQL backends. All 100 operation promises were submitted together; the remaining operations waited for bounded pool admission, not a sequential request loop.
- No automatic retry concealed a deadlock or serialization failure.

## Additional tests actually run

The existing 57 Milestone 1 tests remain passing. New coverage checks numeric ID ordering across digit widths/beyond JS safe integers, positive integer string validation, self-transfers, same-user distinct wallets, nonexistent/closed accounts, inactive/unauthorized principals, split postings, every ancillary wallet debit, system-account normal sides/authorization, BIGINT exact serialization and balance overflow.

One injected failure happens **after a genuine first ledger INSERT** on a real connection; the engine rolls back balance delta, ledger entry, request metadata, pending parent and generated audit. Other tests verify ascending FOR UPDATE before FK-bearing INSERTs, successful trigger/audit consistency, uniqueness protection without claiming replay, actual worker permission denial, and 100 opposite-direction concurrent transfers with no errors/retries and unchanged combined balances. A route test confirms public/internal transfer POST paths remain absent.

## Failures and skipped checks

No implemented Milestone 2 test failed in the executed targeted or complete suites, and none was skipped in the final complete run. SQLSTATE 40001, 55P03 and integrity/permission errors in their respective experiments/negative tests are expected captured evidence, not unexplained acceptance failures. Initial sandbox process launch failed and inspection/execution proceeded with approved elevated tool access; that was not a skipped verification check.

GitHub-hosted CI has not run because nothing was pushed. The workflow now runs the complete suite and renders its concurrency evidence. API contract/PDF completeness and HTTP idempotency remain deliberately unverified/unimplemented rather than reported as passing features.

## State and boundaries at handoff

- Repository remains C:\Airtribe\digital-wallet-ledger-system. Previously blocked relocation was left alone as instructed; target remains absent.
- No existing migration, database constraint or runtime-role grant was weakened. No new migration was needed.
- Application database counts remain users=0, accounts=0, transfers=0, ledger_entries=0. All financial examples are generated test-database fixtures.
- Named volume digital-wallet-ledger-system_postgres_data retains creation time 2026-11-17T06:56:44Z; no volume or existing database was deleted.
- PostgreSQL and API are healthy, worker is running without jobs, migrate/provision exited 0. API remains at http://localhost:3000; PostgreSQL binds to 127.0.0.1:55432.
- Internal request metadata is required by M1's schema, but M3 must implement authenticated claim/hash comparison/exact replay in the same transaction as posting. Do not nest transactions, pre-complete keys independently, or retry an uncertain COMMIT under a fresh UUID.
- The account-lock order prevents engine account cycles, not arbitrary future multi-resource workflow deadlocks. Future held-release/reversal locks and aggregate fraud predicates require compatible ordering/isolation design.
- No public transfer API, fraud processing, reconciliation execution, LLM call, commit, push, PR, other-repository modification or volume deletion occurred.

Milestone 2 is complete; Milestones 3-5 require a later instruction.
