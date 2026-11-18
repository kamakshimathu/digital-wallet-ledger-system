# Milestone 3 verification

Verified locally for the supplied Milestone 3 requirements on 17 November 2026. The assignment PDF was unavailable; no independent PDF verification is claimed. The repository remains at `C:\Airtribe\digital-wallet-ledger-system`. No other Airtribe project was modified, and no commit, push or PR was created.

## Files

Created:

- `src/domain/http.ts`: HTTP error and saved-byte response types.
- `src/infrastructure/auth.ts`: signed bearer authentication and trusted issuer helper.
- `src/repositories/payment.repository.ts`: parameterized request lock/claim/replay, system resolution and authorized snapshot queries.
- `src/services/payment.service.ts`: transactional idempotency and payment orchestration.
- `src/controllers/payment.controller.ts`, `src/routes/payment.routes.ts`: protected HTTP contract and exact-byte delivery.
- `scripts/issue-token.ts`: offline 15-minute token issuer.
- `tests/auth.test.ts`, `tests/payments.integration.test.ts`: authentication and real PostgreSQL HTTP acceptance tests.
- `docs/payments.md`, this verification report.

Modified:

- `src/services/transfer.service.ts`: extract shared posting operation; retain internal transaction adapter and original database round-trip count.
- `src/domain/transfer.ts`: export existing BIGINT string validator.
- `src/app.ts`, `src/server.ts`, `src/config/env.ts`: payment dependency wiring, safe HTTP errors and environment validation.
- `tests/app.test.ts`: clarify health-only dependency injection test description.
- `package.json`, `tsconfig.json`: payment-test and token commands; typecheck the issuer.
- `compose.yaml`, `.env.example`: API signing-secret configuration, empty by default and closed to financial access.
- Ignored `.env`: privately generated local signing secret; no credential values are published in documentation.
- `README.md`, `docs/openapi.yaml`, `docs/schema.md`: implemented contracts, transaction boundaries and deferred scope.
- `scripts/render-concurrency-evidence.mjs`, generated `docs/concurrency.md` and `docs/isolation.md`: current shared-engine integration and actual experiment traces.
- Six generated files under `docs/evidence/`: read-committed, repeatable-read, repeatable-read-join, serializable, unsafe-lost-update and stampede JSON measurements refreshed by existing tests.

No SQL migration was created or changed. Existing ledger, balance, response immutability, audit, uniqueness and role constraints remain in force. No new runtime database privileges were granted.

## Commands and final results

| Executed command/check | Actual result |
| --- | --- |
| `npm.cmd run typecheck` | Passed, strict TypeScript |
| `npm.cmd run lint` | Passed, zero warnings |
| `npm.cmd run build` | Passed |
| `npm.cmd test -- tests/payments.integration.test.ts tests/transfers.integration.test.ts` (initial focused run) | 40 tests passed: initial 15 HTTP tests plus 25 existing engine tests |
| `npm.cmd run test:payments` (expanded focused run) | 19 tests passed; a real disconnect test was added afterward |
| `npm.cmd test` (final full run) | **115 tests passed across 11 files, zero failures/skips; 31.03 seconds** |
| `npm.cmd run docs:concurrency` | Regenerated readable reports from the actual successful test evidence |
| Python YAML parsing/reference checks | OpenAPI 3.1 parsed; all local refs resolve; all three POST operations declare bearer authentication and UUID keys. This was not a separate full OpenAPI-spec validator |
| `docker compose config --quiet` | Passed |
| `docker compose --progress plain build api` | Image built; npm ci installs completed with zero reported vulnerabilities |
| `docker compose up -d --no-build --wait` | Existing PostgreSQL healthy; migration and provisioning exited 0; API healthy and worker running |
| Live GET /health and /health/ready | Both 200; readiness returned database up |
| Live POST to each of the three payment endpoints without a token | All 401 with generic UNAUTHORIZED JSON |
| Live GET with a correctly signed token for nonexistent application user | 401; verified database identity boundary without seeding a user |
| Application database row counts | Users, accounts, transfers and ledger entries all zero |
| Migration startup logs | Database is up to date; six existing migrations retained |
| Existing Docker volume | Same named volume and creation timestamp, `2026-11-17T06:56:44Z`; no volumes deleted |
| Git inspection | Existing uncommitted/untracked project files; no remotes, commit, push or PR |

The final suite used `TEST_DATABASE_URL` pointing to the dedicated `wallet_m2_test_20261117` database on **127.0.0.1:55432**. Financial fixtures, cash-in/out accounts and generated users exist only in this test database. Tests use genuine separately authenticated restricted PostgreSQL API/worker logins. Migration tests additionally initialize uniquely named empty databases, rerun unchanged migrations, verify legacy upgrade and assert rollback on failure. They do not delete existing databases or volumes.

## Acceptance evidence

The 20 HTTP integration tests cover five exact sequential responses; a deterministic first request held before COMMIT with nine simultaneous duplicates returning 409/Retry-After and subsequent 201 replay; an uncoordinated ten-request burst; changed amount and different endpoint yielding 422; UUID casing and JSON property order; two authenticated users sharing one UUID; distinct operation keys; missing/invalid keys on every POST; missing/forged/expired tokens and arbitrary identity headers; strict validation and cached errors; insufficient funds; unauthorized debits; participant/admin-only retrieval and ordered status history; cash-in/out routing; precision beyond Number.MAX_SAFE_INTEGER; rollback after an actual ledger INSERT; rollback after response persistence; both possible unknown COMMIT outcomes; replay after source funds are exhausted; a real uncommitted unique-key writer causing a bounded lock timeout; literal whitespace-preserving saved-byte replay; disabled users; and a real HTTP disconnect after COMMIT before response delivery.

All earlier 90 tests remain, including immutable-ledger/audit tests, nonnegative-wallet and balanced-transfer constraints, restricted-role bypass attempts, migration compatibility, genuine isolation sessions and 20 stampedes. Every final stampede submitted 100 requests through a 20-session pool, produced exactly 50 postings and 50 insufficient-funds errors, no unexpected errors, zero source balance and balanced ledger totals. Neither the five-second pool checkout timeout, stampede concurrency/count assertions nor database constraints were relaxed.

## Failures encountered and resolved

Initial typechecking identified test-helper typing errors (`unknown` passed to Supertest and an untyped response array). Those annotations were corrected; typecheck, lint and build subsequently passed.

The first full-suite attempt ran after the existing project containers had stopped: PostgreSQL connections to port 55432 were refused. It reported 14 passing tests, one failed test and 100 tests skipped because database suite setup failed. This was a failed verification attempt, not accepted as success. Restarting the project's existing PostgreSQL container restored availability without recreating its volume.

The next full run overlapped stack startup and reported 114 passing tests and one failed stampede: its first run had 50 successful postings, 10 insufficient-funds errors and 40 pool checkout timeouts. Financial entries remained balanced. An unnecessary request-ID lookup introduced during extraction was removed, restoring the internal adapter's original query count. The full suite was then rerun after startup completed and passed all 115 tests, including all 20 stampedes. No financial auto-retry or relaxed timeout/assertion was introduced. The final generated evidence comes from that successful complete run; the earlier failures are recorded here rather than presented as passing measurements.

## Limits and readiness

Production-data financial POSTs were deliberately not exercised: the application database has no sample users/wallets/system accounts. All successful financial HTTP cases were verified against real PostgreSQL in the isolated test database. Live Docker checks verify compiled startup, real database connectivity and authentication rejection. Trusted provisioning and private token issuance are required to use payment routes with real application identities. No external cash settlement adapter, anonymous registration, wallet creation API, reversal API, held/fraud workflow, administrative release, reconciliation execution or statement Q&A is implemented. GitHub Actions was not executed remotely.

Milestone 4 can add independently executable read-only reconciliation using the existing job-lock, report and issue tables. Scheduling timezone, snapshot/cutoff policy and report semantics need its requirements review. This work stops at Milestone 3.
