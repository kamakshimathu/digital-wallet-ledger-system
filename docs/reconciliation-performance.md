# Reconciliation SQL performance

Actual local PostgreSQL 17 EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) measurements. No timings are estimates or invented.

Dataset: **1000000 ledger entries**, **500000 transfers**, 10,000 receiving wallets, one zero-balance spare wallet and one system control account. All payments are 100 paise, distributed uniformly among those receiving wallets. The fixture is healthy and uses the actual migrated schema/indexes. Totals are debit 50000000 and credit 50000000 paise.

The administrative fixture was bulk-loaded with transaction-local trigger suppression only in fresh isolated database `wallet_m4_benchmark_1b183494f526484dac785d92a68430e6`. FK relationships, double entries, projected balances, completed request records and status history were constructed consistently. This bypass is not available to production runtime, and these results do not measure protected financial write throughput. No production/application database received benchmark rows. The isolated database is retained; no existing database or volume was deleted.

Fixture setup took 53.403 seconds including migration/provisioning/loading. Database size after loading: 928298675 bytes. VACUUM (ANALYZE) ran for accounts, transfers and ledger_entries before plans were measured. Those three tables are the query inputs; statistics and visibility maps favor index-only access where the planner chooses it.

Environment: PostgreSQL 17.12 (Debian 17.12-1.pgdg12+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit. work_mem=4MB, shared_buffers=128MB, max_parallel_workers_per_gather=2. This is a single local run, not a production SLA or a cold-cache/repeated statistical study. Queries run sequentially under one REPEATABLE READ transaction; later queries may benefit from pages read earlier. The measured admin session has the same financial SELECT visibility as the worker role, but is not a separate runtime-role benchmark.

| Query | Actual execution ms | Root output rows | Scan types | Indexes actually used |
| --- | ---: | ---: | --- | --- |
| global | 116.488 | 1 | Index Only Scan, Seq Scan | accounts_system_code_key, transfers_idempotency_key_id_key |
| transfer | 589.974 | 0 | Index Scan | ledger_entries_transfer |
| balance | 446.239 | 0 | Seq Scan | none |
| overdraft | 284.179 | 0 | Seq Scan | none |
| orphan | 2005.553 | 0 | Subquery Scan, Index Only Scan, Seq Scan | ledger_entries_transfer, transfers_pkey, accounts_owner_statement |

Root output rows count violations (except the global aggregate's one summary row), not the number of source rows read. The full node trees below record actual rows, loops, buffers and parallel-worker observations.

## Interpretation and indexes

All five checks intentionally inspect a full-ledger snapshot. Global totals and full-account reconstruction can reasonably use sequential or parallel scans; a selective timestamp index would not make an all-history check selective. The full balance/overdraft checks aggregate the ledger once per query, rather than issuing one query per account. A negative-system balance is expected and excluded from wallet-overdraft results.

Per-transfer aggregation and lifecycle/orphan joins can benefit from the existing ledger_entries_transfer index and transfer primary key, but the planner may prefer full scans/hash joins for broad inputs. The actual choices are recorded above rather than assumed. The existing account statement index supports selective account history; it does not contain all monetary/direction columns needed by a covering reconciliation scan.

Potential future experiments are covering indexes on ledger_entries(transfer_id) INCLUDE(direction,amount_paise) and ledger_entries(account_id) INCLUDE(direction,amount_paise). They could enable index-only aggregation after vacuum, at the cost of more disk, WAL, cache use and writes for every ledger insert. They overlap existing access paths, so they were **not added or claimed faster** without an A/B benchmark. Financial immutability helps visibility-map stability, but concurrent ingestion means vacuum coverage cannot be assumed.

Migration 0007 adds only a small partial operational index on running reports by job/id. Existing report/issue indexes serve administrative status lookup. No new financial index was justified by this single full-scan benchmark. Orphan checks perform multiple integrity-oriented anti-joins; their cost is intentionally reported rather than hidden behind production FK assumptions.

The observed complete queries fit the 120-second job budget in this environment, but this alone does not prove report persistence for millions of corrupt rows fits that budget. Future capacity studies should vary wallet count, transfer skew, split-entry fanout, corruption density, active-write load, cache state and data size, then test end-to-end report persistence. Current service materializes issue rows in memory and inserts each explicitly; paging/bulk persistence may be needed at high corruption density. Long RR snapshots retain old row versions. The current report aggregate columns also remain BIGINT, so totals exceeding that range fail explicitly rather than truncate.

## Existing indexes

```sql
CREATE INDEX accounts_owner_statement ON public.accounts USING btree (owner_user_id, id);
CREATE UNIQUE INDEX accounts_pkey ON public.accounts USING btree (id);
CREATE UNIQUE INDEX accounts_system_code_key ON public.accounts USING btree (system_code);
CREATE UNIQUE INDEX ledger_entries_pkey ON public.ledger_entries USING btree (id);
CREATE INDEX ledger_entries_statement ON public.ledger_entries USING btree (account_id, created_at DESC, id DESC);
CREATE INDEX ledger_entries_transfer ON public.ledger_entries USING btree (transfer_id);
CREATE INDEX transfers_destination_history ON public.transfers USING btree (destination_account_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX transfers_idempotency_key_id_key ON public.transfers USING btree (idempotency_key_id);
CREATE UNIQUE INDEX transfers_one_effective_reversal ON public.transfers USING btree (reversal_of_transfer_id) WHERE ((reversal_of_transfer_id IS NOT NULL) AND (status = ANY (ARRAY['pending'::text, 'held'::text, 'posted'::text])));
CREATE UNIQUE INDEX transfers_pkey ON public.transfers USING btree (id);
CREATE INDEX transfers_request_history ON public.transfers USING btree (requested_by_user_id, created_at DESC, id DESC);
CREATE INDEX transfers_source_history ON public.transfers USING btree (source_account_id, created_at DESC, id DESC);
```

## global

Exact query (bound parameters ["2026-11-17T12:44:28.761Z"]):

```sql
SELECT $1::timestamptz AS snapshot_at, count(*)::text AS entry_count,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)::text AS debit,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)::text AS credit,
      (SELECT count(*)::text FROM public.accounts) AS account_count,
      (SELECT count(*)::text FROM public.transfers) AS transfer_count
      FROM public.ledger_entries
```

<details><summary>Actual EXPLAIN ANALYZE JSON, including rows, loops, buffers and timing</summary>

```json
[
  {
    "Plan": {
      "Node Type": "Aggregate",
      "Strategy": "Plain",
      "Partial Mode": "Finalize",
      "Parallel Aware": false,
      "Async Capable": false,
      "Startup Cost": 31577.4,
      "Total Cost": 31577.43,
      "Plan Rows": 1,
      "Plan Width": 168,
      "Actual Startup Time": 113.864,
      "Actual Total Time": 116.438,
      "Actual Rows": 1,
      "Actual Loops": 1,
      "Shared Hit Blocks": 1728,
      "Shared Read Blocks": 9004,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 104,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0,
      "Plans": [
        {
          "Node Type": "Aggregate",
          "Strategy": "Plain",
          "Partial Mode": "Simple",
          "Parent Relationship": "InitPlan",
          "Subplan Name": "InitPlan 1",
          "Parallel Aware": false,
          "Async Capable": false,
          "Startup Cost": 255.32,
          "Total Cost": 255.33,
          "Plan Rows": 1,
          "Plan Width": 32,
          "Actual Startup Time": 1.145,
          "Actual Total Time": 1.146,
          "Actual Rows": 1,
          "Actual Loops": 1,
          "Shared Hit Blocks": 4,
          "Shared Read Blocks": 10,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 10,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Index Only Scan",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Scan Direction": "Forward",
              "Index Name": "accounts_system_code_key",
              "Relation Name": "accounts",
              "Alias": "accounts",
              "Startup Cost": 0.29,
              "Total Cost": 230.31,
              "Plan Rows": 10002,
              "Plan Width": 0,
              "Actual Startup Time": 0.049,
              "Actual Total Time": 0.681,
              "Actual Rows": 10002,
              "Actual Loops": 1,
              "Heap Fetches": 0,
              "Shared Hit Blocks": 4,
              "Shared Read Blocks": 10,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 10,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0
            }
          ]
        },
        {
          "Node Type": "Aggregate",
          "Strategy": "Plain",
          "Partial Mode": "Finalize",
          "Parent Relationship": "InitPlan",
          "Subplan Name": "InitPlan 2",
          "Parallel Aware": false,
          "Async Capable": false,
          "Startup Cost": 11600.8,
          "Total Cost": 11600.82,
          "Plan Rows": 1,
          "Plan Width": 32,
          "Actual Startup Time": 31.565,
          "Actual Total Time": 34.055,
          "Actual Rows": 1,
          "Actual Loops": 1,
          "Shared Hit Blocks": 1372,
          "Shared Read Blocks": 0,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 0,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Gather",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Startup Cost": 11600.59,
              "Total Cost": 11600.8,
              "Plan Rows": 2,
              "Plan Width": 8,
              "Actual Startup Time": 31.458,
              "Actual Total Time": 34.043,
              "Actual Rows": 3,
              "Actual Loops": 1,
              "Workers Planned": 2,
              "Workers Launched": 2,
              "Single Copy": false,
              "Shared Hit Blocks": 1372,
              "Shared Read Blocks": 0,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 0,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Plans": [
                {
                  "Node Type": "Aggregate",
                  "Strategy": "Plain",
                  "Partial Mode": "Partial",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": false,
                  "Async Capable": false,
                  "Startup Cost": 10600.59,
                  "Total Cost": 10600.6,
                  "Plan Rows": 1,
                  "Plan Width": 8,
                  "Actual Startup Time": 28.193,
                  "Actual Total Time": 28.194,
                  "Actual Rows": 1,
                  "Actual Loops": 3,
                  "Shared Hit Blocks": 1372,
                  "Shared Read Blocks": 0,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 0,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": [],
                  "Plans": [
                    {
                      "Node Type": "Index Only Scan",
                      "Parent Relationship": "Outer",
                      "Parallel Aware": true,
                      "Async Capable": false,
                      "Scan Direction": "Forward",
                      "Index Name": "transfers_idempotency_key_id_key",
                      "Relation Name": "transfers",
                      "Alias": "transfers",
                      "Startup Cost": 0.42,
                      "Total Cost": 10079.76,
                      "Plan Rows": 208333,
                      "Plan Width": 0,
                      "Actual Startup Time": 0.037,
                      "Actual Total Time": 20.39,
                      "Actual Rows": 166667,
                      "Actual Loops": 3,
                      "Heap Fetches": 0,
                      "Shared Hit Blocks": 1372,
                      "Shared Read Blocks": 0,
                      "Shared Dirtied Blocks": 0,
                      "Shared Written Blocks": 0,
                      "Local Hit Blocks": 0,
                      "Local Read Blocks": 0,
                      "Local Dirtied Blocks": 0,
                      "Local Written Blocks": 0,
                      "Temp Read Blocks": 0,
                      "Temp Written Blocks": 0,
                      "Workers": []
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          "Node Type": "Gather",
          "Parent Relationship": "Outer",
          "Parallel Aware": false,
          "Async Capable": false,
          "Startup Cost": 19721.01,
          "Total Cost": 19721.22,
          "Plan Rows": 2,
          "Plan Width": 72,
          "Actual Startup Time": 80.955,
          "Actual Total Time": 81.212,
          "Actual Rows": 3,
          "Actual Loops": 1,
          "Workers Planned": 2,
          "Workers Launched": 2,
          "Single Copy": false,
          "Shared Hit Blocks": 352,
          "Shared Read Blocks": 8994,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 94,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Aggregate",
              "Strategy": "Plain",
              "Partial Mode": "Partial",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Startup Cost": 18721.01,
              "Total Cost": 18721.02,
              "Plan Rows": 1,
              "Plan Width": 72,
              "Actual Startup Time": 78.083,
              "Actual Total Time": 78.084,
              "Actual Rows": 1,
              "Actual Loops": 3,
              "Shared Hit Blocks": 352,
              "Shared Read Blocks": 8994,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 94,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Workers": [],
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": true,
                  "Async Capable": false,
                  "Relation Name": "ledger_entries",
                  "Alias": "ledger_entries",
                  "Startup Cost": 0,
                  "Total Cost": 13512.67,
                  "Plan Rows": 416667,
                  "Plan Width": 14,
                  "Actual Startup Time": 0.107,
                  "Actual Total Time": 29.328,
                  "Actual Rows": 333333,
                  "Actual Loops": 3,
                  "Shared Hit Blocks": 352,
                  "Shared Read Blocks": 8994,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 94,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": []
                }
              ]
            }
          ]
        }
      ]
    },
    "Planning": {
      "Shared Hit Blocks": 31,
      "Shared Read Blocks": 2,
      "Shared Dirtied Blocks": 2,
      "Shared Written Blocks": 2,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0
    },
    "Planning Time": 0.191,
    "Triggers": [],
    "Execution Time": 116.488
  }
]
```

</details>

## transfer

Exact query (bound parameters ["2026-11-17T12:44:28.761Z"]):

```sql
SELECT 'transfer_balance' AS issue_type, NULL::text AS account_id, transfer_id::text,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)::text AS expected_paise,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)::text AS actual_paise,
      jsonb_build_object('snapshotAt',$1::text,'entryCount',count(*)::text) AS detail
      FROM public.ledger_entries GROUP BY transfer_id
      HAVING coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)
        <> coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)
```

<details><summary>Actual EXPLAIN ANALYZE JSON, including rows, loops, buffers and timing</summary>

```json
[
  {
    "Plan": {
      "Node Type": "Aggregate",
      "Strategy": "Sorted",
      "Partial Mode": "Simple",
      "Parallel Aware": false,
      "Async Capable": false,
      "Startup Cost": 0.42,
      "Total Cost": 92461.35,
      "Plan Rows": 520362,
      "Plan Width": 200,
      "Actual Startup Time": 589.938,
      "Actual Total Time": 589.939,
      "Actual Rows": 0,
      "Actual Loops": 1,
      "Group Key": [
        "transfer_id"
      ],
      "Filter": "(COALESCE(sum(amount_paise) FILTER (WHERE (direction = 'debit'::text)), '0'::numeric) <> COALESCE(sum(amount_paise) FILTER (WHERE (direction = 'credit'::text)), '0'::numeric))",
      "Rows Removed by Filter": 500000,
      "Shared Hit Blocks": 990654,
      "Shared Read Blocks": 12081,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 7937,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0,
      "Plans": [
        {
          "Node Type": "Index Scan",
          "Parent Relationship": "Outer",
          "Parallel Aware": false,
          "Async Capable": false,
          "Scan Direction": "Forward",
          "Index Name": "ledger_entries_transfer",
          "Relation Name": "ledger_entries",
          "Alias": "ledger_entries",
          "Startup Cost": 0.42,
          "Total Cost": 56601.11,
          "Plan Rows": 1000000,
          "Plan Width": 22,
          "Actual Startup Time": 0.052,
          "Actual Total Time": 295.113,
          "Actual Rows": 1000000,
          "Actual Loops": 1,
          "Shared Hit Blocks": 990654,
          "Shared Read Blocks": 12081,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 7937,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0
        }
      ]
    },
    "Planning": {
      "Shared Hit Blocks": 0,
      "Shared Read Blocks": 0,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 0,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0
    },
    "Planning Time": 0.159,
    "Triggers": [],
    "Execution Time": 589.974
  }
]
```

</details>

## balance

Exact query (bound parameters ["0"]):

```sql
SELECT 'stored_balance' AS issue_type, a.id::text AS account_id, NULL::text AS transfer_id,
      ($1::bigint + coalesce(sum(CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric
        ELSE -e.amount_paise::numeric END),0))::text AS expected_paise, a.balance_paise::text AS actual_paise,
      jsonb_build_object('kind',a.kind,'normalSide',a.normal_side,'openingPaise',$1::text) AS detail
      FROM public.accounts a LEFT JOIN public.ledger_entries e ON e.account_id = a.id
      GROUP BY a.id HAVING a.balance_paise::numeric <> $1::bigint + coalesce(sum(
        CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0)
```

<details><summary>Actual EXPLAIN ANALYZE JSON, including rows, loops, buffers and timing</summary>

```json
[
  {
    "Plan": {
      "Node Type": "Aggregate",
      "Strategy": "Hashed",
      "Partial Mode": "Simple",
      "Parallel Aware": false,
      "Async Capable": false,
      "Startup Cost": 37505.16,
      "Total Cost": 37904.24,
      "Plan Rows": 9952,
      "Plan Width": 200,
      "Actual Startup Time": 446.145,
      "Actual Total Time": 446.148,
      "Actual Rows": 0,
      "Actual Loops": 1,
      "Group Key": [
        "a.id"
      ],
      "Filter": "((a.balance_paise)::numeric <> ('0'::numeric + COALESCE(sum(CASE WHEN (e.direction = a.normal_side) THEN (e.amount_paise)::numeric ELSE (- (e.amount_paise)::numeric) END), '0'::numeric)))",
      "Planned Partitions": 0,
      "HashAgg Batches": 1,
      "Peak Memory Usage": 4241,
      "Disk Usage": 0,
      "Rows Removed by Filter": 10002,
      "Shared Hit Blocks": 9346,
      "Shared Read Blocks": 308,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 281,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0,
      "Plans": [
        {
          "Node Type": "Hash Join",
          "Parent Relationship": "Outer",
          "Parallel Aware": false,
          "Async Capable": false,
          "Join Type": "Right",
          "Startup Cost": 533.04,
          "Total Cost": 22505.16,
          "Plan Rows": 1000000,
          "Plan Width": 48,
          "Actual Startup Time": 4.235,
          "Actual Total Time": 232.46,
          "Actual Rows": 1000001,
          "Actual Loops": 1,
          "Inner Unique": true,
          "Hash Cond": "(e.account_id = a.id)",
          "Shared Hit Blocks": 9346,
          "Shared Read Blocks": 308,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 281,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Seq Scan",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Relation Name": "ledger_entries",
              "Alias": "e",
              "Startup Cost": 0,
              "Total Cost": 19346,
              "Plan Rows": 1000000,
              "Plan Width": 22,
              "Actual Startup Time": 0.006,
              "Actual Total Time": 51.662,
              "Actual Rows": 1000000,
              "Actual Loops": 1,
              "Shared Hit Blocks": 9346,
              "Shared Read Blocks": 0,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 0,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0
            },
            {
              "Node Type": "Hash",
              "Parent Relationship": "Inner",
              "Parallel Aware": false,
              "Async Capable": false,
              "Startup Cost": 408.02,
              "Total Cost": 408.02,
              "Plan Rows": 10002,
              "Plan Width": 34,
              "Actual Startup Time": 4.211,
              "Actual Total Time": 4.212,
              "Actual Rows": 10002,
              "Actual Loops": 1,
              "Hash Buckets": 16384,
              "Original Hash Buckets": 16384,
              "Hash Batches": 1,
              "Original Hash Batches": 1,
              "Peak Memory Usage": 793,
              "Shared Hit Blocks": 0,
              "Shared Read Blocks": 308,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 281,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": false,
                  "Async Capable": false,
                  "Relation Name": "accounts",
                  "Alias": "a",
                  "Startup Cost": 0,
                  "Total Cost": 408.02,
                  "Plan Rows": 10002,
                  "Plan Width": 34,
                  "Actual Startup Time": 0.037,
                  "Actual Total Time": 2.607,
                  "Actual Rows": 10002,
                  "Actual Loops": 1,
                  "Shared Hit Blocks": 0,
                  "Shared Read Blocks": 308,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 281,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0
                }
              ]
            }
          ]
        }
      ]
    },
    "Planning": {
      "Shared Hit Blocks": 31,
      "Shared Read Blocks": 17,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 16,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0
    },
    "Planning Time": 0.572,
    "Triggers": [],
    "Execution Time": 446.239
  }
]
```

</details>

## overdraft

Exact query (bound parameters ["user_wallet"]):

```sql
SELECT 'wallet_overdraft' AS issue_type, a.id::text AS account_id, NULL::text AS transfer_id,
      '0'::text AS expected_paise, coalesce(sum(CASE WHEN e.direction = a.normal_side
        THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0)::text AS actual_paise,
      jsonb_build_object('ownerUserId',a.owner_user_id::text) AS detail
      FROM public.accounts a LEFT JOIN public.ledger_entries e ON e.account_id = a.id
      WHERE a.kind = $1 AND a.owner_user_id IS NOT NULL GROUP BY a.id
      HAVING coalesce(sum(CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0) < 0
```

<details><summary>Actual EXPLAIN ANALYZE JSON, including rows, loops, buffers and timing</summary>

```json
[
  {
    "Plan": {
      "Node Type": "Aggregate",
      "Strategy": "Hashed",
      "Partial Mode": "Simple",
      "Parallel Aware": false,
      "Async Capable": false,
      "Startup Cost": 37527.14,
      "Total Cost": 37735.46,
      "Plan Rows": 3333,
      "Plan Width": 200,
      "Actual Startup Time": 284.11,
      "Actual Total Time": 284.114,
      "Actual Rows": 0,
      "Actual Loops": 1,
      "Group Key": [
        "a.id"
      ],
      "Filter": "(COALESCE(sum(CASE WHEN (e.direction = a.normal_side) THEN (e.amount_paise)::numeric ELSE (- (e.amount_paise)::numeric) END), '0'::numeric) < '0'::numeric)",
      "Planned Partitions": 0,
      "HashAgg Batches": 1,
      "Peak Memory Usage": 3985,
      "Disk Usage": 0,
      "Rows Removed by Filter": 10001,
      "Shared Hit Blocks": 9654,
      "Shared Read Blocks": 0,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 0,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0,
      "Plans": [
        {
          "Node Type": "Hash Join",
          "Parent Relationship": "Outer",
          "Parallel Aware": false,
          "Async Capable": false,
          "Join Type": "Right",
          "Startup Cost": 558.02,
          "Total Cost": 22530.14,
          "Plan Rows": 999800,
          "Plan Width": 37,
          "Actual Startup Time": 55.226,
          "Actual Total Time": 170.597,
          "Actual Rows": 500001,
          "Actual Loops": 1,
          "Inner Unique": true,
          "Hash Cond": "(e.account_id = a.id)",
          "Shared Hit Blocks": 9654,
          "Shared Read Blocks": 0,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 0,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Seq Scan",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Relation Name": "ledger_entries",
              "Alias": "e",
              "Startup Cost": 0,
              "Total Cost": 19346,
              "Plan Rows": 1000000,
              "Plan Width": 22,
              "Actual Startup Time": 0.006,
              "Actual Total Time": 46.957,
              "Actual Rows": 1000000,
              "Actual Loops": 1,
              "Shared Hit Blocks": 9346,
              "Shared Read Blocks": 0,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 0,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0
            },
            {
              "Node Type": "Hash",
              "Parent Relationship": "Inner",
              "Parallel Aware": false,
              "Async Capable": false,
              "Startup Cost": 433.02,
              "Total Cost": 433.02,
              "Plan Rows": 10000,
              "Plan Width": 23,
              "Actual Startup Time": 2.583,
              "Actual Total Time": 2.584,
              "Actual Rows": 10001,
              "Actual Loops": 1,
              "Hash Buckets": 16384,
              "Original Hash Buckets": 16384,
              "Hash Batches": 1,
              "Original Hash Batches": 1,
              "Peak Memory Usage": 675,
              "Shared Hit Blocks": 308,
              "Shared Read Blocks": 0,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 0,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": false,
                  "Async Capable": false,
                  "Relation Name": "accounts",
                  "Alias": "a",
                  "Startup Cost": 0,
                  "Total Cost": 433.02,
                  "Plan Rows": 10000,
                  "Plan Width": 23,
                  "Actual Startup Time": 0.01,
                  "Actual Total Time": 1.401,
                  "Actual Rows": 10001,
                  "Actual Loops": 1,
                  "Filter": "((owner_user_id IS NOT NULL) AND (kind = 'user_wallet'::text))",
                  "Rows Removed by Filter": 1,
                  "Shared Hit Blocks": 308,
                  "Shared Read Blocks": 0,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 0,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0
                }
              ]
            }
          ]
        }
      ]
    },
    "Planning": {
      "Shared Hit Blocks": 14,
      "Shared Read Blocks": 0,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 0,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0
    },
    "Planning Time": 0.274,
    "Triggers": [],
    "Execution Time": 284.179
  }
]
```

</details>

## orphan

Exact query (bound parameters ["posted","pending",["held","rejected"]]):

```sql
WITH counts AS (
      SELECT transfer_id, count(*) AS entry_count FROM public.ledger_entries GROUP BY transfer_id
    )
    SELECT 'transfer_lifecycle' AS issue_type, NULL::text AS account_id, t.id::text AS transfer_id,
      NULL::text AS expected_paise, NULL::text AS actual_paise,
      jsonb_build_object('status',t.status,'entryCount',coalesce(c.entry_count,0)::text,
        'violation',CASE WHEN t.status = $1 THEN 'posted_missing_required_entries'
          WHEN t.status = $2 THEN 'uncommitted_pending_state' ELSE 'nonposting_state_has_entries' END) AS detail
    FROM public.transfers t LEFT JOIN counts c ON c.transfer_id = t.id
    WHERE (t.status = $1 AND coalesce(c.entry_count,0) < 2) OR t.status = $2
      OR (t.status = ANY($3::text[]) AND coalesce(c.entry_count,0) <> 0)
    UNION ALL
    SELECT 'orphan_entry', NULL::text, NULL::text, NULL::text, NULL::text,
      jsonb_build_object('entryId',e.id::text,'missingTransferId',e.transfer_id::text)
    FROM public.ledger_entries e LEFT JOIN public.transfers t ON t.id = e.transfer_id WHERE t.id IS NULL
    UNION ALL
    SELECT 'orphan_account', NULL::text, NULL::text, NULL::text, NULL::text,
      jsonb_build_object('entryId',e.id::text,'missingAccountId',e.account_id::text)
    FROM public.ledger_entries e LEFT JOIN public.accounts a ON a.id = e.account_id WHERE a.id IS NULL
```

<details><summary>Actual EXPLAIN ANALYZE JSON, including rows, loops, buffers and timing</summary>

```json
[
  {
    "Plan": {
      "Node Type": "Append",
      "Parallel Aware": false,
      "Async Capable": false,
      "Startup Cost": 23897.42,
      "Total Cost": 123677.77,
      "Plan Rows": 174328,
      "Plan Width": 192,
      "Actual Startup Time": 1029.508,
      "Actual Total Time": 1035.904,
      "Actual Rows": 0,
      "Actual Loops": 1,
      "Shared Hit Blocks": 20246,
      "Shared Read Blocks": 13078,
      "Shared Dirtied Blocks": 0,
      "Shared Written Blocks": 1438,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 3255,
      "Temp Written Blocks": 3255,
      "Subplans Removed": 0,
      "Plans": [
        {
          "Node Type": "Hash Join",
          "Parent Relationship": "Member",
          "Parallel Aware": false,
          "Async Capable": false,
          "Join Type": "Right",
          "Startup Cost": 23897.42,
          "Total Cost": 77310.51,
          "Plan Rows": 174326,
          "Plan Width": 192,
          "Actual Startup Time": 750.641,
          "Actual Total Time": 750.644,
          "Actual Rows": 0,
          "Actual Loops": 1,
          "Inner Unique": true,
          "Hash Cond": "(c.transfer_id = t.id)",
          "Filter": "(((t.status = 'posted'::text) AND (COALESCE(c.entry_count, '0'::bigint) < 2)) OR (t.status = 'pending'::text) OR ((t.status = ANY ('{held,rejected}'::text[])) AND (COALESCE(c.entry_count, '0'::bigint) <> 0)))",
          "Rows Removed by Filter": 500000,
          "Shared Hit Blocks": 1311,
          "Shared Read Blocks": 11630,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 217,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 3255,
          "Temp Written Blocks": 3255,
          "Plans": [
            {
              "Node Type": "Subquery Scan",
              "Parent Relationship": "Outer",
              "Parallel Aware": false,
              "Async Capable": false,
              "Alias": "c",
              "Startup Cost": 0.42,
              "Total Cost": 41439.96,
              "Plan Rows": 522977,
              "Plan Width": 16,
              "Actual Startup Time": 0.089,
              "Actual Total Time": 217.872,
              "Actual Rows": 500000,
              "Actual Loops": 1,
              "Shared Hit Blocks": 1311,
              "Shared Read Blocks": 1425,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 217,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Plans": [
                {
                  "Node Type": "Aggregate",
                  "Strategy": "Sorted",
                  "Partial Mode": "Simple",
                  "Parent Relationship": "Subquery",
                  "Parallel Aware": false,
                  "Async Capable": false,
                  "Startup Cost": 0.42,
                  "Total Cost": 36210.19,
                  "Plan Rows": 522977,
                  "Plan Width": 16,
                  "Actual Startup Time": 0.086,
                  "Actual Total Time": 183.689,
                  "Actual Rows": 500000,
                  "Actual Loops": 1,
                  "Group Key": [
                    "ledger_entries.transfer_id"
                  ],
                  "Shared Hit Blocks": 1311,
                  "Shared Read Blocks": 1425,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 217,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Plans": [
                    {
                      "Node Type": "Index Only Scan",
                      "Parent Relationship": "Outer",
                      "Parallel Aware": false,
                      "Async Capable": false,
                      "Scan Direction": "Forward",
                      "Index Name": "ledger_entries_transfer",
                      "Relation Name": "ledger_entries",
                      "Alias": "ledger_entries",
                      "Startup Cost": 0.42,
                      "Total Cost": 25980.42,
                      "Plan Rows": 1000000,
                      "Plan Width": 8,
                      "Actual Startup Time": 0.037,
                      "Actual Total Time": 74.491,
                      "Actual Rows": 1000000,
                      "Actual Loops": 1,
                      "Heap Fetches": 0,
                      "Shared Hit Blocks": 1311,
                      "Shared Read Blocks": 1425,
                      "Shared Dirtied Blocks": 0,
                      "Shared Written Blocks": 217,
                      "Local Hit Blocks": 0,
                      "Local Read Blocks": 0,
                      "Local Dirtied Blocks": 0,
                      "Local Written Blocks": 0,
                      "Temp Read Blocks": 0,
                      "Temp Written Blocks": 0
                    }
                  ]
                }
              ]
            },
            {
              "Node Type": "Hash",
              "Parent Relationship": "Inner",
              "Parallel Aware": false,
              "Async Capable": false,
              "Startup Cost": 15205,
              "Total Cost": 15205,
              "Plan Rows": 500000,
              "Plan Width": 15,
              "Actual Startup Time": 270.389,
              "Actual Total Time": 270.39,
              "Actual Rows": 500000,
              "Actual Loops": 1,
              "Hash Buckets": 262144,
              "Original Hash Buckets": 262144,
              "Hash Batches": 4,
              "Original Hash Batches": 4,
              "Peak Memory Usage": 7782,
              "Shared Hit Blocks": 0,
              "Shared Read Blocks": 10205,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 0,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 1602,
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": false,
                  "Async Capable": false,
                  "Relation Name": "transfers",
                  "Alias": "t",
                  "Startup Cost": 0,
                  "Total Cost": 15205,
                  "Plan Rows": 500000,
                  "Plan Width": 15,
                  "Actual Startup Time": 137.712,
                  "Actual Total Time": 191.948,
                  "Actual Rows": 500000,
                  "Actual Loops": 1,
                  "Shared Hit Blocks": 0,
                  "Shared Read Blocks": 10205,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 0,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0
                }
              ]
            }
          ]
        },
        {
          "Node Type": "Gather",
          "Parent Relationship": "Member",
          "Parallel Aware": false,
          "Async Capable": false,
          "Startup Cost": 13683.92,
          "Total Cost": 28921.66,
          "Plan Rows": 1,
          "Plan Width": 192,
          "Actual Startup Time": 192.842,
          "Actual Total Time": 195.995,
          "Actual Rows": 0,
          "Actual Loops": 1,
          "Workers Planned": 2,
          "Workers Launched": 2,
          "Single Copy": false,
          "Shared Hit Blocks": 9468,
          "Shared Read Blocks": 1370,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 1164,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Hash Join",
              "Parent Relationship": "Outer",
              "Parallel Aware": true,
              "Async Capable": false,
              "Join Type": "Anti",
              "Startup Cost": 12683.92,
              "Total Cost": 27921.56,
              "Plan Rows": 1,
              "Plan Width": 192,
              "Actual Startup Time": 175.098,
              "Actual Total Time": 175.101,
              "Actual Rows": 0,
              "Actual Loops": 3,
              "Inner Unique": false,
              "Hash Cond": "(e.transfer_id = t_1.id)",
              "Shared Hit Blocks": 9468,
              "Shared Read Blocks": 1370,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 1164,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Workers": [],
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": true,
                  "Async Capable": false,
                  "Relation Name": "ledger_entries",
                  "Alias": "e",
                  "Startup Cost": 0,
                  "Total Cost": 13512.67,
                  "Plan Rows": 416667,
                  "Plan Width": 16,
                  "Actual Startup Time": 0.013,
                  "Actual Total Time": 22.495,
                  "Actual Rows": 333333,
                  "Actual Loops": 3,
                  "Shared Hit Blocks": 9346,
                  "Shared Read Blocks": 0,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 0,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": []
                },
                {
                  "Node Type": "Hash",
                  "Parent Relationship": "Inner",
                  "Parallel Aware": true,
                  "Async Capable": false,
                  "Startup Cost": 10079.76,
                  "Total Cost": 10079.76,
                  "Plan Rows": 208333,
                  "Plan Width": 8,
                  "Actual Startup Time": 71.739,
                  "Actual Total Time": 71.74,
                  "Actual Rows": 166667,
                  "Actual Loops": 3,
                  "Hash Buckets": 524288,
                  "Original Hash Buckets": 524288,
                  "Hash Batches": 1,
                  "Original Hash Batches": 1,
                  "Peak Memory Usage": 23680,
                  "Shared Hit Blocks": 7,
                  "Shared Read Blocks": 1365,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 1164,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": [],
                  "Plans": [
                    {
                      "Node Type": "Index Only Scan",
                      "Parent Relationship": "Outer",
                      "Parallel Aware": true,
                      "Async Capable": false,
                      "Scan Direction": "Forward",
                      "Index Name": "transfers_pkey",
                      "Relation Name": "transfers",
                      "Alias": "t_1",
                      "Startup Cost": 0.42,
                      "Total Cost": 10079.76,
                      "Plan Rows": 208333,
                      "Plan Width": 8,
                      "Actual Startup Time": 0.036,
                      "Actual Total Time": 22.842,
                      "Actual Rows": 166667,
                      "Actual Loops": 3,
                      "Heap Fetches": 0,
                      "Shared Hit Blocks": 7,
                      "Shared Read Blocks": 1365,
                      "Shared Dirtied Blocks": 0,
                      "Shared Written Blocks": 1164,
                      "Local Hit Blocks": 0,
                      "Local Read Blocks": 0,
                      "Local Dirtied Blocks": 0,
                      "Local Written Blocks": 0,
                      "Temp Read Blocks": 0,
                      "Temp Written Blocks": 0,
                      "Workers": []
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          "Node Type": "Gather",
          "Parent Relationship": "Member",
          "Parallel Aware": false,
          "Async Capable": false,
          "Startup Cost": 1498.68,
          "Total Cost": 16573.96,
          "Plan Rows": 1,
          "Plan Width": 192,
          "Actual Startup Time": 86.019,
          "Actual Total Time": 89.255,
          "Actual Rows": 0,
          "Actual Loops": 1,
          "Workers Planned": 2,
          "Workers Launched": 2,
          "Single Copy": false,
          "Shared Hit Blocks": 9467,
          "Shared Read Blocks": 78,
          "Shared Dirtied Blocks": 0,
          "Shared Written Blocks": 57,
          "Local Hit Blocks": 0,
          "Local Read Blocks": 0,
          "Local Dirtied Blocks": 0,
          "Local Written Blocks": 0,
          "Temp Read Blocks": 0,
          "Temp Written Blocks": 0,
          "Plans": [
            {
              "Node Type": "Hash Join",
              "Parent Relationship": "Outer",
              "Parallel Aware": true,
              "Async Capable": false,
              "Join Type": "Anti",
              "Startup Cost": 498.68,
              "Total Cost": 15573.86,
              "Plan Rows": 1,
              "Plan Width": 192,
              "Actual Startup Time": 68.126,
              "Actual Total Time": 68.129,
              "Actual Rows": 0,
              "Actual Loops": 3,
              "Inner Unique": false,
              "Hash Cond": "(e_1.account_id = a.id)",
              "Shared Hit Blocks": 9467,
              "Shared Read Blocks": 78,
              "Shared Dirtied Blocks": 0,
              "Shared Written Blocks": 57,
              "Local Hit Blocks": 0,
              "Local Read Blocks": 0,
              "Local Dirtied Blocks": 0,
              "Local Written Blocks": 0,
              "Temp Read Blocks": 0,
              "Temp Written Blocks": 0,
              "Workers": [],
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Parallel Aware": true,
                  "Async Capable": false,
                  "Relation Name": "ledger_entries",
                  "Alias": "e_1",
                  "Startup Cost": 0,
                  "Total Cost": 13512.67,
                  "Plan Rows": 416667,
                  "Plan Width": 16,
                  "Actual Startup Time": 0.011,
                  "Actual Total Time": 23.075,
                  "Actual Rows": 333333,
                  "Actual Loops": 3,
                  "Shared Hit Blocks": 9346,
                  "Shared Read Blocks": 0,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 0,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": []
                },
                {
                  "Node Type": "Hash",
                  "Parent Relationship": "Inner",
                  "Parallel Aware": true,
                  "Async Capable": false,
                  "Startup Cost": 425.13,
                  "Total Cost": 425.13,
                  "Plan Rows": 5884,
                  "Plan Width": 8,
                  "Actual Startup Time": 1.253,
                  "Actual Total Time": 1.254,
                  "Actual Rows": 3334,
                  "Actual Loops": 3,
                  "Hash Buckets": 16384,
                  "Original Hash Buckets": 16384,
                  "Hash Batches": 1,
                  "Original Hash Batches": 1,
                  "Peak Memory Usage": 544,
                  "Shared Hit Blocks": 1,
                  "Shared Read Blocks": 78,
                  "Shared Dirtied Blocks": 0,
                  "Shared Written Blocks": 57,
                  "Local Hit Blocks": 0,
                  "Local Read Blocks": 0,
                  "Local Dirtied Blocks": 0,
                  "Local Written Blocks": 0,
                  "Temp Read Blocks": 0,
                  "Temp Written Blocks": 0,
                  "Workers": [],
                  "Plans": [
                    {
                      "Node Type": "Index Only Scan",
                      "Parent Relationship": "Outer",
                      "Parallel Aware": true,
                      "Async Capable": false,
                      "Scan Direction": "Forward",
                      "Index Name": "accounts_owner_statement",
                      "Relation Name": "accounts",
                      "Alias": "a",
                      "Startup Cost": 0.29,
                      "Total Cost": 425.13,
                      "Plan Rows": 5884,
                      "Plan Width": 8,
                      "Actual Startup Time": 0.103,
                      "Actual Total Time": 1.906,
                      "Actual Rows": 10002,
                      "Actual Loops": 1,
                      "Heap Fetches": 0,
                      "Shared Hit Blocks": 1,
                      "Shared Read Blocks": 78,
                      "Shared Dirtied Blocks": 0,
                      "Shared Written Blocks": 57,
                      "Local Hit Blocks": 0,
                      "Local Read Blocks": 0,
                      "Local Dirtied Blocks": 0,
                      "Local Written Blocks": 0,
                      "Temp Read Blocks": 0,
                      "Temp Written Blocks": 0,
                      "Workers": []
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    "Planning": {
      "Shared Hit Blocks": 40,
      "Shared Read Blocks": 10,
      "Shared Dirtied Blocks": 1,
      "Shared Written Blocks": 0,
      "Local Hit Blocks": 0,
      "Local Read Blocks": 0,
      "Local Dirtied Blocks": 0,
      "Local Written Blocks": 0,
      "Temp Read Blocks": 0,
      "Temp Written Blocks": 0
    },
    "Planning Time": 0.522,
    "Triggers": [],
    "JIT": {
      "Functions": 67,
      "Options": {
        "Inlining": false,
        "Optimization": false,
        "Expressions": true,
        "Deforming": true
      },
      "Timing": {
        "Generation": {
          "Deform": 1.051,
          "Total": 3.293
        },
        "Inlining": 0,
        "Optimization": 2.272,
        "Emission": 157.846,
        "Total": 163.411
      }
    },
    "Execution Time": 2005.553
  }
]
```

</details>

## Reproduce

Set TEST_DATABASE_URL to a dedicated test/ci administrative database, then run:

```powershell
npm.cmd run benchmark:reconciliation
npm.cmd run docs:reconciliation-performance
```

The script creates a new isolated benchmark database, never truncates/reuses the supplied database and leaves the generated evidence/database available for inspection. EXPLAIN ANALYZE executes each query; [PostgreSQL documentation](https://www.postgresql.org/docs/17/using-explain.html) explains why costs are not wall-clock timings. Raw evidence: [reconciliation-benchmark.json](evidence/reconciliation-benchmark.json).
