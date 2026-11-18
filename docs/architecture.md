# Final architecture

The API and worker are independently executable Node.js 22 processes. Routing, controllers, services, repositories and database infrastructure remain separate. Express 5 uses strict Zod request validation; pg executes explicit parameterized SQL. All identities use generated BIGINT keys, INR money uses BIGINT paise, and JSON preserves IDs/amounts as decimal strings.

```mermaid
flowchart LR
  Operator[Trusted operator] --> Bootstrap[Explicit first-admin CLI]
  Operator --> Tokens[Private offline token issuer]
  Client[Authenticated client] --> Routes[Express routes/controllers]
  Tokens --> Client
  Routes --> Auth[Verify bearer signature and active DB role]
  Auth --> Requests[Caller-scoped UUID/hash/exact-response protocol]
  Requests --> Services[Account / payment / reversal / risk services]
  Services --> Queries[Explicit SQL repositories]
  Queries --> PG[(PostgreSQL 17)]
  Bootstrap --> PG
  PG --> Guards[Ledger projection, immutable audit and deferred accounting checks]
  Worker[Independent scheduled worker] --> Reconcile[RR snapshot and NOWAIT job row]
  Reconcile --> PG
  Worker --> Advisory[Bounded flag explanation batches]
  Advisory --> Mock[Offline provider interface]
  Advisory --> PG
  Auth --> Questions[Strict question intent and owner-scoped SQL]
  Questions --> Mock
  Questions --> PG
```

Every POST identifies its existing authenticated caller before reserving an idempotency key. The unique caller/UUID scope spans operations; versioned SHA-256 fingerprints include method, route and canonical body. Status, original bytes and content type commit with the operation. Unknown COMMIT outcomes require identical retries with the same key. Provisioned registration uses an administrator's identity before a new target user exists; there is no shared anonymous identity or self-assigned role.

New financial postings lock every affected account in ascending numeric ID order before acquiring transfer/entry account-FK references. Eligibility, gross wallet debits and BIGINT projections are checked under locks. SQL inserts ledger entries; only the database projection trigger changes balances. Deferred checks enforce balanced endpoints, zero-entry held/rejected states, immutable evidence and full inverse reversals. No ORM or implicit transaction boundary exists.

Reversals are administrator-approved refunds, not unilateral sender chargebacks. They lock all account legs first, then the original parent, and insert a new referenced reversal for every inverse leg. Existing partial uniqueness prevents multiple effective full reversals. Original transfers/entries are preserved.

The worker holds its reconciliation job row throughout one REPEATABLE READ check/report transaction. Manual HTTP admission is a separate short durable transaction returning saved 202 and a report URL; the worker owns execution. Advisory model work holds only a risk-flag row, never financial account locks, and its role cannot approve/reject/post money. Statement interpretation chooses only strict supported intent JSON; fixed SQL independently enforces caller ownership. The mock is named explicitly and needs no key.

Migrations/provision/bootstrap use trusted administrative credentials separately from restricted API/worker logins. API and worker containers receive no migration credentials. Local setup privately generates the signing key; Docker ports bind loopback. Reviewer clean-room verification creates a distinct Compose project, ports and volume without deleting the original volume. Seed and offset loaders use new separate databases and keep normal financial protections active. The deliberately corrupted reconciliation acceptance fixture remains a separate guarded test harness.

See [schema and ER diagram](schema.md), [complete API matrix](submission-checklist.md), [actual verification](final-verification.md) and [demo runbook](demo-runbook.md). Full PDF/rubric compliance is conditional: three injected mutations yield seven mandatory raw findings, which are preserved rather than relabeled as three proven production causes.
