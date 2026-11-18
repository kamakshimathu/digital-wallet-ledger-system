# Milestone 1 verification

Verified locally on 17 November 2026. These results describe executed commands, not a GitHub CI run. The assignment PDF remained inaccessible; implementation follows the user's reviewed correction request.

## Final checks

| Command / check | Actual result |
| --- | --- |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd run lint` | Passed, zero warnings |
| `npm.cmd test` with dedicated TEST_DATABASE_URL | **5 files passed, 57 tests passed, 0 failed, 0 skipped** |
| `npm.cmd run build` | Passed |
| `npm.cmd run migrate` on a newly created empty test database | Applied 0001 through 0006 successfully |
| `npm.cmd run migrate:production` on existing Phase 0 application database | Applied 0002 through 0006; original baseline/checksum retained |
| Same compiled migration command repeated | `Database is up to date` |
| `npm.cmd run db:provision:production` | Restricted runtime logins provisioned successfully |
| Concurrent runner / legacy metadata / checksum tests | Passed against real PostgreSQL |
| Migration failure rollback test | Passed; deliberate division-by-zero left neither probe table nor migration metadata |
| `docker compose config --quiet` | Passed |
| `docker compose --progress plain build api` | Passed, including npm ci and production-only dependency installation; audit reported zero vulnerabilities |
| `docker compose up -d --no-build` | Passed through healthy PostgreSQL -> migrate -> provision -> API/worker dependencies |
| API container database identity | wallet_ledger_api_login; superuser/create-db/create-role all false |
| Worker container database identity | wallet_ledger_worker_login; superuser/create-db/create-role all false |
| Live GET /health | HTTP 200, status ok |
| Live GET /health/ready | HTTP 200, status ok, database up |
| Final service status | PostgreSQL and API healthy; worker running; migrate/provision exited 0 |

The final tests used `wallet_m1_test_20261117` at localhost:55432. Its name satisfies the new integration-test database safety check. PostgreSQL integration tests use actual independently authenticated non-superuser logins with a generated test suffix, not a superuser merely pretending to have restricted permissions.

## Test coverage actually executed

- Generated BIGINT identity PK on all 12 public tables; no Q&A persistence.
- Valid two-entry and four-entry postings, plus actual successful COMMIT.
- Negative tests for zero/one entry, unequal debit/credit totals, mismatched endpoint net amounts, nonpositive money, integer overflow and committed pending state.
- User-wallet overdraft rejection through the CHECK constraint, savepoint projection rollback, full transaction rollback on deferred COMMIT failure and rejection of nonzero account initialization.
- Ledger UPDATE/DELETE/TRUNCATE rejection; financial fact and status-history mutation rejection; foreign-key and missing-account failures.
- Held requests move nothing; held entries cannot commit; release rechecks after other spending; failed release remains held with no financial posting.
- Exact saved response status/BYTEA retained after a held transfer becomes posted; completed response replacement rejected.
- UUID validation, user-scoped uniqueness, incomplete-key rejection, cross-principal request-FK rejection and user-creation key scope using an existing provisioner.
- Valid full reversal preserving original entries, invalid reversal amount/endpoints, omitted ancillary legs and duplicate effective reversal rejection.
- Actual runtime-role attempts to change balance, mutate ledger, forge audit inserts, disable triggers, assume owner, change replication mode, create public tables or read migration metadata are denied. Worker financial insertion is denied.
- Two independently connected workers contend on the required SELECT FOR UPDATE NOWAIT row; the second is rejected with 55P03.
- Fresh schema initialization, Phase 0 text-PK upgrade, preserved baseline checksum, concurrent migration runners, no-op rerun, tampered-file rejection and rollback of an entire failed migration run.

Most fixtures are rolled back; the successful-COMMIT test intentionally persists generated fixtures only in the dedicated test database. Migration compatibility tests create uniquely named disposable wallet_migration_* databases and retain them rather than deleting databases/volumes. No fixtures are placed in the application database.

## Failures encountered and resolved

- The initial test harness used a Vitest chaining API unavailable in installed Vitest 5 and inferred a narrower UUID argument type than intended. Corrected the test declarations/types; no production constraint changed.
- Lint rejected a throw inside a cleanup finally block. Moved path validation before the try/finally while preserving safe temporary-directory cleanup.
- The first privileged TRUNCATE test encountered PostgreSQL's pending-trigger-event rejection (55006) before the intended immutable-table trigger. The test now evaluates its valid fixture's deferred constraints before attempting TRUNCATE; the immutable trigger then rejects it with 23514. Constraints were not disabled or weakened.
- The first relocation retry could not parse Compose until the newly required runtime-password environment values were added to the ignored local .env. After configuration, stop succeeded and the directory rename still failed because Windows holds an open handle. The repository was retained in place.

No failures or skips remain in the final 57-test run. Commands containing multiple checks were also inspected individually; the final typecheck, lint, test, build, migration and Docker results all completed successfully.

## Data, repository and workspace state

- Current location: C:\Airtribe\digital-wallet-ledger-system. Intended location remains C:\Airtribe\BackendSystemDesign\digital-wallet-ledger-system; the target is absent. Relocation is a non-blocking open-handle issue, not a completed move.
- Volume digital-wallet-ledger-system_postgres_data retains creation timestamp 2026-11-17T06:56:44Z. No volume was deleted.
- Application database counts after schema rollout: users 0, accounts 0, transfers 0, ledger_entries 0. Only migration history and the required job-lock metadata were seeded.
- Original 0001_phase_zero.sql checksum remains 476bdd69163461e96af0fd522694f6822656cfdcaeadafa1f5d87a746a5dec9f.
- Git has no commits or remotes; no commit, push or PR was made. No other repository was modified.
- The stack remains running with API at http://localhost:3000 and PostgreSQL bound to 127.0.0.1:55432.
- No transfer/user POST APIs, idempotency middleware, fraud processing, reconciliation execution, scheduling or LLM integration was implemented. Milestone 2 requires a later user instruction.
