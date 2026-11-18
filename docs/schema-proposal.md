# Revised schema proposal: Milestone 1 corrections

The user approved implementation with corrections in the Milestone 1 request. This revision supersedes the Phase 0.5 proposal. The complete implemented noun analysis, columns/types, relationships, ER diagram, constraints, indexes and trade-offs are in [schema.md](schema.md); executable definitions are in migrations 0002 through 0006.

The assignment PDF itself remains inaccessible. The user's reviewed corrections are the implementation specification; no independent PDF inspection is claimed.

## Corrected decisions

1. Dedicated idempotency_keys table with generated BIGINT ID, non-null user FK, UUID key, SHA-256 request hash, processing/completed status, saved final HTTP status, BYTEA response body, content type and timestamps. UNIQUE(user_id,key) is mandatory. Completed responses are immutable and must be replayed byte-for-byte, not replaced with current resource state.
2. Every future POST uses this protocol. User creation is authorized through an existing authenticated administrator/provisioner principal; the new target user is not the key owner. Initial application-administrator bootstrap is out of band. Anonymous signup is not silently supported with NULL/global scope; if required by the PDF, approve a verified pre-registration principal design first.
3. Posted transfers require two OR MORE positive entries with explicit direction and equal debit/credit sums. No unique transfer/direction constraint exists. Source/destination net amounts match the principal amount; additional balanced legs are supported and every leg requires future service authorization.
4. Parent and child deferred constraint triggers re-read final state at commit. They reject incomplete/unbalanced postings, committed pending transfers and any money movement on held/rejected requests. Projection/audit side effects roll back on failure. Reversals compensate every original grouped ledger leg.
5. A database-controlled stored-balance projection gives fast solvency checks; account CHECK prevents negative user-wallet values. Runtime roles cannot update balances, alter financial facts, edit evidence or disable triggers. Projection/audit functions are narrowly scoped SECURITY DEFINER functions with a fixed trusted search path and no transaction boundaries.
6. Held transfers reserve nothing. Release rechecks money under account locks; insufficient funds remain held with an audited failed release. A reversal is a new linked transfer and never rewrites historical entries. Status history is decision evidence; ledger entries are financial evidence.
7. No persisted Q&A or citation tables. Statement Q&A remains a future authorized read adapter, with no LLM implementation now.
8. job_locks contains a named row used with SELECT ... FOR UPDATE NOWAIT throughout an explicit worker transaction. Leases, fencing tokens, heartbeat/scheduler tables were removed.
9. Every table, including schema_migrations and associations, uses a generated BIGINT identity PK. The baseline checksum is preserved through a forward metadata migration.

## Final schema scope

users, accounts, idempotency_keys, transfers, ledger_entries, transfer_status_events, fraud_rules, transfer_risk_flags, job_locks, reconciliation_reports, reconciliation_issues, and schema_migrations.

The complete A-L design material is consolidated in schema.md: noun analysis/table justification; columns/types/keys; cardinalities including optional 1:1 and M:N; Mermaid diagram; INR 500/two- and four-entry examples; stored/computed balances; cross-row constraints and immutability; ordered locking; current/deferred indexes; future milestone support; assumptions and alternatives; ordered migrations and negative integration tests.

## Workspace alignment

Repository remains at C:\Airtribe\digital-wallet-ledger-system. The intended target is C:\Airtribe\BackendSystemDesign\digital-wallet-ledger-system. A safe retry still failed because Windows holds an open directory handle. No forced move, process termination, other-repository modification or volume deletion was performed. This is non-blocking for Milestone 1.

## Remaining decisions

- Independently verify the PDF, exact fraud rules and exact wording of its three schema questions.
- Confirm authenticated provisioning rather than anonymous user signup.
- Full reversals only; partial refunds/forced overdrafts require separate policy.
- Endpoint net-amount rules deliberately do not invent a fee contract.
- Future API authentication must prove actors; database login permissions do not establish HTTP user identity.
- Nightly timezone and exact midnight cutoff policy remain unspecified; use one consistent snapshot rather than treating IDs/timestamps as commit watermarks.

Milestones 2-5 APIs and processing are outside this implementation.
