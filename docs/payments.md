# Milestone 3 payment contract

This document records the Milestone 3 payment boundary. Milestone 4 now adds administrative reconciliation admission/report APIs and the scheduled worker; see [reconciliation.md](reconciliation.md).

The assignment PDF remains unavailable. This implementation follows the supplied Milestone 3 request, preserving all six existing SQL migrations and database invariants.

## Authentication and provisioning

All payment routes require `Authorization: Bearer <token>`. This project uses a small versioned signed-token format: base64url JSON payload, dot, base64url HMAC-SHA256 signature over the encoded payload. Claims are exactly `sub` (positive BIGINT user ID string), `exp` (integer Unix expiry), and `aud: wallet-api-v1`. Signature comparison uses timingSafeEqual. This is an application token format, not a JWT or an OAuth implementation. A trusted operator issues short-lived tokens offline; clients cannot choose their identity or role. The API rereads active-user status and role from PostgreSQL. Disabled users cannot replay or retrieve results. Keep the signing secret outside version control, rotate it to invalidate outstanding tokens, and use TLS in deployment. Per-token revocation, login, issuer federation and key rotation overlap are deferred.

Generate AUTH_TOKEN_SECRET privately using the command in `.env.example`, then run `npm run auth:token -- <existing-user-id>` from a trusted operator session. The resulting token expires in 15 minutes. The command does not provision a user or grant a role. The API process needs the shared secret; the worker does not. An empty secret disables access with 503 while health remains available. Invalid nonempty short configuration fails startup.

Users and wallets must already exist through trusted out-of-band provisioning. No application users, system accounts or financial examples are seeded in the application database. Provision exactly one active `cash_in` and `cash_out` system account using the existing account schema (normally debit-normal clearing/asset accounts). Their immutable unique system_code determines routing; client input cannot override it. Missing required accounts return 503 and roll back the claim. Do not use an API token as proof that real external funds settled: an administrator may call top-up only after confirming cash-in. Withdraw records the wallet-to-clearing movement; it does not integrate with a bank or promise a completed external payout.

Registration remains deferred. Future `POST /users` will scope its key to an existing authenticated administrator/provisioner creating the target user in the same transaction. Initial administrator bootstrap is out of band. Anonymous self-registration needs an approved verified-principal design first; there is no nullable user, arbitrary user header or shared anonymous key scope.

## Routes and authorization

| Route | Request | Access and result |
| --- | --- | --- |
| POST /transfers | sourceAccountId, destinationAccountId, amountPaise, optional description | Debit wallet owner or administrator; both endpoints must be user wallets; 201 posted receipt |
| POST /transfers/topup | accountId, amountPaise, optional description | Administrator only; cash_in -> specified user wallet; 201 |
| POST /transfers/withdraw | accountId, amountPaise, optional description | Wallet owner or administrator; specified user wallet -> cash_out; 201 |
| GET /transfers/{id} | Positive BIGINT decimal path ID | Source/destination wallet owner or administrator; unauthorized and absent transfers both 404 |

Every POST requires a valid UUID `Idempotency-Key`, including requests that fail validation. No query parameters are supported for POST. Routes are case sensitive and reject trailing-slash aliases. Bodies reject unknown fields, including principalUserId, ledger legs, status and arbitrary system accounts. All IDs, money and audit sequence numbers in JSON use decimal strings, including values above JavaScript's safe integer limit. Money is positive integer INR paise within signed BIGINT. Description has at most 500 characters. GET returns transfer facts, ordered ledger entries and ordered immutable status history using a single SQL snapshot. Administrators have explicit cross-wallet financial authority; recipients cannot debit the sender or query unrelated transfers.

## Idempotency lifecycle and races

The SHA-256 fingerprint is `wallet-http-v1`, authenticated user, `POST`, canonical operation path and canonical JSON, separated by newlines. Object keys sort recursively; arrays retain order. Whitespace in input JSON and object-member order do not matter. Missing description differs from empty string; numeric JSON and decimal strings differ. Duplicate JSON member names follow the JSON parser's last-value semantics; signed integer fields must still be strings. UUID keys normalize to lowercase. Query parameters are rejected before reservation rather than silently excluded. Validation errors can be stored, so the fingerprint covers the supplied body, not only a stripped schema result. Invalid numbers are never accepted as financial input.

1. Checkout one client, BEGIN READ COMMITTED, SET LOCAL lock_timeout to one second. Check active principal.
2. Try a transaction advisory lock on the hash of the user/UUID, independent of endpoint/hash. A busy lock immediately returns 409 REQUEST_IN_PROGRESS with Retry-After: 1 and rolls back. No repeated financial execution or automatic retry occurs.
3. Read the existing request after acquiring the lock. A different hash returns 422 IDEMPOTENCY_MISMATCH. A completed identical request returns its stored status, body Buffer and content type. No balance checks, ledger inserts or JSON regeneration run for replay. A visible processing record also returns 409, though the existing deferred completion trigger prevents committing such a record through normal writes.
4. If absent, INSERT the processing claim. UNIQUE(user_id,key) is still the final database defense. A noncooperating/older writer can own an invisible uncommitted row: INSERT may wait despite the preceding SELECT seeing nothing. The one-second lock timeout converts 55P03 into retryable 409 REQUEST_BUSY; 23505 after a competing commit also returns retryable 409. A subsequent attempt acquires the lock, reads the completed row and resolves replay versus mismatch. No unique-conflict statement is followed by more queries in an aborted transaction; rollback happens first.
5. SAVEPOINT operation. Validate body, operation access and wallet endpoint kinds. Resolve system accounts server-side. Call the shared posting operation on this same client. Acquire every account's FOR UPDATE lock in ascending numeric ID order before transfer/entry account-FK inserts, reread funds, validate every debit and BIGINT projection, insert the parent/entries and update status to posted. Triggers project balances and append the create/post audit events.
6. On a deterministic 4xx business failure, ROLLBACK TO the savepoint removes any operation effects and releases its account locks; retain the earlier claim/request lock and save the JSON failure. Validation failures, insufficient funds and denied account access are cached. Funding the account later does not change a cached insufficient-funds result: use a new key for a new intentional operation. Header/authentication/parser errors occur before reservation and are not cached. 5xx infrastructure/system-provisioning failures roll back everything and leave no claim.
7. Save original response code, BYTEA and content type, then COMMIT. Deferred balancing and completion constraints still apply. Only then deliver a response. Byte-for-byte replay includes the body, HTTP status and saved content type; Content-Length derives from the same bytes. Date, connection and other transport headers are not persisted. ETags are disabled; financial responses use Cache-Control: no-store.

Transaction advisory locks release automatically on rollback/commit/crash. There is no abandoned processing lease, independent reservation transaction or nested BEGIN. The database lock follows transaction completion even if the HTTP socket disconnects. Pool checkout and SQL execution have existing bounded timeouts. An advisory hash collision can produce a conservative temporary 409 between unrelated requests; exact user/key lookup and uniqueness prevent mistaken replay or money movement. This strategy follows PostgreSQL's [transaction advisory lock semantics](https://www.postgresql.org/docs/17/explicit-locking.html#ADVISORY-LOCKS) and [READ COMMITTED conflict visibility](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-READ-COMMITTED).

An overlapping different-body request also receives 409 while the owner holds the request lock: uncommitted fingerprints are invisible. Retry after completion resolves it as 422. A duplicate arriving after COMMIT receives 201 replay immediately, even if the original HTTP reply has not reached its client. If COMMIT acknowledgement fails, discard the connection and return 503 COMMIT_OUTCOME_UNKNOWN with Retry-After: 1. The database may have committed or rolled back. Retry the identical operation with the SAME key; never invent a fresh key to recover uncertainty. No financial auto-retry runs in the server.

## Error contract

Errors preserve the application's JSON `error` string; payment errors add a stable `code`. Parser/unknown-route/internal errors retain the existing generic JSON shape. Unexpected database details, tokens and credentials are not returned.

| Status | Codes and meaning |
| --- | --- |
| 400 | INVALID_IDEMPOTENCY_KEY, INVALID_REQUEST, SELF_TRANSFER; malformed JSON also 400 |
| 401 | UNAUTHORIZED (missing, forged, expired token or inactive principal), INVALID_PRINCIPAL |
| 403 | FORBIDDEN: another user's debit or nonadministrator top-up |
| 404 | ACCOUNT_NOT_FOUND, NOT_FOUND; unauthorized GET deliberately looks absent |
| 409 | REQUEST_IN_PROGRESS / REQUEST_BUSY with Retry-After: 1; INSUFFICIENT_FUNDS, ACCOUNT_CLOSED, BALANCE_OVERFLOW are cached business failures |
| 422 | IDEMPOTENCY_MISMATCH for a completed key used with a different body or operation |
| 500 | Generic unexpected failure; transaction rolled back where outcome is known |
| 503 | AUTH_UNAVAILABLE, SYSTEM_ACCOUNT_UNAVAILABLE, COMMIT_OUTCOME_UNKNOWN; retry guidance where appropriate |

## curl examples

These examples assume a privately provisioned test environment with user wallets 101 and 102, a normal user's token in WALLET_TOKEN, and an administrator token in ADMIN_TOKEN. Substitute actual IDs from that environment; no sample production rows or real credentials are supplied. Shell syntax below is POSIX; use `curl.exe` and the corresponding environment-variable syntax in PowerShell.

```sh
curl -i http://localhost:3000/transfers \
  -H "Authorization: Bearer $WALLET_TOKEN" \
  -H 'Idempotency-Key: 5f65c36a-8ddb-4caf-8f63-5a23942d07dc' \
  -H 'Content-Type: application/json' \
  --data '{"sourceAccountId":"101","destinationAccountId":"102","amountPaise":"50000","description":"Shared expenses"}'
# Repeat this exact request/key to replay the original 201 and response bytes.

curl -i http://localhost:3000/transfers/topup \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Idempotency-Key: 71841e5f-38f9-4b77-8bcc-cdff93fc7665' \
  -H 'Content-Type: application/json' \
  --data '{"accountId":"101","amountPaise":"100000"}'

curl -i http://localhost:3000/transfers/withdraw \
  -H "Authorization: Bearer $WALLET_TOKEN" \
  -H 'Idempotency-Key: a0c2486f-d093-46bd-bf1d-bc1cf4441b1e' \
  -H 'Content-Type: application/json' \
  --data '{"accountId":"101","amountPaise":"25000"}'

# Replace 501 with the id returned by POST.
curl -i http://localhost:3000/transfers/501 -H "Authorization: Bearer $WALLET_TOKEN"
```

## Boundaries and next milestone

No schema migration was needed: the existing identity, uniqueness, immutable response, ledger, audit and nonnegative-balance constraints suffice. Runtime grants remain unchanged. Health endpoints stay public; /internal/transfers is not exposed. Registration, wallet creation, reversal APIs, fraud evaluation, 202 held workflows, administrative release, reconciliation execution and statement Q&A remain deferred. The worker remains idle. Milestone 4 can build independent read-only reconciliation on existing ledger projections and job locks without changing the payment transaction.

Completed request keys and response bytes currently have no expiration or purge policy: the existing database guards prohibit deletion. Retention and storage growth require a separate reviewed policy; callers cannot recycle a UUID after an arbitrary timeout.


## Phase 6 completion

This document preserves the earlier Milestone 3 boundary. Phase 6 now implements provisioner POST /users, owner/admin wallet creation, authorized balance/offset statements and administrator full-reversal APIs. See [submission-checklist.md](submission-checklist.md), [architecture.md](architecture.md) and [final-verification.md](final-verification.md) for current scope. No anonymous identity or public signing key was introduced.
