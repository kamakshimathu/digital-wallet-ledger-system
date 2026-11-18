# Milestone 1: database schema

Implemented scope: schema, integrity, runtime-role provisioning and direct PostgreSQL integration tests. Milestone 2 subsequently added an internal safe transfer service using this unchanged schema. No payment/user POST handlers, HTTP idempotency middleware, fraud engine, reconciliation execution, scheduler or LLM integration is implemented.

The Airtribe PDF itself was not accessible. This schema follows the user's reviewed Milestone 1 corrections and the requirements supplied in the conversation. Completeness against unprovided PDF text, including the exact wording of its three schema-design questions, has not been independently verified.

## 1. Noun analysis and table selection

| Noun | Table or other representation | Justification |
| --- | --- | --- |
| User, customer, administrator | `users`; role identifies administrators | One identity model; no duplicate administrator table |
| Wallet, user wallet, system account, clearing account | Unified `accounts` | Same posting identity, currency and balance projection; kind and nullable owner distinguish them |
| Payment, transfer, held request | `transfers` | Immutable request facts plus current lifecycle state |
| Reversal | Another `transfers` row with original FK | Compensating operation, not destructive editing |
| Ledger, debit, credit, posting | `ledger_entries` | Ledger is a collection; each entry has positive paise and explicit direction |
| Idempotency key, request hash, saved HTTP response | `idempotency_keys` | Dedicated request protocol independent of transfer lifecycle and usable by every future POST |
| Status, release, rejection, status history | `transfers.status`, `transfer_status_events` | Current state and immutable sequence of decisions; a release is not a separate financial entity |
| Fraud rule/version | `fraud_rules` | Typed immutable revision with enabled-state selection |
| Risk flag, matched rule | `transfer_risk_flags` | Associative match evidence preserving exact rule revision |
| Nightly reconciliation report/run | `reconciliation_reports` | Durable scan metadata and result summary |
| Reconciliation discrepancy/issue | `reconciliation_issues` | Multiple findings associated with a run and optionally account/transfer |
| Job lock | `job_locks` | One named row locked with SELECT FOR UPDATE NOWAIT; no lease/fence/scheduling catalog |
| Schedule, job, worker | Code/configuration | Not a generic persisted job queue |
| Statement, balance, available balance | Query/read model and account projection | No separate statement/balance table; held requests reserve nothing |
| AI question, answer, provider/model | Future stateless read adapter | No explicit persistence requirement, so no Q&A tables |
| INR, amount, paise | BIGINT columns, currency CHECK | Value attributes, not entities |
| Database transaction, row lock | Explicit pg transaction and PostgreSQL locks | Not duplicate business tables |
| Migration | `schema_migrations` | Version/checksum infrastructure metadata with generated BIGINT identity |
| API, CI, Docker, routes, controllers, services | Code/infrastructure | Not business entities |
| LLM API key, DB passwords | Environment/secrets | Never stored as business data |

There are **11 domain/operational tables and one migration metadata table**. No sample user, wallet, financial transfer, fraud threshold or financial opening balance is seeded. Only the required nightly job-lock metadata row is seeded.

## 2. Naming, types and common conventions

Every table has `id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY`. Natural identifiers are separately UNIQUE. All monetary columns are BIGINT integer paise. PostgreSQL NUMERIC is used only for exact intermediate SUM calculations; no monetary float columns or JS Number arithmetic exist. Application-facing BIGINT values remain decimal strings; future arithmetic must use bigint.

Tables are plural snake_case; columns are singular snake_case. Timestamps are TIMESTAMPTZ with database defaults. All columns listed below are NOT NULL unless marked `?`. All financial FKs restrict deletion; there are no cascading financial deletion paths. `created_at` is not commit order, and identity sequences can have gaps.

### `users`

`id BIGINT`, `email TEXT UNIQUE` (lowercase, trimmed, nonempty), `display_name TEXT` (nonempty), `role TEXT` (`user`/`admin`, default user), `status TEXT` (`active`/`disabled`, default active), `created_at TIMESTAMPTZ`.

Authentication/credentials are outside this milestone. Roles in this table describe application identities, not PostgreSQL login identities.

### `accounts`

`id BIGINT`, `owner_user_id BIGINT? FK users`, `kind TEXT` (`user_wallet`/`system`), `system_code TEXT? UNIQUE`, `name TEXT`, `currency TEXT` (INR only), `normal_side TEXT` (`debit`/`credit`, default credit), `balance_paise BIGINT` (default zero), `status TEXT` (`active`/`closed`), `created_at TIMESTAMPTZ`.

User wallets require an owner, no system code, credit-normal accounting and a nonnegative balance. System accounts require no owner and a nonempty system code; they may use either normal side and have signed balances. All accounts start at zero, enforced by trigger. Identity, owner, kind, system code, currency and normal side cannot change. Closing requires zero balance and no held request using the account as an endpoint.

### `idempotency_keys`

`id BIGINT`, `user_id BIGINT FK users`, `key UUID`, `request_hash TEXT` (64 lowercase SHA-256 hex characters), `method TEXT` (POST), `path TEXT` (starts with /), `status TEXT` (`processing`/`completed`), `response_status_code SMALLINT?` (200..599), `response_body BYTEA?`, `response_content_type TEXT?`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`, `completed_at TIMESTAMPTZ?`.

UNIQUE `(user_id, key)` is the request identity. UNIQUE `(id, user_id)` backs the transfer's composite ownership FK. A processing claim has no response; a completed claim must have all response fields and completion time. The creation guard requires processing; the completion guard sets timestamps. Completed records and their request identity cannot change or be deleted/truncated. A deferred constraint rejects any claim still processing at commit.

BYTEA intentionally preserves the exact response bytes, including JSON key order, whitespace and encoding, rather than normalizing them through JSONB. Future middleware must return `response_status_code` and the saved Buffer directly with its content type; it must not query the current resource or parse/re-serialize the saved body. No HTTP middleware is implemented here.

### `transfers`

`id BIGINT`, `requested_by_user_id BIGINT FK users`, `idempotency_key_id BIGINT UNIQUE`, `source_account_id BIGINT FK accounts`, `destination_account_id BIGINT FK accounts`, `amount_paise BIGINT > 0`, `currency TEXT` (INR), `kind TEXT` (`payment`/`reversal`), `reversal_of_transfer_id BIGINT? FK transfers`, `description TEXT?` (max 500), `status TEXT` (`pending`/`held`/`posted`/`rejected`), `event_sequence BIGINT`, `actor_user_id BIGINT? FK users`, `actor_kind TEXT` (`user`/`admin`/`worker`/`system`), `action TEXT`, `reason TEXT?`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`, `posted_at TIMESTAMPTZ?`.

Composite FK `(idempotency_key_id, requested_by_user_id)` references `(id, user_id)` on idempotency_keys; a transfer cannot borrow another principal's request record. Endpoints must differ. A new transfer starts pending, sequence zero, action create, with request actor equal to its principal. System-source or another user's source wallet requires an active administrator actor. Request facts cannot change. Audit sequence and posted_at are database-controlled.

Allowed transitions: pending -> held/posted/rejected with matching action; held -> posted/rejected by an administrator with a nonempty reason. A held -> held release_failed event is allowed with the same administrative requirements. Posted/rejected rows are terminal. Pending cannot commit. Application authentication remains responsible for proving the actor; a shared DB login is not an end-user security boundary.

### `ledger_entries`

`id BIGINT`, `transfer_id BIGINT FK transfers`, `account_id BIGINT FK accounts`, `direction TEXT` (`debit`/`credit`), `amount_paise BIGINT > 0`, `created_at TIMESTAMPTZ`.

There is **no unique transfer/direction constraint** and no maximum number of entries. A posted transfer has two or more entries, debit sum = credit sum, source net debit = amount_paise, destination net credit = amount_paise. Additional balanced legs may reference other accounts; the future service must authorize **every** leg. This supports split postings and balanced ancillary movements. Fees changing the endpoint net amount need an explicit principal/fee contract before extending this net-amount rule.

An insert locks its parent with FOR NO KEY UPDATE and rejects terminal parents. It locks/checks the entry's account is active. No update, deletion or truncation is permitted. Ledger currency is inherited: all accounts and transfers are constrained to INR.

### `transfer_status_events`

`id BIGINT`, `transfer_id BIGINT FK transfers`, `sequence_number BIGINT`, `from_status TEXT?`, `to_status TEXT`, `action TEXT`, `actor_user_id BIGINT? FK users`, `actor_kind TEXT`, `reason TEXT?`, `created_at TIMESTAMPTZ`; UNIQUE `(transfer_id, sequence_number)`.

A database trigger inserts creation and transition events, copying the actor/action snapshot and advancing the parent's sequence under its row lock. Runtime roles cannot insert, update, delete or truncate history. Financial ledger state describes money already posted; events describe decisions including holds, failed releases and rejection. A posted original stays posted after reversal; the linked compensating transfer describes the financial undo.

### `fraud_rules`

`id BIGINT`, `code TEXT`, `version INTEGER > 0`, `rule_type TEXT` (`amount_threshold`/`transfer_velocity`), `threshold_paise BIGINT? > 0`, `threshold_count INTEGER? > 0`, `window_second INTEGER? > 0`, `action TEXT` (`hold`/`reject`), `enabled BOOLEAN` (default false), `created_by_user_id BIGINT FK users`, `created_at TIMESTAMPTZ`.

UNIQUE `(code, version)`; partial UNIQUE `(code) WHERE enabled`. Amount rules require only threshold_paise; velocity rules require count/window. Definition edits/deletion/truncation are rejected; changing a threshold requires a new revision. Runtime update grants permit enabled only. No rules are seeded and no fraud processing is implemented. Exact assignment thresholds still require the PDF; the schema supports the supplied amount/velocity design without claiming those thresholds were verified. Future administrator endpoints must authorize rule management.

### `transfer_risk_flags`

`id BIGINT`, `transfer_id BIGINT FK transfers`, `fraud_rule_id BIGINT FK fraud_rules`, `evaluation_number INTEGER > 0`, `action TEXT` (`hold`/`reject`), `evidence JSONB`, `created_at TIMESTAMPTZ`; UNIQUE `(transfer_id, fraud_rule_id, evaluation_number)`.

Append-only rule-match evidence. Release never deletes historical flags. JSON evidence supplements typed source amounts and thresholds; it is not a financial source of truth.

### `job_locks`

`id BIGINT`, `job_name TEXT UNIQUE`, `last_run_at TIMESTAMPTZ?`, `created_at TIMESTAMPTZ`.

The `nightly_reconciliation` row is seeded. The future worker uses BEGIN; SELECT ... WHERE job_name = $1 FOR UPDATE NOWAIT; performs its protected work with that same client; COMMIT/ROLLBACK releases the lock. Another worker receives SQLSTATE 55P03 immediately. No lease, heartbeat, fencing token or scheduler table is implemented. The worker can update last_run_at, which also supplies the UPDATE privilege needed for row locking.

### `reconciliation_reports`

`id BIGINT`, `job_lock_id BIGINT FK job_locks`, `report_date DATE`, `status TEXT` (`running`/`completed`/`failed`), `snapshot_at TIMESTAMPTZ?`, `entry_count BIGINT?`, `account_count BIGINT?`, `issue_count BIGINT?`, `total_debit_paise BIGINT?`, `total_credit_paise BIGINT?`, `started_at TIMESTAMPTZ`, `completed_at TIMESTAMPTZ?`, `error_code TEXT?`.

Counts/totals are nonnegative when present. Completed reports require snapshot, counts, totals and completion time; failed reports require an error code/completion time. Multiple report rows allow reruns rather than overwriting one daily result. A completed scan may contain issues. No reconciliation code is implemented. A future consistent snapshot must compare full ledger projections and stored balances from the same REPEATABLE READ snapshot; report_date labels a run rather than proving an exact historical midnight cutoff. Failure records after a rolled-back run require a separate explicit transaction.

### `reconciliation_issues`

`id BIGINT`, `reconciliation_report_id BIGINT FK reconciliation_reports`, `account_id BIGINT? FK accounts`, `transfer_id BIGINT? FK transfers`, `issue_type TEXT`, `expected_paise BIGINT?`, `actual_paise BIGINT?`, `detail JSONB`, `created_at TIMESTAMPTZ`.

Expected/actual monetary values are both present or both absent. Optional account/transfer references permit global findings. Reconciliation does not repair historical entries: corrections must be separate approved transfers. Runtime worker privileges permit insertion, not destructive financial writes.

### `schema_migrations`

`id BIGINT`, `version TEXT UNIQUE`, `checksum TEXT`, `applied_at TIMESTAMPTZ`.

0002 upgrades the Phase 0 text PK in place and retains its original baseline/checksum. The runner's legacy bootstrap shape is intentional for compatibility: 0002 upgrades it within the same initial transaction before initialization commits. Later runs use IF NOT EXISTS and version uniqueness, so the upgraded identity PK does not break lookup/insertion.

## 3. Cardinalities

- users -> accounts: 1:M owned wallets; every user wallet has one owner; system accounts have none.
- users -> idempotency_keys: 1:M; key records always have an existing principal.
- idempotency_keys -> transfers: 1:0..1; user creation and release requests need not create a transfer.
- users -> requested transfers: 1:M; accounts -> source/destination transfers: two separate 1:M relations.
- transfers -> ledger_entries: 1:2..M when posted, 1:0 otherwise; accounts -> entries: 1:M. Transfers/accounts form M:N through entries.
- original transfer -> reversal attempts: 1:M, with a partial unique index permitting at most one active/successful full reversal (conditional 1:0..1).
- transfers -> status events: 1:M; optional user actor -> events: 1:M.
- transfers <-> fraud rule revisions: M:N through transfer_risk_flags, with evaluation_number distinguishing repeated evaluations.
- job_locks -> reports: 1:M; reports -> issues: 1:M; account/transfer -> issues: optional 1:M.
- No artificial mandatory 1:1 profile/balance table is needed. The unique creation-request reference is a genuine optional 1:1 relationship.

```mermaid
erDiagram
    users o|--o{ accounts : owns_wallet
    users ||--o{ idempotency_keys : scopes
    users ||--o{ transfers : requests
    users o|--o{ transfers : latest_actor
    idempotency_keys ||--o| transfers : creates
    accounts ||--o{ transfers : source
    accounts ||--o{ transfers : destination
    transfers o|--o{ transfers : original_of_reversal
    transfers ||--o{ ledger_entries : posts_two_or_more
    accounts ||--o{ ledger_entries : receives
    transfers ||--|{ transfer_status_events : records
    users o|--o{ transfer_status_events : acts
    users ||--o{ fraud_rules : creates_revision
    transfers ||--o{ transfer_risk_flags : has
    fraud_rules ||--o{ transfer_risk_flags : matches
    job_locks ||--o{ reconciliation_reports : protects
    reconciliation_reports ||--o{ reconciliation_issues : contains
    accounts o|--o{ reconciliation_issues : concerns_account
    transfers o|--o{ reconciliation_issues : concerns_transfer
    schema_migrations {
        bigint id PK
        text version UK
        text checksum
    }
```

## 4. Every-POST idempotency and pre-user principal scope

All future POST routes, including user creation, wallet creation, transfers, reversals and administrative release, use the same dedicated key table. UUID keys are scoped to the **authenticated caller**, not the resource being created. Hash a versioned canonical request including method, route/path parameters, relevant body and principal context; reject a reused key with a different hash. Reuse across routes is a conflict because route identity participates in that hash.

For POST /users, require an existing authenticated administrator/provisioner user. That principal claims the key before creating the target user in the same transaction; response bytes/status are saved before commit. Retrying a completed request returns those original bytes/status, even if user or transfer state later changes. A new target user's ID never substitutes for the caller's scope. The initial provisioner must be established through a controlled out-of-band bootstrap, not an unauthenticated user-creation POST; no such identity is seeded here.

**Explicit assumption:** public anonymous self-registration is not enabled by this design. If the PDF mandates it, a verified pre-registration identity mapped to a pending user principal must be designed and approved first. Do not use nullable user_id, a global anonymous sentinel, client-supplied email as trusted identity or a relaxed uniqueness constraint. The database login provisioner is separate infrastructure tooling and does not create application administrators.

Future request protocol: BEGIN -> INSERT claim ON CONFLICT(user_id,key) DO NOTHING -> on conflict compare hash and replay immutable completed bytes -> execute authorized operation -> save final status/body/content type -> COMMIT -> send saved bytes. All operations and response persistence share one pg client. Processing cannot commit; concurrent claimers wait on uniqueness until completion/rollback. Expected HTTP errors can be completed/saved; a crashed/rolled-back request reserves nothing and is safely retryable. No expiration is introduced. A release POST has its own key while the transfer retains its original creation-request FK.

## 5. Ledger example, balances and financial assumptions

For INR 500 (50,000 paise), debit source wallet 50,000 and credit destination wallet 50,000. A four-entry equivalent may debit source 30,000 and 20,000, then credit destination 10,000 and 40,000. Both forms satisfy the same invariant. Examples are documentation/tests only, not production seed data.

User wallets are credit-normal liabilities: credits increase and debits decrease balances. Debit-normal system accounts use the reverse convention. Never sum stored balances across mixed normal sides to test double entry; compare ledger debit/credit totals.

Ledger history is authoritative. Store balance_paise as a synchronous projection for constant-time checks and row-lock serialization. The AFTER INSERT ledger trigger alone changes the account balance. Application code must not also debit/credit it. An account starts at zero and each immutable entry applies exactly one integer delta, so normal runtime writes preserve projection equality. Reconciliation later independently recomputes it. Computed-only balances avoid a duplicate projection but require increasingly expensive scans and still need a concurrency guard; unrestricted application dual writes risk divergence.

Held requests post no ledger entries and reserve no money. Other requests can spend their funds. Release must acquire all relevant account locks, recheck funds and authorize every leg. Insufficient funds leave the request held with a release_failed audit event; administrators cannot override the wallet CHECK.

Reversals are new transfers, not edits. A guard locks a posted, non-reversal original; requires swapped endpoints and equal principal/currency; rejects self-reference/chaining; and a partial unique index prevents multiple effective full reversals. Deferred validation compares grouped original legs with all reversal legs in the opposite direction. Splitting the same amount into more entries is allowed; omitting additional original legs is rejected. One successful full reversal is supported; partial refunds/forced overdrafts require a separate policy.

## 6. Constraints, triggers, roles and explicit transactions

Simple CHECK/UNIQUE/FK constraints cover positive paise, ownership, wallet solvency, currency, UUID scope and valid row shapes. Cross-row posting totals require constraint triggers, not a CHECK referencing other rows.

Immediate guards validate immutable facts, state/actor/action, original reversal, parent terminal status and active posting accounts. The balance projection and status audit are AFTER triggers. Trigger names order immediate effects (`a_` guards, `b_` projection/audit) before `z_` consistency checks when constraints are evaluated immediately.

`z_transfer_posting` on parent INSERT/UPDATE and `z_ledger_posting` on child INSERT are DEFERRABLE INITIALLY DEFERRED. They re-read the parent's **final** state and aggregate entries, never validate a stale queued NEW.status. Parent coverage catches posted-with-zero-entries; child coverage catches entries left on held/rejected transfers. They require count >= 2, equal exact sums, and endpoint net amounts. Deferred idempotency completion likewise reads final state. A failed COMMIT rolls back entries, projections, transfer, audit and response records. Tests exercise both SET CONSTRAINTS ALL IMMEDIATE after assembly and an actual failing COMMIT.

Do not switch constraints to IMMEDIATE before constructing a transfer: pending is deliberately invalid at a boundary. Clear queued valid constraints before testing privileged TRUNCATE rejection; PostgreSQL may otherwise reject truncation earlier due to pending trigger events. Production constraints are never disabled to accommodate tests.

The non-login owner `wallet_ledger_owner` owns domain tables/functions. `wallet_ledger_api` and `wallet_ledger_worker` are non-login privilege groups. Separately provisioned non-superuser logins inherit one group each. API receives column-scoped creation/transition rights, no balance/identity/audit writes. Worker receives financial reads plus report/issue writes and job-lock timestamp update; it cannot post money. Neither can assume owner, disable triggers, set replication bypass, write migration metadata or CREATE in public.

Only projection/audit trigger functions use SECURITY DEFINER. They are owned by the non-login owner, use fixed search_path=pg_catalog and qualified table names; PUBLIC/runtime direct execution is revoked. Account guards permit balance deltas only from the nested owner projection trigger. Immutable-entry/event triggers reject UPDATE/DELETE/TRUNCATE even through ordinary privileged SQL; owners/superusers who deliberately disable protections remain an administrative trust boundary. All functions run inside the caller's transaction and contain no BEGIN/COMMIT/ROLLBACK.

Milestone 2 new-transfer transaction: BEGIN READ COMMITTED -> lock **all touched accounts in ascending numeric ID order with FOR UPDATE**, before INSERTs acquire account FK key-share locks -> re-read facts/funds -> insert required internal request metadata and new parent -> insert entries -> change state/audit -> save result -> COMMIT. This stronger lock mode is explicitly required by Milestone 2; acquiring it before FK references avoids lock-upgrade cycles. The existing triggers retain their reentrant FOR NO KEY UPDATE checks. Milestone 3 HTTP orchestration first acquires a transaction advisory request lock and reserves the user-scoped key, then calls this same ordered posting operation on the same client. The reservation references the user, not an account; all account locks still precede transfer/entry account-FK inserts. A savepoint permits caching deterministic failures without committing financial effects. Future existing-parent release/reversal paths must integrate parent locks consistently. No schema invariant or migration changed. No ORM, hidden transaction client, external call or LLM request belongs inside the transaction. End-user authentication and access checks are enforced by the HTTP boundary; DB roles protect financial invariants, not individual HTTP tenants. See [payments.md](payments.md) for the complete claim/replay protocol.

PostgreSQL references: [constraints](https://www.postgresql.org/docs/17/ddl-constraints.html), [constraint triggers](https://www.postgresql.org/docs/17/sql-createtrigger.html), [row locking](https://www.postgresql.org/docs/17/explicit-locking.html), [SECURITY DEFINER](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY). The project choices above are our implementation, not quoted assignment text.

## 7. Index decisions

Implemented: every PK/business UNIQUE; accounts(owner_user_id,id); transfer source, destination and requesting-user histories on (FK,created_at DESC,id DESC); ledger statement index (account_id,created_at DESC,id DESC); ledger transfer_id; status sequence uniqueness; partial effective-reversal uniqueness; fraud revision/active-code uniqueness; risk match uniqueness; job-name uniqueness; report job/date/id; issue report/id. The composite idempotency ownership FK has a corresponding UNIQUE(id,user_id) index.

Deferred until measured queries exist: held-review queue partial indexes, additional velocity/status-window indexes, reverse risk-flag lookups, JSONB GIN, covering indexes, BRIN and partitioning. PK/UNIQUE already supply indexes; do not duplicate them. Statement keyset ordering is deterministic but not a cross-page transaction snapshot guarantee. General journal validation repeats per queued row; unusually large transfers may warrant a measured optimization later.

## 8. Migration and verification plan

Applied file order is 0001 baseline, 0002 metadata identity, 0003 core schema, 0004 financial integrity, 0005 operational schema, 0006 runtime roles. The original baseline remains unchanged. Runner serializes concurrent runs with a transaction-scoped advisory lock, applies all pending files in one transaction and verifies SHA-256 history. No embedded transaction commands or concurrent-index DDL are used.

The migration connection needs administrative role-provisioning capability for the initial schema; runtime logins must never receive it. `db:provision` creates/rotates the two restricted login passwords using environment configuration and quoted PostgreSQL DDL; it rejects unsafe preexisting login attributes/memberships. It creates no application users. Compose orders healthy PostgreSQL -> migrate -> provision -> API/worker, and passes no migration credentials to API/worker containers. Provisioning is explicit and repeatable on existing volumes, not dependent on first-init-only Docker scripts.

Integration tests require a dedicated TEST_DATABASE_URL with a test/ci database-name segment. Fixtures are generated only in that database. Tests cover negative constraints, exact response retention, four-entry posting, reversal legs, actual runtime permissions, NOWAIT contention, fresh initialization, legacy metadata upgrade, checksum tampering, concurrent runners, rerun and full migration rollback. Migration tests create disposable uniquely named databases and do not delete volumes or existing application databases. See the verification report for actual executed results; future API/reconciliation/fraud/LLM behavior remains unimplemented.


## Milestone 4 operational extension

Migration 0007 adds reconciliation_reports.check_summary JSONB NOT NULL DEFAULT empty object, plus a partial index on (job_lock_id,id) WHERE status=running. API gains report/issue/job reads, admission-only report insertion and the job-lock UPDATE privilege needed by FOR UPDATE. Worker gains summary/start metadata writes; its financial grants do not change. Report_date is UTC admission date, snapshot_at labels actual execution, and issue_count counts raw invariant violations. All five checks and report persistence share one REPEATABLE READ transaction. Manual admissions use a separate short transaction with exact 202 replay and durable worker consumption. See [reconciliation.md](reconciliation.md) and [reconciliation-performance.md](reconciliation-performance.md). Earlier future-reconciliation notes above describe the original Milestone 1 boundary; reconciliation is now implemented, while fraud and LLM workflows remain deferred.


## Milestone 5 operational extension

Migration 0008 extends fraud_rules with an exact integer multiplier and required rule types/actions, nullable creator for system-managed definitions, immutable versioned configuration and three enabled metadata definitions. Risk flags retain immutable evidence but gain worker-only validated explanation columns, bounded attempts and immutable completion. Financial tables/constraints are unchanged. Partial posted-history/payee indexes and a pending-explanation index support the new queries. The production payment bootstrap injects rule evaluation under existing ordered account locks; held parents have no entries. Administrator release uses the existing audited held transitions. Statement SQL always scopes by authenticated owner. See [fraud-detection.md](fraud-detection.md) and [llm-statement-qa.md](llm-statement-qa.md); earlier future-feature notes are historical milestone boundaries.


## Phase 6 API completion

No new schema migration is required. Provisioned registration inserts ordinary users under an existing authenticated administrator key. Wallets retain existing ownership, INR, credit-normal and zero-opening constraints. GET statement queries use the existing ledger_entries_statement(account_id,created_at DESC,id DESC) index with required LIMIT/OFFSET and SQL access predicates. Full administrator reversals reuse the existing original-reference FK, unique effective-reversal index, inverse-leg deferred constraint and immutable ledger/audit model. All inverse debit wallets are checked under ascending account locks before locking the original and inserting a new parent. The protected demo seed uses those same triggers/FKs/deferred checks, without projection bypasses. See [submission checklist](submission-checklist.md) and [final verification](final-verification.md).
