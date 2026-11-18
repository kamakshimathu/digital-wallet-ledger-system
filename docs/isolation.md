# PostgreSQL isolation: observed two-session experiments

These are captured database results, not hypothetical transcripts. Run `npm run test:experiments` and `npm run test:stampede` with a dedicated TEST_DATABASE_URL, then `npm run docs:concurrency` to regenerate both reports. Source: tests/isolation.integration.test.ts and tests/support/isolation-experiments.ts. JSON evidence lives in docs/evidence. Snapshot runs modify real public accounts through the restricted transfer engine and unchanged ledger triggers; they do not write balance_paise directly.

Each experiment pins two separate PostgreSQL clients and records pg_backend_pid(). The ordered trace records query submission/completion counters, actual SQL, actual bind values and returned rows/errors. Bind comments correspond to pg parameters; use prepared statements or substitute properly quoted values when replaying in psql. BYTEA bind values are rendered as hex. Fixture creation/funding happens before the traced sessions. Money below is integer paise.

| Scenario | Session A PID | Session B PID | A first read | A read after B commits | A read after its own COMMIT |
| --- | --- | --- | --- | --- | --- |
| READ COMMITTED | 1797 | 1798 | 50000 | 40000 | 40000 |
| REPEATABLE READ | 1798 | 1797 | 50000 | 50000 | 40000 |
| REPEATABLE READ with JOIN | 1797 | 1798 | 50000 | 50000 | 40000 |

## 1. READ COMMITTED

Observed at 2026-11-18T12:29:29.529Z. A begins READ COMMITTED and reads source account 27314. B begins its own transaction, locks accounts, posts 10000 paise with balanced ledger entries, saves required request metadata and commits. A reads again before committing. Its second statement sees B's committed balance. No dirty read is involved.

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1797}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1798}]

-- submitted 5, completed 6; session A
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 7, completed 8; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27314"]
-- rows: [{"balance_paise":"50000"}]

-- submitted 9, completed 10; session B
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 11, completed 12; session B
SET LOCAL lock_timeout = '10s';
-- bind: []
-- rows: []

-- submitted 13, completed 14; session B
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3536"]
-- rows: [{"id":"3536","role":"user","status":"active"}]

-- submitted 15, completed 16; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27314"]
-- rows: [{"id":"27314"}]

-- submitted 17, completed 18; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27315"]
-- rows: [{"id":"27315"}]

-- submitted 19, completed 20; session B
SELECT id, owner_user_id, kind, normal_side, balance_paise, status, currency
     FROM public.accounts WHERE id = ANY($1::bigint[]) ORDER BY id;
-- bind: [["27314","27315"]]
-- rows: [{"id":"27314","owner_user_id":"3536","kind":"user_wallet","normal_side":"credit","balance_paise":"50000","status":"active","currency":"INR"},{"id":"27315","owner_user_id":"3537","kind":"user_wallet","normal_side":"credit","balance_paise":"0","status":"active","currency":"INR"}]

-- submitted 21, completed 22; session B
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3536","e06e7cc0-3d25-4d5a-9bfc-31de80bc340c","bf04d0246de676bf49f5e3f0f75c0401624e6c4c18ff68276ea30faa1428d3ae"]
-- rows: [{"id":"15553"}]

-- submitted 23, completed 24; session B
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3536","15553","27314","27315","10000",null,"user"]
-- rows: [{"id":"15277"}]

-- submitted 25, completed 26; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15277","27314","debit","10000"]
-- rows: []

-- submitted 27, completed 28; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15277","27315","credit","10000"]
-- rows: []

-- submitted 29, completed 30; session B
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15277"]
-- rows: []

-- submitted 31, completed 32; session B
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15553","bytea hex: 7b226964223a223135323737222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333134222c2264657374696e6174696f6e4163636f756e744964223a223237333135222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 33, completed 34; session B
COMMIT;
-- bind: []
-- rows: []

-- submitted 35, completed 36; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27314"]
-- rows: [{"balance_paise":"40000"}]

-- submitted 37, completed 38; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 39, completed 40; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27314"]
-- rows: [{"balance_paise":"40000"}]
```

</details>

## 2. REPEATABLE READ

Observed at 2026-11-18T12:29:29.581Z. The same schedule uses source 27317. A's ordinary SELECT retains the transaction snapshot established by its first data query, so the second read stays 50000 despite B's commit. After A commits, a new statement sees 40000. This is a read experiment; it does not imply stale-snapshot writes are always allowed.

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1798}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1797}]

-- submitted 5, completed 6; session A
BEGIN ISOLATION LEVEL REPEATABLE READ;
-- bind: []
-- rows: []

-- submitted 7, completed 8; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27317"]
-- rows: [{"balance_paise":"50000"}]

-- submitted 9, completed 10; session B
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 11, completed 12; session B
SET LOCAL lock_timeout = '10s';
-- bind: []
-- rows: []

-- submitted 13, completed 14; session B
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3539"]
-- rows: [{"id":"3539","role":"user","status":"active"}]

-- submitted 15, completed 16; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27317"]
-- rows: [{"id":"27317"}]

-- submitted 17, completed 18; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27318"]
-- rows: [{"id":"27318"}]

-- submitted 19, completed 20; session B
SELECT id, owner_user_id, kind, normal_side, balance_paise, status, currency
     FROM public.accounts WHERE id = ANY($1::bigint[]) ORDER BY id;
-- bind: [["27317","27318"]]
-- rows: [{"id":"27317","owner_user_id":"3539","kind":"user_wallet","normal_side":"credit","balance_paise":"50000","status":"active","currency":"INR"},{"id":"27318","owner_user_id":"3540","kind":"user_wallet","normal_side":"credit","balance_paise":"0","status":"active","currency":"INR"}]

-- submitted 21, completed 22; session B
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3539","c562d1f6-a0cb-4dcd-b7f4-ad763a6c06eb","fb941efa65d55046bbec2267ed52e795b2f932db96ca7bb4af41fa850091b308"]
-- rows: [{"id":"15555"}]

-- submitted 23, completed 24; session B
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3539","15555","27317","27318","10000",null,"user"]
-- rows: [{"id":"15279"}]

-- submitted 25, completed 26; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15279","27317","debit","10000"]
-- rows: []

-- submitted 27, completed 28; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15279","27318","credit","10000"]
-- rows: []

-- submitted 29, completed 30; session B
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15279"]
-- rows: []

-- submitted 31, completed 32; session B
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15555","bytea hex: 7b226964223a223135323739222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333137222c2264657374696e6174696f6e4163636f756e744964223a223237333138222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 33, completed 34; session B
COMMIT;
-- bind: []
-- rows: []

-- submitted 35, completed 36; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27317"]
-- rows: [{"balance_paise":"50000"}]

-- submitted 37, completed 38; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 39, completed 40; session A
SELECT balance_paise FROM public.accounts WHERE id=$1;
-- bind: ["27317"]
-- rows: [{"balance_paise":"40000"}]
```

</details>

## 3. SERIALIZABLE: prevent write skew, not just a same-row update conflict

Two wallets each begin with 10000 paise. The hypothetical shared policy is to retain at least 10000 across the pair. Both transactions read the pair's sum before either writes, then each withdraws 10000 from a different wallet into a different system account. There are no shared sink writes. Every individual wallet remains nonnegative and every journal is balanced, so local CHECKs alone cannot enforce this cross-wallet policy.

Control at REPEATABLE READ: A read 20000, B read 20000; both committed and the pair ended at 0. This is genuine aggregate-policy write skew, not a negative-wallet anomaly.

SERIALIZABLE: A PID 1797, B PID 1798; both read 20000. A committed, B rolled_back, and the final reserve was 10000.

Actual PostgreSQL error:

```text
SQLSTATE 40001
could not serialize access due to read/write dependencies among transactions
Reason code: Canceled on identification as a pivot, during write.
The transaction might succeed if retried.
```

The error is captured where PostgreSQL actually raised it in the trace. SSI detects the read/write dependency cycle; it does not merely acquire more account locks. A whole-transaction retry can be appropriate for serializable workflows, but external effects and uncertain COMMIT outcomes require idempotency. The M2 internal engine performs no automatic retries.

### REPEATABLE READ control transcript

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1798}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1797}]

-- submitted 5, completed 6; session A
BEGIN ISOLATION LEVEL REPEATABLE READ;
-- bind: []
-- rows: []

-- submitted 7, completed 8; session B
BEGIN ISOLATION LEVEL REPEATABLE READ;
-- bind: []
-- rows: []

-- submitted 9, completed 10; session A
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27323","27324"]]
-- rows: [{"reserve_paise":"20000"}]

-- submitted 11, completed 12; session B
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27323","27324"]]
-- rows: [{"reserve_paise":"20000"}]

-- submitted 13, completed 14; session A
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27323"]
-- rows: [{"id":"27323"}]

-- submitted 15, completed 16; session A
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27325"]
-- rows: [{"id":"27325"}]

-- submitted 17, completed 18; session A
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3545"]
-- rows: [{"id":"3545","role":"user","status":"active"}]

-- submitted 19, completed 20; session A
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3545","e09f9ba4-1bf8-4fde-ac0d-f243eee2ea80","3539627fe0e8447d0bdb59edc5c4e3c090f98263aee47560411f30de41e2143f"]
-- rows: [{"id":"15560"}]

-- submitted 21, completed 22; session A
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3545","15560","27323","27325","10000",null,"user"]
-- rows: [{"id":"15284"}]

-- submitted 23, completed 24; session A
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15284","27323","debit","10000"]
-- rows: []

-- submitted 25, completed 26; session A
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15284","27325","credit","10000"]
-- rows: []

-- submitted 27, completed 28; session A
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15284"]
-- rows: []

-- submitted 29, completed 30; session A
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15560","bytea hex: 7b226964223a223135323834222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333233222c2264657374696e6174696f6e4163636f756e744964223a223237333235222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 31, completed 32; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 33, completed 34; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27324"]
-- rows: [{"id":"27324"}]

-- submitted 35, completed 36; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27326"]
-- rows: [{"id":"27326"}]

-- submitted 37, completed 38; session B
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3546"]
-- rows: [{"id":"3546","role":"user","status":"active"}]

-- submitted 39, completed 40; session B
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3546","ff9b621c-4776-43d9-8d65-82b07134c9e9","2ca5f31d39e97fdd12f4f528930ebf4136be469e743957cc26f6a9bbabba8be8"]
-- rows: [{"id":"15561"}]

-- submitted 41, completed 42; session B
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3546","15561","27324","27326","10000",null,"user"]
-- rows: [{"id":"15285"}]

-- submitted 43, completed 44; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15285","27324","debit","10000"]
-- rows: []

-- submitted 45, completed 46; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15285","27326","credit","10000"]
-- rows: []

-- submitted 47, completed 48; session B
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15285"]
-- rows: []

-- submitted 49, completed 50; session B
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15561","bytea hex: 7b226964223a223135323835222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333234222c2264657374696e6174696f6e4163636f756e744964223a223237333236222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 51, completed 52; session B
COMMIT;
-- bind: []
-- rows: []

-- submitted 53, completed 54; session A
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27323","27324"]]
-- rows: [{"reserve_paise":"0"}]
```

</details>

### SERIALIZABLE transcript

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1797}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1798}]

-- submitted 5, completed 6; session A
BEGIN ISOLATION LEVEL SERIALIZABLE;
-- bind: []
-- rows: []

-- submitted 7, completed 8; session B
BEGIN ISOLATION LEVEL SERIALIZABLE;
-- bind: []
-- rows: []

-- submitted 9, completed 10; session A
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27328","27329"]]
-- rows: [{"reserve_paise":"20000"}]

-- submitted 11, completed 12; session B
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27328","27329"]]
-- rows: [{"reserve_paise":"20000"}]

-- submitted 13, completed 14; session A
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27328"]
-- rows: [{"id":"27328"}]

-- submitted 15, completed 16; session A
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27330"]
-- rows: [{"id":"27330"}]

-- submitted 17, completed 18; session A
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3548"]
-- rows: [{"id":"3548","role":"user","status":"active"}]

-- submitted 19, completed 20; session A
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3548","8dc6ee56-6409-485b-8da8-39e20cea8ab6","b148b282b76aead308db7764029e31cda62a71ceda0a73d8d30559746b39da63"]
-- rows: [{"id":"15564"}]

-- submitted 21, completed 22; session A
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3548","15564","27328","27330","10000",null,"user"]
-- rows: [{"id":"15288"}]

-- submitted 23, completed 24; session A
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15288","27328","debit","10000"]
-- rows: []

-- submitted 25, completed 26; session A
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15288","27330","credit","10000"]
-- rows: []

-- submitted 27, completed 28; session A
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15288"]
-- rows: []

-- submitted 29, completed 30; session A
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15564","bytea hex: 7b226964223a223135323838222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333238222c2264657374696e6174696f6e4163636f756e744964223a223237333330222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 31, completed 32; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 33, completed 34; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27329"]
-- rows: [{"id":"27329"}]

-- submitted 35, completed 36; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27331"]
-- rows: [{"id":"27331"}]

-- submitted 37, completed 38; session B
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3549"]
-- rows: [{"id":"3549","role":"user","status":"active"}]

-- submitted 39, completed 40; session B
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3549","06014272-69af-4eb7-b486-24f27df162dd","afb88bd5450ce95a53989ce223f051309da36359d066a6ac4485ee9a5c9f6bdf"]
-- ERROR 40001: could not serialize access due to read/write dependencies among transactions
-- DETAIL: Reason code: Canceled on identification as a pivot, during write.
-- HINT: The transaction might succeed if retried.

-- submitted 41, completed 42; session B
ROLLBACK;
-- bind: []
-- rows: []

-- submitted 43, completed 44; session A
SELECT sum(balance_paise)::text AS reserve_paise FROM public.accounts WHERE id=ANY($1::bigint[]);
-- bind: [["27328","27329"]]
-- rows: [{"reserve_paise":"10000"}]
```

</details>

## 4. REPEATABLE READ with a JOIN

Observed at 2026-11-18T12:29:29.657Z. The query joins accounts to users on owner_user_id. The account balance remains 50000 within A and becomes 40000 after COMMIT. A JOIN does not opt individual tables out of the transaction snapshot. The owner row is present in both reads; the changed financial value is the account balance.

<details>
<summary>Complete observed SQL, bound parameters, outputs and ordering</summary>

```sql
-- submitted 1, completed 2; session A
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1797}]

-- submitted 3, completed 4; session B
SELECT pg_backend_pid() AS pid;
-- bind: []
-- rows: [{"pid":1798}]

-- submitted 5, completed 6; session A
BEGIN ISOLATION LEVEL REPEATABLE READ;
-- bind: []
-- rows: []

-- submitted 7, completed 8; session A
SELECT a.balance_paise, u.display_name FROM public.accounts a JOIN public.users u ON u.id=a.owner_user_id WHERE a.id=$1;
-- bind: ["27320"]
-- rows: [{"balance_paise":"50000","display_name":"M2 test fixture"}]

-- submitted 9, completed 10; session B
BEGIN ISOLATION LEVEL READ COMMITTED;
-- bind: []
-- rows: []

-- submitted 11, completed 12; session B
SET LOCAL lock_timeout = '10s';
-- bind: []
-- rows: []

-- submitted 13, completed 14; session B
SELECT id, role, status FROM public.users WHERE id = $1;
-- bind: ["3542"]
-- rows: [{"id":"3542","role":"user","status":"active"}]

-- submitted 15, completed 16; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27320"]
-- rows: [{"id":"27320"}]

-- submitted 17, completed 18; session B
SELECT id FROM public.accounts WHERE id = $1 FOR UPDATE;
-- bind: ["27321"]
-- rows: [{"id":"27321"}]

-- submitted 19, completed 20; session B
SELECT id, owner_user_id, kind, normal_side, balance_paise, status, currency
     FROM public.accounts WHERE id = ANY($1::bigint[]) ORDER BY id;
-- bind: [["27320","27321"]]
-- rows: [{"id":"27320","owner_user_id":"3542","kind":"user_wallet","normal_side":"credit","balance_paise":"50000","status":"active","currency":"INR"},{"id":"27321","owner_user_id":"3543","kind":"user_wallet","normal_side":"credit","balance_paise":"0","status":"active","currency":"INR"}]

-- submitted 21, completed 22; session B
INSERT INTO public.idempotency_keys(user_id, key, request_hash, path)
     VALUES ($1, $2, $3, '/internal/transfers') RETURNING id;
-- bind: ["3542","db78465a-0b2a-4c8f-941a-4f8475180802","d91480aa8bd20eb24c7a32bf5db6a8a9440cf0ed235fd40448655a68aacef490"]
-- rows: [{"id":"15557"}]

-- submitted 23, completed 24; session B
INSERT INTO public.transfers(requested_by_user_id, idempotency_key_id, source_account_id,
      destination_account_id, amount_paise, description, actor_user_id, actor_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $1, $7) RETURNING id;
-- bind: ["3542","15557","27320","27321","10000",null,"user"]
-- rows: [{"id":"15281"}]

-- submitted 25, completed 26; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15281","27320","debit","10000"]
-- rows: []

-- submitted 27, completed 28; session B
INSERT INTO public.ledger_entries(transfer_id, account_id, direction, amount_paise) VALUES ($1, $2, $3, $4);
-- bind: ["15281","27321","credit","10000"]
-- rows: []

-- submitted 29, completed 30; session B
UPDATE public.transfers SET status = 'posted', action = 'post' WHERE id = $1;
-- bind: ["15281"]
-- rows: []

-- submitted 31, completed 32; session B
UPDATE public.idempotency_keys SET status = 'completed', response_status_code = 201,
      response_body = $2, response_content_type = 'application/json' WHERE id = $1;
-- bind: ["15557","bytea hex: 7b226964223a223135323831222c22737461747573223a22706f73746564222c22736f757263654163636f756e744964223a223237333230222c2264657374696e6174696f6e4163636f756e744964223a223237333231222c22616d6f756e745061697365223a223130303030227d"]
-- rows: []

-- submitted 33, completed 34; session B
COMMIT;
-- bind: []
-- rows: []

-- submitted 35, completed 36; session A
SELECT a.balance_paise, u.display_name FROM public.accounts a JOIN public.users u ON u.id=a.owner_user_id WHERE a.id=$1;
-- bind: ["27320"]
-- rows: [{"balance_paise":"50000","display_name":"M2 test fixture"}]

-- submitted 37, completed 38; session A
COMMIT;
-- bind: []
-- rows: []

-- submitted 39, completed 40; session A
SELECT a.balance_paise, u.display_name FROM public.accounts a JOIN public.users u ON u.id=a.owner_user_id WHERE a.id=$1;
-- bind: ["27320"]
-- rows: [{"balance_paise":"40000","display_name":"M2 test fixture"}]
```

</details>

## Implementation choice

The implemented fixed-account transfer uses READ COMMITTED plus ascending FOR UPDATE locks on every affected account and an explicit re-read while those locks remain held. Its affordability predicates concern those locked rows. It does not claim to enforce arbitrary aggregate/window policies such as this write-skew example; future fraud predicates need their own concurrency design. SERIALIZABLE offers broader anomaly detection with additional bookkeeping and possible 40001 transaction aborts.

PostgreSQL 17 primary references: [transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html), [explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html). The transcripts are local experimental evidence.
