
# Digital Wallet & Ledger System

> A financial systems engineering project demonstrating reliable money movement, immutable double-entry accounting, concurrency-safe transactions and idempotent APIs.

[![CI](https://github.com/kamakshimathu/digital-wallet-ledger-system/actions/workflows/ci.yml/badge.svg)](https://github.com/kamakshimathu/digital-wallet-ledger-system/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&logoColor=white)

## Overview

Financial systems must remain correct under concurrent requests, duplicate submissions, partial failures and inconsistent application state.

This project explores how a digital wallet backend can address these challenges through database-enforced financial invariants, explicit transaction boundaries, immutable accounting records and reliable API contracts.

The system supports wallet management, money transfers, transaction reversals, reconciliation, rule-based fraud detection and controlled statement analysis.

Rather than treating money movement as conventional CRUD operations, the implementation prioritises financial correctness, consistency, auditability and operational reliability.

## Engineering Highlights

| Metric | Recorded Result |
|--------|----------------|
| Automated tests | 184 passing across 16 test files |
| Concurrency experiments | 20 successful acceptance runs |
| Concurrent requests per experiment | 100 |
| Financial transfer seed dataset | 100,000 transfers |
| Protected ledger dataset | 200,000 ledger entries |
| Query performance benchmark | 1,000,000 ledger entries |
| Seeded users | 1,000 |
| Seeded user wallets | 2,000 |
| Domain API endpoints | 14 |
| Database migrations | 8 |

These results represent recorded verification in controlled local environments, not production throughput or latency guarantees.

[Verification Report](docs/final-verification.md) · [Engineering Audit](docs/release-audit.md) · [CI History](https://github.com/kamakshimathu/digital-wallet-ledger-system/actions)

## Table of Contents

- [System Architecture](#system-architecture)
- [Core Capabilities](#core-capabilities)
- [Technology Stack](#technology-stack)
- [Engineering Decisions](#engineering-decisions)
- [Concurrency and Financial Integrity](#concurrency-and-financial-integrity)
- [Security and Reliability](#security-and-reliability)
- [Performance and Verification](#performance-and-verification)
- [API Reference](#api-reference)
- [Getting Started](#getting-started)
- [Demonstration](#demonstration)
- [Testing](#testing)
- [Continuous Integration](#continuous-integration)
- [Project Structure](#project-structure)
- [Technical Documentation](#technical-documentation)
- [Limitations and Future Development](#limitations-and-future-development)

## System Architecture

The application follows a layered architecture with explicit separation between HTTP handling, business logic, financial persistence and background processing.

```mermaid
flowchart LR
    Client[API Client]
    API[Express API]
    Controllers[Routes and Controllers]
    Services[Application Services]
    Repositories[SQL Repositories]
    DB[(PostgreSQL 17)]
    Worker[Background Worker]
    Intelligence[Offline Intelligence Provider]

    Client --> API
    API --> Controllers
    Controllers --> Services
    Services --> Repositories
    Repositories --> DB
    Worker --> DB
    Services --> Intelligence
    Worker --> Intelligence
```

### Architectural Responsibilities

| Layer | Responsibility |
|-------|----------------|
| API | HTTP routing, authentication and request validation |
| Controllers | Request handling and response mapping |
| Services | Business rules and transaction orchestration |
| Repositories | Parameterised SQL and persistence |
| PostgreSQL | Financial invariants, ledger integrity and balance projections |
| Background worker | Scheduled reconciliation and advisory explanation processing |
| Intelligence provider | Bounded, non-authoritative statement and risk explanations |

Application services coordinate transactions, while PostgreSQL provides the final layer of financial integrity enforcement.

The API and background worker operate using separate restricted database identities.

For additional details:

- [System Architecture](docs/architecture.md)
- [Database Schema and ER Diagram](docs/schema.md)

## Core Capabilities

### Wallet and Account Management

- Administrator-provisioned users.
- Multiple INR wallets per user.
- User-owned wallets and system clearing accounts.
- Integer-based monetary representation using paise.
- Balance retrieval and paginated transaction statements.
- Ownership-based authorisation.

### Financial Transaction Processing

- Wallet-to-wallet transfers.
- Confirmed cash-in and cash-out recording.
- Immutable double-entry ledger postings.
- Atomic transaction execution.
- Database-enforced nonnegative wallet balances.
- Full compensating transaction reversals.
- Auditable transaction status history.

### Idempotent APIs

- Caller-scoped UUID idempotency keys.
- Exact replay of completed HTTP responses.
- Detection of conflicting payloads using the same key.
- Protection against duplicate financial operations.
- Explicit handling of ambiguous financial commits.

### Reconciliation

- Scheduled nightly reconciliation.
- Durable, manually triggered reconciliation jobs.
- Independent recomputation of balances from ledger entries.
- Detection and persistence of financial discrepancies.
- Snapshot-consistent reconciliation reports.
- Protection against overlapping reconciliation execution.

### Fraud Detection and Review

Configurable risk rules identify potentially suspicious transfers:

- Transaction velocity.
- Unusual transaction amounts.
- Transfers to new payees.

Flagged transfers can enter a review workflow in which administrators release or reject the transaction.

Held transfers do not create ledger entries or reserve funds. Funds are checked again when an administrator authorises release.

### Controlled Statement Intelligence

The system includes a bounded statement analysis and risk explanation interface.

Its design deliberately separates advisory intelligence from financial authority:

- Statement questions map to fixed SQL-backed intents.
- Queries remain scoped to the authenticated user's data.
- Financial operations cannot be authorised by model output.
- Generated content is never executed as SQL.
- The included provider is a deterministic offline mock.

This demonstrates the architectural boundary between advisory intelligence and authoritative financial processing without requiring external model credentials.

## Technology Stack

| Category | Technologies |
|----------|--------------|
| Runtime | Node.js 22 |
| Language | TypeScript, strict mode |
| API framework | Express 5 |
| Request validation | Zod |
| Database | PostgreSQL 17 |
| Database access | Parameterised SQL using `pg` |
| Testing | Vitest, Supertest |
| Integration testing | Real PostgreSQL fixtures |
| API specification | OpenAPI 3.1 |
| Containerisation | Docker, Docker Compose |
| Continuous integration | GitHub Actions |
| Code quality | ESLint, TypeScript type checking |

## Engineering Decisions

### 1. Immutable Double-Entry Accounting

Every posted transfer creates balanced ledger entries.

```mermaid
flowchart TD
    Request[Transfer Request]
    Transaction[Atomic Database Transaction]
    Source[Source Account]
    Destination[Destination Account]
    Ledger[(Immutable Ledger)]
    Balance[Balance Projections]

    Request --> Transaction
    Transaction --> Source
    Transaction --> Destination
    Source --> Ledger
    Destination --> Ledger
    Ledger --> Balance
```

Ledger entries use positive integer amounts with separate debit and credit directions.

Database checks enforce:

- Balanced debit and credit totals.
- Valid transfer endpoint amounts.
- Nonnegative user-wallet balances.
- Immutable financial records.

Reversals create new compensating transactions rather than modifying historical ledger entries.

This preserves the financial audit trail.

### 2. Integer-Based Monetary Representation

Monetary amounts are represented as integer paise rather than floating-point values.

Database identifiers and monetary amounts use BIGINT-compatible representations and are exposed through APIs as decimal strings.

This avoids floating-point rounding errors and JavaScript number precision limitations.

### 3. Unified Account Model

User wallets and system clearing accounts share a common account model.

This provides a consistent representation for:

- Internal wallet transfers.
- Cash-in and cash-out movements.
- Financial postings.
- Balance projections.
- Reconciliation.

Generated identifiers are used as primary keys instead of mutable attributes such as email addresses or phone numbers.

### 4. Stored Balances with Independent Reconciliation

The system maintains stored balance projections that are updated synchronously when ledger entries are inserted.

This provides efficient balance reads while preserving transactional consistency.

The trade-off is that stored projections introduce additional state that must remain consistent with the ledger.

To address this, reconciliation independently recomputes balances from immutable ledger entries and reports discrepancies.

Reconciliation does not silently repair financial records.

### 5. Transaction Isolation and Lock Ordering

Financial transfers use explicit PostgreSQL Read Committed transactions with ordered account-level locks.

Affected accounts are locked in ascending identifier order before funds are checked and financial entries are posted.

This design:

- Serialises conflicting operations on the same accounts.
- Reduces deadlock risk through consistent lock ordering.
- Allows unrelated wallets to process transactions independently.
- Prevents concurrent requests from spending the same available funds.

Serializable isolation was also explored through controlled database experiments.

The implementation documents the trade-offs between stronger isolation guarantees, transaction retries and operational complexity.

[Transaction Isolation Experiments](docs/isolation.md)

### 6. Exact Idempotent Response Replay

Financial APIs must tolerate network failures and client retries without applying the same operation twice.

```mermaid
flowchart TD
    A[POST Request with Idempotency Key]
    B{Existing Caller and Key?}
    C[Execute Financial Operation]
    D[Persist Completed Response]
    E{Same Request Payload?}
    F[Replay Original Response]
    G[Reject Conflicting Request]

    A --> B
    B -->|No| C
    C --> D
    B -->|Yes| E
    E -->|Yes| F
    E -->|No| G
```

Completed identical requests replay their saved response.

Requests that reuse an existing key with a different payload are rejected.

Ambiguous financial commits are not blindly retried as new operations.

[Idempotency and Payment Design](docs/payments.md)

### 7. Background Processing

Reconciliation and advisory explanation batches execute through an independently running background worker.

Reconciliation uses:

- Durable job state.
- Repeatable Read snapshots.
- Explicit job-row locking.
- Scheduled and manually triggered execution.

This separates background operational workloads from synchronous HTTP request processing.

[Reconciliation Architecture](docs/reconciliation.md)

## Concurrency and Financial Integrity

A core verification scenario evaluates how the system behaves when multiple requests compete for the same limited wallet balance.

### Concurrent Transfer Experiment

```mermaid
flowchart TD
    A[100 Transfer Requests]
    B[20-Session Database Connection Pool]
    C[Atomic Transfer Processing]
    D[50 Successfully Posted]
    E[50 Rejected - Insufficient Funds]
    F[Financial Invariants Preserved]

    A --> B
    B --> C
    C --> D
    C --> E
    D --> F
    E --> F
```

### Recorded Results

| Verification | Result |
|--------------|--------|
| Requests submitted per run | 100 |
| Database connection pool | 20 sessions |
| Successfully posted transfers | 50 |
| Insufficient-funds rejections | 50 |
| Unexpected errors | 0 |
| Negative source balances | 0 |
| Successful experimental runs | 20/20 |

The experiment validates the interaction between transaction isolation, account locking, balance validation and database constraints.

It demonstrates correctness under contention rather than maximum production throughput.

[Concurrency Report](docs/concurrency.md) · [Recorded Evidence](docs/evidence/stampede.json)

## Security and Reliability

The system implements several defensive engineering practices.

| Concern | Implementation |
|---------|----------------|
| Authentication | Signed bearer tokens |
| Authorisation | Owner and administrator access controls |
| SQL injection | Parameterised queries |
| Monetary precision | Integer paise and BIGINT-compatible values |
| Duplicate operations | Caller-scoped idempotency keys |
| Concurrent spending | Ordered account locks |
| Financial corruption | Database constraints and reconciliation |
| Auditability | Immutable ledger entries and status history |
| Database access | Separate restricted runtime identities |
| Configuration secrets | Local environment configuration |
| Intelligence safety | Fixed SQL intents and non-authoritative model output |

Database migrations and administrative provisioning operate separately from restricted runtime services.

Operational health and database readiness endpoints support service monitoring.

## Performance and Verification

Performance experiments focus on financial correctness, query behaviour and database access patterns.

### Dataset Verification

The protected seed dataset contains:

| Entity | Count |
|--------|------:|
| Users | 1,000 |
| User wallets | 2,000 |
| Transfers | 100,000 |
| Ledger entries | 200,000 |

The recorded verification confirmed balanced debit and credit totals with zero reconciliation issues.

[Dataset Evidence](docs/evidence/demo-seed.json)

### Query Performance

An isolated bulk fixture was used to examine reconciliation query plans over:

- 1,000,000 ledger entries.
- 500,000 transfers.

The experiment captures actual PostgreSQL query plans and execution behaviour.

[Performance Analysis](docs/reconciliation-performance.md)

### Pagination Trade-offs

A statement pagination experiment illustrates the increasing cost of large SQL offsets.

| Query | Recorded Execution Time |
|-------|------------------------:|
| 50 rows at offset 0 | 0.253 ms |
| 50 rows at offset 100,000 | 146.452 ms |

These observations highlight a potential opportunity for keyset pagination when extending the system.

The measurements are environment-specific and do not represent production latency guarantees.

[Pagination Evidence](docs/evidence/statement-offset.json)

## API Reference

The API exposes fourteen domain endpoints.

All domain endpoints require an authenticated, active user. POST requests additionally require a UUID `Idempotency-Key`.

### Wallet Management

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/users` | Provision a user |
| POST | `/users/{id}/wallets` | Create a wallet |
| GET | `/wallets/{id}/balance` | Retrieve a wallet balance |
| GET | `/wallets/{id}/statement` | Retrieve ledger entries |

### Financial Transactions

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/transfers/topup` | Record confirmed cash-in |
| POST | `/transfers` | Transfer funds between wallets |
| POST | `/transfers/withdraw` | Record cash-out |
| POST | `/transfers/{id}/reverse` | Create a full compensating reversal |
| GET | `/transfers/{id}` | Retrieve transfer details and history |

### Reconciliation and Risk

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/admin/reconciliation/run` | Queue reconciliation |
| GET | `/admin/reconciliation/runs/{id}` | Retrieve reconciliation results |
| GET | `/admin/risk/queue` | Retrieve held transfers |
| POST | `/admin/risk/{transfer_id}/decision` | Release or reject a held transfer |

### Statement Intelligence

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/users/{id}/statement/ask` | Submit an ownership-scoped statement question |

### Operational Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Application liveness |
| GET | `/health/ready` | Database readiness |

See the complete [OpenAPI 3.1 Specification](docs/openapi.yaml) for request schemas, response schemas, validation rules and access requirements.

## Getting Started

### Prerequisites

- Git.
- Node.js 22.13 or later within Node.js 22.
- npm.
- Docker Engine or Docker Desktop.
- Docker Compose v2.
- Available API and PostgreSQL ports.

Default ports:

| Service | Port |
|---------|------|
| API | 3000 |
| PostgreSQL | 5432 |

A separate PostgreSQL installation and external LLM API key are not required.

### 1. Clone the Repository

```bash
git clone https://github.com/kamakshimathu/digital-wallet-ledger-system.git

cd digital-wallet-ledger-system
```

### 2. Configure the Environment

```bash
node scripts/setup-local.mjs
```

The setup script creates an ignored `.env` file using `.env.example` and generates a private authentication signing secret.

Existing environment configuration is preserved.

Review the generated configuration before starting the services. Example database credentials are intended for local development only.

### 3. Start the Application

```bash
docker compose up --build -d --wait

docker compose ps
```

The containerised environment starts PostgreSQL, applies database migrations, provisions database identities and launches the API and background worker.

### 4. Verify Service Health

```bash
curl http://localhost:3000/health

curl http://localhost:3000/health/ready
```

Expected database readiness response:

```json
{
  "status": "ok",
  "database": "up"
}
```

### 5. Provision an Administrator

```bash
docker compose run --rm --no-deps -T migrate node dist/infrastructure/database/bootstrap-admin.js --confirm-bootstrap
```

This explicitly creates the initial application administrator and zero-balance clearing accounts.

The command returns the administrator identifier.

### 6. Generate a Development Token

```bash
npm ci

npm run --silent auth:token -- <administrator-id>
```

Replace the placeholder with the returned administrator identifier.

Tokens are private development credentials and should not be committed or shared.

For detailed API usage, refer to the [Payment API Guide](docs/payments.md).

### Stop the Environment

```bash
docker compose stop
```

Alternatively:

```bash
docker compose down
```

The named PostgreSQL volume is retained unless volume removal is explicitly requested.

## Demonstration

An automated demonstration exercises the system using an isolated environment.

```bash
npm ci

npm run verify:clean-room -- --keep-running

npm run demo:verify
```

The demonstration verifies:

1. Fresh database initialisation and service startup.
2. Wallet transfers and corresponding ledger entries.
3. Identical request replay using idempotency keys.
4. Held transfers and fraud-review flags.
5. Reconciliation and SQL-backed statement analysis.

The isolated preparation also exercises all fourteen domain endpoints.

[Five-Minute Demonstration Guide](docs/demo-runbook.md)

### Generate a Larger Dataset

```bash
npm run seed:demo

npm run verify:demo-seed
```

The seed process creates a separate database containing 1,000 users, 2,000 wallets, 100,000 transfers and 200,000 ledger entries.

Normal financial protections remain enabled during this process.

The seed does not reset the application database or automatically retarget the running API.

## Testing

The project uses unit tests, integration tests and database-level acceptance experiments.

Financial persistence tests use real PostgreSQL rather than mocked database behaviour.

### Test Coverage Areas

- Authentication and authorisation.
- Environment configuration.
- Database migrations.
- Financial schema constraints.
- Wallet management.
- Transfer execution.
- Transaction planning.
- Idempotency.
- Concurrent spending.
- Database isolation.
- Reconciliation.
- Fraud detection.
- Statement intelligence.

### Static Checks

```bash
npm ci

npm run typecheck

npm run lint

npm run build
```

### Run Tests

```bash
npm test
```

Database-dependent tests are skipped unless `TEST_DATABASE_URL` is configured.

A test run containing database-related skips is not considered full integration verification.

### Full Integration Testing

Create a dedicated test database:

```bash
docker compose exec -T postgres createdb -U wallet wallet_test
```

Configure `TEST_DATABASE_URL` in the ignored `.env` file using the appropriate local database credentials.

```dotenv
TEST_DATABASE_URL=postgresql://<test-admin>:<test-password>@127.0.0.1:5432/wallet_test
```

Use the configured PostgreSQL port if it differs from the default.

Run the complete suite:

```bash
node --env-file=.env node_modules/vitest/vitest.mjs run
```

The test connection requires appropriate administrative privileges to create isolated fixture databases and roles.

**Never execute integration tests against a production or application database.**

### Focused Concurrency Tests

```bash
node --env-file=.env node_modules/vitest/vitest.mjs run tests/stampede.integration.test.ts
```

### Transaction Isolation Experiments

```bash
node --env-file=.env node_modules/vitest/vitest.mjs run tests/isolation.integration.test.ts

npm run docs:concurrency
```

The recorded full local verification completed with 184 passing tests across 16 test files and no skipped tests.

[Full Verification Report](docs/final-verification.md)

## Continuous Integration

GitHub Actions automates engineering quality checks using a fresh PostgreSQL environment.

The pipeline includes:

- Dependency installation.
- TypeScript type checking.
- ESLint validation.
- Production build.
- Database migration execution.
- Unit and integration tests.
- Concurrency evidence validation.
- Docker Compose validation.
- Container image build.

[View CI Workflow](.github/workflows/ci.yml) · [View Workflow Runs](https://github.com/kamakshimathu/digital-wallet-ledger-system/actions)

## Project Structure

```text
digital-wallet-ledger-system/
├── .github/
│   └── workflows/
│       └── ci.yml
├── docs/
│   ├── architecture.md
│   ├── schema.md
│   ├── openapi.yaml
│   ├── payments.md
│   ├── concurrency.md
│   ├── isolation.md
│   ├── reconciliation.md
│   ├── reconciliation-performance.md
│   ├── fraud-detection.md
│   ├── demo-runbook.md
│   └── evidence/
├── migrations/
├── scripts/
├── src/
│   ├── config/
│   ├── controllers/
│   ├── domain/
│   ├── infrastructure/
│   ├── repositories/
│   ├── routes/
│   ├── services/
│   ├── app.ts
│   ├── server.ts
│   └── worker.ts
├── tests/
│   └── support/
├── Dockerfile
├── compose.yaml
├── compose.demo.yaml
├── package.json
└── tsconfig.json
```

## Technical Documentation

The repository includes detailed documentation covering architecture, financial correctness, database behaviour and reproducible verification.

| Document | Description |
|----------|-------------|
| [Architecture](docs/architecture.md) | System components, transaction boundaries and trust boundaries |
| [Database Schema](docs/schema.md) | Data models, relationships, constraints, indexes and ER diagram |
| [OpenAPI Specification](docs/openapi.yaml) | API contracts and validation |
| [Payments](docs/payments.md) | Financial transaction design and idempotency |
| [Isolation Experiments](docs/isolation.md) | PostgreSQL isolation behaviour and anomalies |
| [Concurrency](docs/concurrency.md) | Concurrent transaction experiments |
| [Reconciliation](docs/reconciliation.md) | Scheduling, discrepancy detection and reporting |
| [Performance Analysis](docs/reconciliation-performance.md) | Query plans and benchmark methodology |
| [Fraud Detection](docs/fraud-detection.md) | Risk rules and administrative review |
| [Statement Intelligence](docs/llm-statement-qa.md) | Controlled statement analysis and provider boundaries |
| [Demonstration Guide](docs/demo-runbook.md) | Reproducible application walkthrough |
| [Verification Report](docs/final-verification.md) | Recorded engineering verification |
| [Engineering Audit](docs/release-audit.md) | Implementation traceability, evidence and outstanding investigations |

## Limitations and Future Development

This repository is a financial systems engineering portfolio project, not a production banking or payment processing platform.

### Current Boundaries

- The system models internal wallet and clearing-account movements rather than external bank settlement.
- External payment gateways and payment-network integrations are not implemented.
- Authentication uses trusted operator-issued tokens rather than a public identity-management service.
- Monetary operations currently use INR.
- Advisory intelligence uses a deterministic offline mock rather than a live LLM provider.
- Statement intelligence supports a bounded set of SQL-backed intents.
- Large-offset pagination becomes more expensive as the requested offset increases.
- Performance experiments represent controlled local observations rather than production capacity guarantees.

### Verification Transparency

A controlled corruption experiment produced seven raw reconciliation findings from three deliberate corruptions. The findings are retained rather than suppressed, and their association is documented.

One historical PostgreSQL backend-exit incident remains without a confirmed root cause. Subsequent successful runs are not presented as proof of a resolved underlying issue.

Further details are retained in the [Engineering Audit](docs/release-audit.md).

### Potential Extensions

- Keyset-based transaction statement pagination.
- External payment-provider integration adapters.
- Multi-currency account support.
- Event-driven transaction notifications.
- OpenTelemetry-based distributed tracing.
- Operational dashboards and alerting.
- Expanded load and resilience testing.
- Stronger identity lifecycle management.
- Additional risk detection strategies.
- Controlled integration with live AI providers.

These are potential development directions, not claims of implemented functionality.

## Author

**Kamakshi Mathu**

Senior Software Engineer specialising in full-stack development, backend architecture, distributed workflows and applied AI engineering.

[GitHub](https://github.com/kamakshimathu) · [LinkedIn](https://www.linkedin.com/in/kamakshi-mathu)
