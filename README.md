# Digital Wallet & Ledger System

## Project overview

A digital wallet backend built for the Airtribe Backend System Design assignment. It models INR money movement through an immutable double-entry ledger, with explicit PostgreSQL transactions, concurrent transfer safety and exact idempotent HTTP responses.

The project includes an independently executable background worker, rule-based fraud review, reconciliation reports and SQL-backed statement questions. It is an engineering portfolio and assignment implementation; external bank settlement is outside its scope.

## Key features

- Administrator-provisioned users and multiple INR wallets per user.
- Integer paise amounts, balanced ledger postings and database-enforced nonnegative wallet balances.
- Ordered account locks, atomic transfers and administrator-approved full reversals.
- Caller-scoped UUID idempotency keys with replay of the original response bytes.
- Nightly reconciliation, durable manual runs and persisted issues.
- Configurable velocity, amount spike and new payee rules, with held transfers and audited administrative release/rejection.
- Bounded offline risk explanations and statement interpretation, with fixed, ownership-scoped SQL answers.
- Fourteen domain endpoints, OpenAPI documentation, migrations, Docker Compose and automated acceptance tests.

## Technology stack

| Component | Technology |
| --- | --- |
| Runtime | Node.js 22, TypeScript in strict mode |
| HTTP and validation | Express 5, Zod |
| Database | PostgreSQL 17, explicit parameterized SQL through `pg` |
| Tests | Vitest, Supertest, real PostgreSQL integration fixtures |
| Tooling | npm, ESLint, Docker Compose, GitHub Actions |
| API documentation | OpenAPI 3.1 |

## High-level architecture

```mermaid
flowchart LR
  Client["API client"] --> API["Express routes and controllers"]
  API --> Services["Application services"]
  Services --> SQL["Parameterized SQL repositories"]
  SQL --> DB[("PostgreSQL 17")]
  Worker["Independent background worker"] --> DB
  Services --> Mock["Bounded offline LLM mock"]
  Worker --> Mock
```

Services coordinate explicit transactions; repositories contain SQL. PostgreSQL enforces ledger integrity and maintains balance projections. The worker runs reconciliation and advisory explanation batches. Model output never authorizes money movement or becomes executable SQL.

Migration/provisioning services use administrative database credentials. The API and worker use separate restricted database logins. See the [architecture](docs/architecture.md) and [schema with ER diagram](docs/schema.md).

## Prerequisites

- Git.
- Docker Engine or Docker Desktop with Docker Compose v2, running Linux containers.
- Node.js **22.13 or later within Node.js 22**, with npm, for environment setup, tests and demonstration scripts.
- Available host ports: **3000** for the API and **5432** for PostgreSQL by default.

A separate host PostgreSQL installation and an LLM API key are not required.

## Quick start using Docker Compose

```sh
git clone https://github.com/kamakshimathu/digital-wallet-ledger-system.git
cd digital-wallet-ledger-system
node scripts/setup-local.mjs
```

The setup script copies [.env.example](.env.example) to an ignored `.env` and generates a private random `AUTH_TOKEN_SECRET`. It uses only Node.js built-ins; installing host npm dependencies is not necessary for this step. An existing `.env` is preserved unchanged.

Review `.env` before startup:

- The example database passwords are for local development only. Keep private values out of Git.
- Keep `AUTH_TOKEN_SECRET` nonempty. If configuring `.env` manually, follow the private key-generation command in `.env.example`.
- If changing database passwords, also update the corresponding host connection URLs. URL-encode reserved characters in URL credentials.
- If port 5432 is occupied, change `POSTGRES_PORT` and the port in `DATABASE_URL`, `WORKER_DATABASE_URL` and `MIGRATION_DATABASE_URL`. `PORT` controls the published API port.

```sh
docker compose up --build -d --wait
docker compose ps
```

Open these URLs, using the configured API port if changed:

- <http://localhost:3000/health> ? process liveness.
- <http://localhost:3000/health/ready> ? database connectivity; returns `{"status":"ok","database":"up"}` when ready.

Compose starts healthy PostgreSQL, applies all eight versioned migrations, provisions database logins, then starts the API and worker. Migrations verify checksums and serialize concurrent runners; restarts apply only pending migrations. Startup creates no funded wallets or sample financial transactions. After environment setup, plain `docker compose up` also starts the stack in the foreground.

To stop services while retaining their data:

```sh
docker compose stop
```

`docker compose down` also preserves the named PostgreSQL volume. Do not add `--volumes` when retaining data. Changing `POSTGRES_PASSWORD` alone does not rotate a password already initialized in an existing PostgreSQL volume.

## Initial setup and demonstration

**Provision the first administrator explicitly** after Compose startup:

```sh
docker compose run --rm --no-deps -T migrate node dist/infrastructure/database/bootstrap-admin.js --confirm-bootstrap
```

This trusted administrative command creates the first application administrator and zero-balance cash-in/cash-out accounts. It refuses conflicting existing administrator state and prints the administrator ID. Database-login provisioning alone does not create application users.

For manual API exploration, install the host tools and issue a short-lived bearer token for the returned ID:

```sh
npm ci
npm run --silent auth:token -- <administrator-id>
```

Replace `<administrator-id>` with the actual returned ID. The issuer reads the private signing secret from `.env`; keep its output private. This is an operator tool, not a public login endpoint. Use the administrator token to provision normal users through `POST /users`; owners or administrators can then create zero-opening wallets. Request examples and authorization rules are in [OpenAPI](docs/openapi.yaml) and the [payment guide](docs/payments.md).

**Run the automated reviewer demo** with a fresh isolated fixture:

```sh
npm ci
npm run verify:clean-room -- --keep-running
npm run demo:verify
```

Run this pair once per fresh fixture. Preparation builds a separate Compose project with independent ports, database and volume, generates private credentials, bootstraps identities and exercises all fourteen endpoints. The demo then verifies a transfer and its entries, an identical retry, a held transfer/risk flag, reconciliation and a statement question with SQL evidence. It stops its isolated services afterward without deleting their volume. The [five-minute runbook](docs/demo-runbook.md) provides a guided PowerShell walkthrough; the npm commands above are portable.

**Generate the assignment-scale dataset** separately, with the main Compose PostgreSQL/provisioning services available and host connection URLs matching `.env`:

```sh
npm run seed:demo
npm run verify:demo-seed
```

The seed creates a new database containing **1,000 users, 2,000 user wallets, 100,000 transfers and 200,000 ledger entries**. It keeps normal financial protections enabled and never resets the application database. Verification uses the restricted worker login. Seeds are separate from the small HTTP demo and do not automatically retarget the running API.

Verification and demo scripts refresh files under `docs/evidence/`; running them can leave documentation artifacts modified in the working tree.

## API overview

All domain endpoints require a signed bearer token and an active user. Every POST also requires a UUID `Idempotency-Key`. IDs and paise amounts are JSON decimal strings, preserving BIGINT precision. A completed identical request replays its saved response; changed requests with the same caller/key are rejected.

| Method | Endpoint | Purpose / access |
| --- | --- | --- |
| POST | `/users` | Provision a normal user; administrator |
| POST | `/users/{id}/wallets` | Create a wallet; owner or administrator |
| GET | `/wallets/{id}/balance` | Read balance; owner or administrator |
| GET | `/wallets/{id}/statement` | Ordered, paginated entries; owner or administrator |
| POST | `/transfers/topup` | Record confirmed cash-in; administrator |
| POST | `/transfers` | Transfer between wallets; source owner or administrator |
| POST | `/transfers/withdraw` | Record cash-out; source owner or administrator |
| POST | `/transfers/{id}/reverse` | Full compensating reversal; administrator |
| GET | `/transfers/{id}` | Read entries and status history; participant or administrator |
| POST | `/admin/reconciliation/run` | Queue a durable reconciliation run; administrator |
| GET | `/admin/reconciliation/runs/{id}` | Read report and issues; administrator |
| GET | `/admin/risk/queue` | Inspect held transfers and flags; administrator |
| POST | `/admin/risk/{transfer_id}/decision` | Release or reject a held transfer; administrator |
| POST | `/users/{id}/statement/ask` | Ask about the authenticated user's own statement |

Operational health endpoints are public. See [OpenAPI](docs/openapi.yaml) for request/response schemas and the [endpoint compliance matrix](docs/submission-checklist.md) for validation, access and test coverage.

## Running tests

Install host dependencies, then run static checks and the production build:

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
```

`npm test` runs the suite. Database-dependent tests are **skipped unless `TEST_DATABASE_URL` is present in the process environment**; a run with those skips is not a full integration verification. Tests use real PostgreSQL rather than mocked financial persistence.

For the complete suite, use a dedicated test database on a development/test PostgreSQL cluster. **Never point tests at the application database or a production cluster.** With the default Compose administrator name, create it once:

```sh
docker compose exec -T postgres createdb -U wallet wallet_test
```

If `POSTGRES_USER` was changed, substitute that administrative user. If `wallet_test` already exists, omit creation. The test connection must have administrative privileges to create isolated fixture databases and roles.

Add `TEST_DATABASE_URL` to the ignored `.env`, using the host, port and URL-encoded administrative credentials from `MIGRATION_DATABASE_URL`, but with database name `wallet_test`:

```dotenv
TEST_DATABASE_URL=postgresql://<test-admin>:<URL-encoded-test-password>@127.0.0.1:<POSTGRES_PORT>/wallet_test
```

Replace every placeholder. The database name must contain a `test` or `ci` segment; the test guard rejects ordinary application database names. npm/Vitest do not automatically load this file for tests. Node's environment-file option provides a portable invocation:

```sh
node --env-file=.env node_modules/vitest/vitest.mjs run
```

Run the concurrency acceptance test or isolation experiments independently with the same environment:

```sh
node --env-file=.env node_modules/vitest/vitest.mjs run tests/stampede.integration.test.ts
node --env-file=.env node_modules/vitest/vitest.mjs run tests/isolation.integration.test.ts
npm run docs:concurrency
```

If `TEST_DATABASE_URL` is already exported in the shell, the equivalent npm scripts are `npm test`, `npm run test:stampede` and `npm run test:experiments`. Other focused scripts include `test:payments`, `test:reconciliation` and `test:milestone-five`. Some fixtures deliberately corrupt data only inside guarded, newly created test databases. Fixture databases are retained rather than deleting existing databases or volumes.

[GitHub Actions](https://github.com/kamakshimathu/digital-wallet-ledger-system/actions) configures fresh PostgreSQL 17, dependency installation, typecheck, lint, build, migrations, the complete suite, concurrency evidence validation, Compose validation and an image build. Local verification results below do not assert a successful remote CI run.

## Database design and important technical decisions

**Unified accounts.** `accounts` represents both user wallets and system clearing accounts. One user can own many wallets; system accounts have no user owner. Every table has a generated BIGINT primary key. Email and phone are business attributes that can change, so they are not identity keys or foreign-key targets.

**Double-entry accounting.** Each posted transfer has at least two positive BIGINT ledger amounts with a separate debit/credit direction. Deferred checks require balanced totals and correct endpoint amounts; split postings are supported. Ledger entries and status history are immutable. Reversals insert new referenced transfers and inverse entries rather than editing originals.

**Stored versus computed balances.** Stored wallet balances are projections updated synchronously by database ledger-insert triggers in the same transaction. This gives inexpensive balance reads and supports locked affordability checks. Computing balances from the ledger avoids a stored projection but requires growing aggregations and still needs concurrency control. Reconciliation independently recomputes balances and reports divergence; it does not repair financial records. Nonnegative wallet balances are enforced by a database constraint.

**Read Committed versus Serializable.** Transfers use explicit Read Committed transactions and lock all affected accounts in ascending numeric ID order before checking current funds. This protects fixed-account posting predicates while allowing unrelated wallets to proceed. Serializable can also detect broader predicate/write-skew anomalies, at the cost of serialization failures and whole-transaction retry handling. Ambiguous financial commits are not blindly retried; clients must reuse the original idempotency key. See the [executed isolation experiments](docs/isolation.md).

**Holds and reconciliation.** Holds reserve no funds and create no ledger entries; administrative release rechecks funds under locks. Reconciliation uses one Repeatable Read snapshot and a `FOR UPDATE NOWAIT` job-row lock. Its default nightly schedule is **00:05 UTC**; manual requests are durably queued and return HTTP 202. Reports describe the full visible ledger at execution, not a historical midnight close.

Full noun analysis, relationships, columns, indexes and constraints are in [schema.md](docs/schema.md).

## Assignment milestones and deliverables

| Milestone | Implemented scope | Detailed deliverable |
| --- | --- | --- |
| 1 ? Schema | Noun analysis, relationships, unified accounts, financial invariants, migrations and ER diagram | [Schema](docs/schema.md) |
| 2 ? Concurrency | Atomic transfers, lock ordering, SQL isolation experiments and twenty-run acceptance | [Isolation](docs/isolation.md), [concurrency](docs/concurrency.md) |
| 3 ? Idempotency and HTTP | Signed identity, caller-scoped keys, exact replay and payment APIs | [Payments](docs/payments.md), [OpenAPI](docs/openapi.yaml) |
| 4 ? Reconciliation | Nightly/manual jobs, consistent checks, corruption acceptance and query plans | [Reconciliation](docs/reconciliation.md), [performance](docs/reconciliation-performance.md) |
| 5 ? Fraud and statement Q&A | Three rules, held-transfer review, advisory explanations and SQL-backed answers | [Fraud](docs/fraud-detection.md), [Q&A](docs/llm-statement-qa.md) |

The completed API includes provisioned registration, multiple wallets, balance/statements and full reversals. The [release audit](docs/release-audit.md) maps requirements to code, tests and evidence.

## Performance and verification highlights

The recorded local release audit passed **184 tests across 16 files with no skips**, including **20/20 stampede runs**. Each stampede submitted 100 requests through a bounded 20-session pool: exactly 50 posted and 50 failed for insufficient funds, with no unexpected errors or negative source balance.

| Experiment | Recorded result | Evidence |
| --- | --- | --- |
| Protected assignment seed | 100,000 valid transfers, 200,000 entries; equal debit/credit totals and zero reconciliation issues | [Seed evidence](docs/evidence/demo-seed.json) |
| Reconciliation query plans | Actual plans over 1,000,000 entries and 500,000 transfers | [Plans and methodology](docs/reconciliation-performance.md) |
| Statement pagination | 50 rows at offsets 0 and 100,000; measured 0.253 ms and 146.452 ms respectively | [Actual plans](docs/evidence/statement-offset.json) |
| Fresh startup and five-point demo | Isolated Compose initialization, all fourteen endpoints and offline Q&A exercised | [Startup evidence](docs/evidence/clean-room.json), [demo evidence](docs/evidence/demo-run.json) |

These are recorded local observations, not production latency guarantees. The million-entry SELECT benchmark uses a documented isolated bulk fixture; it does not measure protected financial write throughput. The protected seed is a separate dataset. Full commands and limitations are in the [verification report](docs/final-verification.md) and [release audit](docs/release-audit.md).

## Documentation index

| Document | Contents |
| --- | --- |
| [Architecture](docs/architecture.md) | Components, transaction boundaries and trust boundaries |
| [Schema and ER diagram](docs/schema.md) | Nouns, tables, relationships, constraints and indexes |
| [OpenAPI](docs/openapi.yaml) | Complete endpoint schemas and responses |
| [Payments](docs/payments.md) | Authentication, idempotency and HTTP examples |
| [Isolation](docs/isolation.md) / [concurrency](docs/concurrency.md) | SQL transcripts, anomalies and stampede results |
| [Reconciliation](docs/reconciliation.md) / [query plans](docs/reconciliation-performance.md) | Scheduling, report semantics, corruption tests and performance |
| [Fraud detection](docs/fraud-detection.md) / [statement Q&A](docs/llm-statement-qa.md) | Rules, review, mock provider and injection defenses |
| [Five-minute demo](docs/demo-runbook.md) | Guided request-to-ledger demonstration |
| [Submission checklist](docs/submission-checklist.md) | Endpoint authorization, validation and coverage matrix |
| [Final verification](docs/final-verification.md) / [release audit](docs/release-audit.md) | Recorded checks, requirement traceability and unresolved investigations |

Verification documents retain historical results; their statements about publication or repository state describe the audit stage at which they were written.

## Known limitations

- The provider is a **deterministic offline mock**, not a live trained model. It supports four statement intents and requires two explicit ISO dates. Answers come from fixed SQL; no live-model understanding was tested.
- Top-up and withdrawal record clearing movements; no bank or payment-provider settlement adapter is implemented. Authentication uses trusted operator-issued tokens rather than public signup/password login.
- Three deliberate corruptions produce **seven legitimate raw reconciliation findings**. All are retained; the controlled fixture's provenance explains their association. See the [acceptance investigation](docs/release-audit.md#three-corruptions-versus-seven-findings).
- The assignment PDF was unavailable for independent verification. Requirement traceability follows the documented assignment scope; an exact PDF/rubric interpretation is not asserted.
- One recorded PostgreSQL backend-exit incident has an unresolved underlying cause. Later successful runs do not establish a fix; the [release audit](docs/release-audit.md#postgresql-recovery-investigation) preserves the evidence and uncertainty.
- Large-offset pagination performs increasing work. Benchmark results do not establish production capacity; sharding is not implemented.
