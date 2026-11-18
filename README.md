# Digital Wallet & Ledger System

Latest review: [final release audit and requirement-to-code-to-test matrix](docs/release-audit.md), including the fresh 184/184 test run and unresolved PostgreSQL backend-exit investigation.

Airtribe Backend System Design assignment. Phase 6 completes all fourteen supplied mandatory HTTP endpoints, including authenticated provisioned registration, multiple wallets, ordered offset statements and full reversals. The backend retains atomic double-entry posting, exact idempotent replay, SQL fraud review, nightly reconciliation and bounded offline statement Q&A. Strict final assignment readiness remains conditional on the inaccessible PDF and the three-versus-seven reconciliation rubric interpretation.

The assignment PDF was not accessible. Implementation follows the user's reviewed requirements and Milestone 1 corrections; independent verification of the full PDF and exact question wording is not claimed.

## Milestone 2: safe internal transfers

`createTransferService` is callable internally and through integration tests. Its locked posting operation is shared with the authenticated HTTP transaction; routing, controllers, services and SQL repositories remain separate. The engine uses one checked-out pg client and explicit `BEGIN ISOLATION LEVEL READ COMMITTED`, `COMMIT`, and `ROLLBACK`.

It locks every distinct affected account using `SELECT ... FOR UPDATE`, one statement per account in ascending **numeric** ID order. All account locks are acquired before inserting transfer FK references, avoiding key-share-to-update lock upgrades. It then re-reads balances under those locks, validates every debited wallet and its owner, and inserts the request metadata, transfer and balanced ledger entries. The unchanged database triggers maintain stored balances and audit events; application code never applies a second balance update. Success is returned only after deferred checks pass at COMMIT.

READ COMMITTED is sufficient for these fixed, locked account-row predicates: competing writers wait and affordability uses the current locked balances. Unrelated wallets can proceed independently. SERIALIZABLE additionally detects broader predicate anomalies but may abort with 40001 and require a whole-transaction retry. This engine does not automatically retry ambiguous financial outcomes. The observed write-skew experiment shows why future aggregate fraud rules need their own locking/isolation design.

The unsafe test-only laboratory reproduced a lost update: two transactions each approved 40000 paise from a cached 50000 balance; final balances summed to 90000 rather than 50000. Production financial tables and triggers were untouched. Full two-session SQL transcripts and actual errors are in [docs/isolation.md](docs/isolation.md) and [docs/concurrency.md](docs/concurrency.md).

The historical Milestone 2 test run passed **90 tests across 9 files**, with no failures or skips. All **20 consecutive stampedes** submitted 100 concurrent 1000-paise requests against a 50000-paise source: every run had exactly 50 successful postings, 50 insufficient-funds failures, final source zero, balanced ledger entries and no unexpected errors/deadlocks. Each run used a bounded 20-session pool and fresh fixtures. Every run's measurements are in [docs/evidence/stampede.json](docs/evidence/stampede.json); the readable report lists all 20 rows.

```powershell
# Set TEST_DATABASE_URL to a dedicated PostgreSQL test database first.
npm.cmd run test:transfers
npm.cmd run test:experiments
npm.cmd run test:stampede
npm.cmd run docs:concurrency
```

The internal adapter remains available for existing concurrency experiments. It does not implement replay itself; the HTTP service owns request reservation, posting, response persistence and COMMIT on the same client. No nested transaction is used. See [Milestone 3 API and idempotency design](docs/payments.md) and [OpenAPI](docs/openapi.yaml).

| Endpoint/capability | Status |
| --- | --- |
| GET /health, GET /health/ready | Implemented, public operational checks |
| POST /transfers | Implemented, authenticated wallet-to-wallet payment |
| POST /transfers/topup | Implemented, administrator-confirmed settled cash-in |
| POST /transfers/withdraw | Implemented, wallet owner or administrator to cash-out |
| GET /transfers/{id} | Implemented, wallet participants or administrator |
| POST /internal/transfers | Not exposed |
| POST /users; POST /users/{id}/wallets | Implemented: provisioner registration and owner/admin zero-opening wallets |
| GET /wallets/{id}/balance; GET /wallets/{id}/statement | Implemented: SQL ownership and required LIMIT/OFFSET ordering |
| POST /transfers/{id}/reverse | Implemented: administrator-approved full compensation of every leg |
| POST /admin/reconciliation/run | Implemented: administrator-only durable 202 admission, UUID idempotency |
| GET /admin/reconciliation/runs/{id} | Implemented: administrator-only report and issues |
| POST /admin/risk/{transfer_id}/decision | Implemented: idempotent administrator release/reject |
| GET /admin/risk/queue | Implemented: administrator review and evidence |
| POST /users/{id}/statement/ask | Implemented: four SQL-backed intents, offline mock interpreter |

## Phase 6: final API and submission audit

The complete 14-endpoint status/authentication/validation/idempotency/test matrix is in [docs/submission-checklist.md](docs/submission-checklist.md). Required user creation is administrator-provisioned; no anonymous identity shortcut is used. A trusted first administrator and zero-balance cash-in/out accounts can be created explicitly with:

```powershell
docker compose run --rm --no-deps -T migrate node dist/infrastructure/database/bootstrap-admin.js --confirm-bootstrap
# Use the returned administrator ID with the trusted offline token issuer.
npm.cmd run --silent auth:token -- 1
```

Keep issued bearer tokens private. POST /users always creates a normal user; owners and administrators can create multiple zero-opening INR wallets. Balance/statement queries enforce authorization in SQL. Statements order immutable entries by created_at DESC, id DESC with validated LIMIT/OFFSET. Administrator-only reversal prevents a sender from unilaterally debiting a recipient; it inserts every inverse original leg under ordered locks and leaves original history intact.

A reproducible protected seed creates a NEW separate demo database: **1000 users, 2000 wallets, 100000 transfers and 200000 entries**, random seed 20261118. No trigger/FK bypass or balance rewrites occur; every transfer passes normal deferred checks. The restricted worker subsequently reported zero hits across all five reconciliation queries. The one-million-entry benchmark remains separate.

```powershell
npm.cmd run seed:demo
npm.cmd run verify:demo-seed
npm.cmd run benchmark:offset
npm.cmd run verify:clean-room -- --keep-running
npm.cmd run demo:verify
```

The clean-room tool uses independent project/ports/volume, privately generated local credentials, fresh migrations, the compiled API/worker, all fourteen HTTP endpoints and offline Q&A. The demo verifier asserts a successful transfer, exact retry, held evidence, zero-issue reconciliation and SQL-backed supporting IDs; it stops only the isolated demo project. No existing volume is deleted. [Five-minute demo commands](docs/demo-runbook.md) and [actual final verification](docs/final-verification.md) provide details and evidence.

The raw corruption fixture still reports seven valid findings from three known injected mutations. No unsupported causal grouping was invented. The supplied Milestone 4 instructions explicitly distinguish three underlying injected problems from raw failures; they do not require issue_count=3. Strict PDF/rubric-level verification remains unavailable. The [final release audit](docs/release-audit.md) provides actual database associations and the clarification question. GitHub Actions configuration is locally audited; no remote pass, Git commit, push or PR is claimed.

## Milestone 5: fraud detection and statement questions

Historical Milestone 5 verification passed **172 tests across 15 files**, including all earlier 140 tests and all 20 stampedes. Production payment wiring always evaluates the enabled database rule revisions under ordered account locks. The existing posting-only adapter remains for component regressions, fixture generation and baseline performance measurement; it has no public route or production bypass configuration.

The three configured rules are: more than five outgoing wallet attempts in ten minutes -> HOLD; amount greater than five times the posted outgoing 30-day average -> HOLD; first posted payee above 1,000,000 paise -> FLAG_AND_ALLOW. Held/rejected attempts count toward velocity; they do not affect the average. No qualifying average means no spike hold. Any HOLD dominates, while every matching rule is retained. Held 202 responses commit with flags/audit and zero ledger entries or balance movement. Administrator decisions recheck funds under locks, post at most once, and never rewrite the original payment response.

The worker processes closed-day risk flags in bounded resumable batches, using the rule evidence and last ten transfers as untrusted JSON. Valid two-sentence classifications are advisory only and cannot change financial state. The statement endpoint accepts natural-language questions for sent-to-person totals, received totals, largest transfer and counts. Strict model JSON selects only fixed parameterized SQL templates. Dates are inclusive UTC calendar days, account scope is always the authenticated caller, and every answer includes supporting transfer IDs. The offline grammar requires two ISO dates; it is not a claim of live trained-model understanding.

Ten executed sample questions, prompt-injection defenses and limits are in [docs/llm-statement-qa.md](docs/llm-statement-qa.md). [Fraud design](docs/fraud-detection.md) documents SQL, rule revisions, windows, indexes and admin review. The local 30-sample-per-mode latency study observed 20.410 ms baseline mean and 24.587 ms combined-rule mean; full samples/plans and nonadditive measurement caveats are preserved. [Milestone 5 verification](docs/milestone-five-verification.md) records actual commands, failures corrected and final results.

```powershell
# Use a dedicated TEST_DATABASE_URL for integration/benchmark fixtures.
npm.cmd run test:milestone-five
npm.cmd run benchmark:fraud
```

## Milestone 4: nightly reconciliation

Historical Milestone 4 verification passed **140 tests across 13 files**, including the earlier financial/idempotency regressions and all 20 stampedes. The five explicit SQL checks compare global totals, per-transfer totals, stored/derived balances, ledger-derived wallet overdrafts and orphan/lifecycle states. One REPEATABLE READ transaction holds the existing job row using FOR UPDATE NOWAIT; competing jobs exit busy without extra reports. All findings are observational: the worker never repairs financial records.

The independent Compose worker runs nightly at **00:05 UTC**, with a durable manual queue polled every five seconds. POST /admin/reconciliation/run requires an active administrator, UUID Idempotency-Key and empty JSON object; it commits the accepted report and saved 202 bytes atomically. GET /admin/reconciliation/runs/{id} returns current persisted status and issues. Accepted work survives API/worker restart. Nightly triggers can be disabled with RECONCILIATION_SCHEDULE_ENABLED=false while manual work still runs.

The isolated 10,000-transfer acceptance fixture injected three underlying mutations and reported seven raw violations: global 1, transfer 2, stored balance 3 and lifecycle 1. Nothing was suppressed to force issue_count to three. The isolated benchmark used **1,000,000 entries, 500,000 transfers and 10,000 receiving wallets**; actual five-query times were 116.488, 589.974, 446.239, 284.179 and 2005.553 ms. Full plans, scan/index choices and limitations are documented; these are local SELECT timings, not a production SLA.

See [reconciliation design and API](docs/reconciliation.md), [actual SQL performance](docs/reconciliation-performance.md), and [Milestone 4 verification](docs/milestone-four-verification.md). Migration 0007 adds operational report summaries, admission/read permissions and a pending-report index; financial tables and their invariants are unchanged.

```powershell
# Configure TEST_DATABASE_URL for a dedicated administrative test database first.
npm.cmd run test:reconciliation
npm.cmd run benchmark:reconciliation
npm.cmd run docs:reconciliation-performance
# After building the local Docker image and starting PostgreSQL:
npm.cmd run verify:reconciliation-worker
```

## Milestone 3: authentication and replay

Historical Milestone 3 verification passed **115 tests across 11 files**, including 20 HTTP payment integration tests, five authentication tests, all earlier tests and all 20 transfer stampedes. Typecheck, lint and build passed. Earlier environment/setup failures and their successful rerun are recorded in [docs/milestone-three-verification.md](docs/milestone-three-verification.md).

Every implemented POST requires a UUID Idempotency-Key header and a signed, expiring bearer token. The token's verified subject identifies an existing active user; the database supplies their role. Caller-supplied user IDs are never authentication. A trusted provisioner can run `npm.cmd run auth:token -- <existing-user-id>` after privately configuring AUTH_TOKEN_SECRET (at least 32 random bytes; generate the hex value using the command in .env.example). This issues a 15-minute token. Keep the output private. No token issuance HTTP endpoint, password login, automatic admin seed or anonymous registration exists. Empty secret configuration leaves health available and financial access closed with 503. TLS termination is required for deployment bearer-token transport.

The SHA-256 fingerprint covers version, authenticated user, POST method, canonical route and canonical JSON body. Object keys are recursively sorted; array order and supplied values remain significant. Amounts and IDs must be decimal strings; numbers are rejected. UUID casing is normalized. The same user/key reused on another operation produces 422 once the original completes.

For pre-provisioned test wallets 101 and 102, using a privately issued token in WALLET_TOKEN (POSIX shell example):

```sh
curl -i http://localhost:3000/transfers \
  -H "Authorization: Bearer $WALLET_TOKEN" \
  -H 'Idempotency-Key: 5f65c36a-8ddb-4caf-8f63-5a23942d07dc' \
  -H 'Content-Type: application/json' \
  --data '{"sourceAccountId":"101","destinationAccountId":"102","amountPaise":"50000"}'
```

Repeat the identical request/key to replay its saved result. Substitute actual test wallet IDs; these rows are not seeded. [Complete examples](docs/payments.md#curl-examples) cover top-up, withdrawal and retrieval.

A transaction-scoped nonblocking advisory lock on user/key detects running requests. It returns 409 with Retry-After: 1 while held. Under READ COMMITTED, a request obtaining the lock after the original commits sees and replays the saved result; after rollback it can execute once. UNIQUE(user_id,key) remains authoritative, with a one-second lock timeout protecting against writers outside this protocol. A hash collision can conservatively produce a temporary 409 but cannot select another user's response. No persisted processing record can be abandoned: existing deferred completion constraints require completion before commit.

The reservation, safe posting, trigger-generated audit events and original response bytes commit together. Replay sends BYTEA as a Buffer with its saved status and content type. Application JSON is not regenerated. Transport Date and connection headers can differ; body bytes, status, type and length are preserved. Cache-Control is no-store and ETags are disabled. Validation and deterministic business errors after reservation are saved using a savepoint rollback that removes all financial effects. Authentication/header/JSON parser failures are not reserved; infrastructure errors roll back everything. Unknown COMMIT outcomes return 503 and require retrying the identical request with the SAME key; never use a fresh key to recover uncertainty.

## Schema-design answers

### 1. Which nouns become tables, and why?

Persist identities (`users`), unified wallets/system accounts (`accounts`), requests and exact replay data (`idempotency_keys`), transfer facts (`transfers`), financial evidence (`ledger_entries`), decision history (`transfer_status_events`), versioned rules/matches (`fraud_rules`, `transfer_risk_flags`), the required job lock (`job_locks`), and reconciliation results (`reconciliation_reports`, `reconciliation_issues`). `schema_migrations` stores version/checksum metadata. Every table has a system-generated BIGINT primary key. Amounts/currency/status are attributes, statements are queries, administrators are users with a role, and AI Q&A is a future stateless adapter. There are no speculative Q&A or scheduling tables.

### 2. What relationships and cardinalities does the schema use?

A user owns multiple wallets; system accounts have no user owner. The unified accounts table avoids separate ledger identities and duplicated posting logic. A user has many idempotency keys; a creation request creates zero or one transfer. Each posted transfer has two or MORE ledger entries, each referencing one account; transfers/accounts are M:N through entries. A transfer has many immutable status events. Reversal attempts reference an original; at most one active/successful full reversal is allowed. Transfer/rule matches are M:N. Reports have many issues. The complete noun analysis, column types, FK/cardinality decisions and Mermaid diagram are in [docs/schema.md](docs/schema.md).

### 3. How are money, balances and accounting integrity represented?

Store positive BIGINT integer paise on ledger entries and a separate debit/credit direction. Deferred PostgreSQL triggers require at least two entries and equal debit/credit totals on every posted transfer; source and destination net amounts match its principal. Four-entry split postings are supported. User-wallet balances are credit-normal projections synchronously updated only by a ledger insert trigger and protected by a nonnegative CHECK. Computed-only balances avoid a projection but cost growing scans and still need concurrency control; unrestricted application dual writes risk divergence. Read-only reconciliation independently recomputes balances.

Ledger entries and status events are immutable. Ledger history describes posted money; status events describe requests, holds and administrative decisions. Held transfers reserve nothing and move no money; release must recheck current funds under ordered account locks. Reversals create new transfers and compensate every original ledger leg, never rewrite originals. Restricted runtime roles cannot modify balances directly, disable triggers, assume the financial owner, forge audit rows or bypass foreign keys. The service will own one explicit pg transaction; trigger functions never commit or open independent transactions.

## Idempotency and user creation

The dedicated table enforces UNIQUE(user_id,key), with UUID keys, SHA-256 request hashes, processing/completed state and saved final HTTP status/body/content type. BYTEA preserves response bytes exactly. Repeated completed requests must return those saved bytes/status even after resource state changes; never substitute a current-resource response. The same key with a different request hash returns 422; a running request returns 409 with a retry indication. The HTTP service implements this lifecycle transactionally.

Every implemented or future POST uses the authenticated **caller's** scope. For POST /users, an existing authenticated administrator/provisioner owns the key before creating the target user in the same transaction. Initial application-admin bootstrap is an out-of-band operation; no admin sample is seeded. Anonymous self-registration requires a separately approved verified-principal design if the PDF requires it. A nullable user ID, shared anonymous sentinel or unverified email is not a substitute for user-scoped uniqueness. Administrative release has its own request key; the transfer retains its original creation key.

## Setup

Requirements: Node.js 22.13+ within Node.js 22, npm, Docker Engine/Desktop and Compose. PowerShell uses npm.cmd because this machine blocks npm.ps1.

```powershell
npm.cmd ci
npm.cmd run setup:local
# If 5432 is occupied, change POSTGRES_PORT and all host database URL ports to 55432.
docker compose up --build -d --wait
Invoke-RestMethod http://localhost:3000/health
Invoke-RestMethod http://localhost:3000/health/ready
```

The existing ignored local .env already uses host PostgreSQL port 55432. Example passwords are local development values; set deployment secrets externally and URL-encode reserved characters in usernames/passwords used in URLs. No LLM key is needed.

Compose startup order is healthy PostgreSQL 17 -> one-shot migrate -> one-shot runtime-login provisioning -> API and worker. API/worker use separate non-superuser login identities; migration credentials are passed only to the administrative services. One multi-stage Dockerfile provides independently executable API, worker and administrative commands, with an unprivileged OS runtime user. The worker consumes durable manual admissions and runs the configured nightly reconciliation schedule. Shutdown drains active work and closes its pool; Compose allows 180 seconds for the 120-second reconciliation transaction plus a bounded explanation batch.

Local host development:

```powershell
docker compose up -d postgres
npm.cmd run migrate
npm.cmd run db:provision
npm.cmd run dev
# Separate terminal:
npm.cmd run dev:worker
```

DATABASE_URL is the API login, WORKER_DATABASE_URL is the worker login, and MIGRATION_DATABASE_URL is the administrative migration/provisioning connection. API_DATABASE_PASSWORD and WORKER_DATABASE_PASSWORD configure repeatable login provisioning. Host development loads .env for convenience; deployment API/worker containers receive no administrative URL or password. The database login provisioner creates infrastructure logins, not application users/admins.

`GET /health` checks process liveness; `GET /health/ready` performs SELECT 1 and returns 503 if PostgreSQL is unavailable. OpenAPI remains [docs/openapi.yaml](docs/openapi.yaml), describing only implemented routes.

## Verification

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
docker compose config --quiet
# Dedicated disposable database; never use the application database for tests:
docker compose exec -T postgres createdb -U wallet wallet_test
$env:TEST_DATABASE_URL='postgresql://<test-admin>:<test-password>@127.0.0.1:55432/wallet_test'
npm.cmd test
Remove-Item Env:TEST_DATABASE_URL
```

If wallet_test already exists, omit createdb. TEST_DATABASE_URL must contain a test/ci database-name segment; integration tests refuse ordinary application database names. Without it, DB tests are explicitly skipped. Unit/HTTP tests still run. Integration tests use real PostgreSQL and separately authenticated restricted logins; generated financial fixtures exist only in the test database. Migration tests also create uniquely named disposable databases to prove legacy upgrade and rollback, without deleting existing databases or Docker volumes.

CI provisions PostgreSQL 17, installs from the lockfile, type-checks, lints, runs all tests (including the isolation experiments and 20 stampedes), renders concurrency evidence, builds TypeScript, reruns compiled migrations, validates Compose and builds the Docker image. GitHub execution requires a later push; no push or PR is part of this milestone. Current results are recorded in [docs/final-verification.md](docs/final-verification.md). [Milestone 5 results](docs/milestone-five-verification.md) are historical. [Milestone 4 results](docs/milestone-four-verification.md) are historical. [Milestone 3 results](docs/milestone-three-verification.md) are historical. [Milestone 2 results](docs/milestone-two-verification.md) are historical. [Milestone 1 results](docs/milestone-one-verification.md) and [Phase 0 results](docs/phase-zero-verification.md) are historical.

## Architecture and migrations

```text
migrations/                       # 0001 baseline; 0002-0006 integrity; 0007 reconciliation metadata; 0008 fraud/explanation extension
src/app.ts                        # Dependency-injected Express app
src/server.ts                     # API executable
src/worker.ts                     # Independent worker executable
src/config/                       # Zod environment validation
src/routes/                       # HTTP route mapping
src/controllers/                  # HTTP responses
src/services/                     # Service coordination
src/repositories/                 # Explicit parameterized queries
src/infrastructure/auth.ts        # Signed bearer verification; trusted offline issuer helper
src/infrastructure/database/      # Pool, migrations, runtime-login provisioning
tests/                            # HTTP/config, schema/privilege and migration tests
docs/schema.md                    # Complete implemented schema and ER diagram
docs/schema-proposal.md           # Corrected design decisions
.github/workflows/ci.yml
Dockerfile
compose.yaml
```

SQL access uses pg, not an ORM. Migrations execute on a dedicated client under a transaction-scoped advisory lock, verify checksums, and commit/roll back the whole pending run. 0002 upgrades migration metadata without rewriting 0001 or resetting a database. Add new ordered NNNN_description.sql files; never edit applied files. Migration SQL must support transactional DDL and contain no transaction-control statements or CREATE INDEX CONCURRENTLY. No down migration/reset is performed.

The least-privilege runtime groups are wallet_ledger_api and wallet_ledger_worker; domain objects belong to non-login wallet_ledger_owner. Initial role creation requires an administrative migration connection. Provisioning rejects unsafe existing login attributes/memberships. Owners/superusers remain a trusted administrative boundary; runtime roles cannot elevate to them.

For Milestone 2's new-transfer path, acquire **every** affected account lock with FOR UPDATE before creating parent FK references, re-read funds, then insert request/transfer/entries and save the result before COMMIT. The trigger's own weaker nested locks are reentrant because the service already owns the stronger locks. Future existing-parent release/reversal paths must integrate parent locks consistently with this account order. No external/LLM call runs while holding financial locks. The HTTP service reuses the same ordered posting operation after reserving the request; request reservations reference users, not accounts, and do not change account-lock ordering.

The reconciliation worker uses SELECT ... FOR UPDATE NOWAIT on the named job_locks row throughout one REPEATABLE READ transaction. It checks the full visible ledger; report_date is the UTC admission date and snapshot_at labels execution. It does not claim a historical midnight close. No distributed lease framework exists. The PDF remains unavailable; UTC scheduling and other assumptions are documented explicitly.

## Workspace and lifecycle

The repository remains at C:\Airtribe\digital-wallet-ledger-system. Relocation to C:\Airtribe\BackendSystemDesign\digital-wallet-ledger-system is non-blocking but Windows still holds an open directory handle. No forced move, other-repository changes or volume deletion was performed. Release the handle before retrying from outside the source directory.

`docker compose stop` stops only this project's services. `docker compose down` removes its containers/network while preserving the named PostgreSQL volume. Do not delete volumes to initialize or rerun migrations.

Phase 6 completes the supplied fourteen-endpoint contract and the safe seed/demo/startup tools. External settlement and a live paid model adapter remain outside scope; the offline mock is usable without keys. The authoritative PDF remains inaccessible; its precise reporting rubric is unverified. The release audit distinguishes the supplied three-underlying-problems requirement from an unconfirmed literal raw-count interpretation. No optional sharding is implemented.
