# Phase 6 final verification

This is the Phase 6 verification record. The subsequent [final release audit](release-audit.md) records a new 184-test run, repository safety checks, read-only corruption associations and further recovery investigation.

Verified locally on 18 November 2026 (Australia/Sydney). This audits the supplied complete 14-endpoint contract, not an independently inspected PDF. A search of the repository/available attachment locations found no assignment PDF. The repository remains at `C:\Airtribe\digital-wallet-ledger-system`. No other Airtribe repository was modified, no forced move occurred, and no commit, push, PR, optional sharding or paid LLM dependency was introduced.

## Result and compliance recommendation

All **14 supplied mandatory endpoints** are implemented, authenticated/authorized, validated, documented in OpenAPI 0.6.0 and exercised against real PostgreSQL, including an actual fresh Docker stack. The final complete suite passed **184 tests across 16 files**, retaining the earlier 172 cases and all twenty stampedes. [submission-checklist.md](submission-checklist.md) is the full per-endpoint status/error/auth/validation/idempotency/test/OpenAPI matrix.

Strict final-assignment readiness is **not declared**: the authoritative PDF is unavailable and a rubric requiring exactly three raw reconciliation problems conflicts with the seven genuine findings from three known injected mutations. No false grouping was added. The implementation is complete for the supplied endpoint list, but final GitHub submission should await confirmation of those external compliance gates.

## Files created

- `src/repositories/account.repository.ts`, `src/services/account.service.ts`: provisioned registration, multiple zero-opening wallets, SQL-scoped balance and required ordered offset statement queries.
- `src/repositories/reversal.repository.ts`, `src/services/reversal.service.ts`: administrator-authorized complete inverse postings, original references, current-funds checks, effective-reversal uniqueness and exact replay.
- `src/controllers/completion.controller.ts`, `src/routes/completion.routes.ts`: the five missing mandatory endpoints.
- `src/infrastructure/database/bootstrap-admin.ts`: trusted administrative first-admin/system-account bootstrap with explicit confirmation and no automatic funded wallets.
- `scripts/setup-local.mjs`: fresh ignored environment generation with private random signing key; existing settings retained.
- `scripts/seed-demo.ts`: new separate deterministic demo database, all financial protections active, no reset/overwrite path.
- `scripts/verify-demo-seed.ts`: actual five-check reconciliation through the restricted worker login against the protected seed.
- `scripts/benchmark-offset.ts`: separate protected large-wallet fixture and actual OFFSET 0/100000 query plans.
- `scripts/verify-clean-room.ts`: independent Compose startup, private environment, trusted bootstrap and real HTTP coverage of all fourteen endpoints.
- `scripts/verify-demo.ts`: execution/assertion of the five-minute demo and isolated project stop.
- `compose.demo.yaml`: explicit optional API/worker retargeting overlay for the separate large seed; it does not recreate PostgreSQL or delete databases.
- `tests/completion.integration.test.ts`: twelve real PostgreSQL completion cases.
- `docs/submission-checklist.md`, `docs/demo-runbook.md`, `docs/architecture.md`, this report.
- `docs/evidence/demo-seed.json`, `statement-offset.json`, `clean-room.json`, `demo-run.json`.

Modified: `src/services/idempotent-operation.ts` passes the existing reserved request-row ID to new callbacks; `src/app.ts`/`server.ts` wire completion routes; `package.json` adds tooling commands; `.github/workflows/ci.yml` explicitly builds/migrates before the complete suite; README/OpenAPI/schema/reconciliation/payment notes and generated concurrency evidence reflect final scope. No dependency or lockfile version change was needed. All eight existing migrations and financial constraints remain unchanged.

## Executed commands and actual results

| Command/check | Actual outcome |
| --- | --- |
| Inspect current source, migrations, OpenAPI, README, integration tests, CI and Compose | Completed before implementation |
| `npm.cmd run typecheck` | Passed, strict source/tests/scripts checking |
| `npm.cmd run lint` | Passed, zero warnings after correcting initial script typing/logging issues |
| `npm.cmd run build` | Passed locally and in Docker |
| `npm.cmd test -- tests/completion.integration.test.ts` | Twelve new endpoint cases passed |
| `npm.cmd test` initial full Phase 6 run | 184 tests passed, 16 files, 60.74 seconds |
| `npm.cmd test` final post-recovery run | **184 tests passed, 16 files, zero failures/skips, 208.16 seconds** |
| `npm.cmd run seed:demo` | New `wallet_demo_20261118_89423234`; exact required counts; protected load completed in 110.795 seconds |
| `npm.cmd run verify:demo-seed` | Restricted worker completed all five checks with zero issues, including a repeat after PostgreSQL recovery |
| `npm.cmd run benchmark:offset` final batched loader | Separate dataset with 100102 entries on one user wallet; both actual plans returned fifty rows |
| `npm.cmd run verify:clean-room -- --keep-running` | Independent fresh PostgreSQL/API/worker/migration/provision stack; all fourteen endpoints passed real HTTP assertions |
| `npm.cmd run demo:verify` | Posted transfer, byte-identical retry, held funds/flag, zero-issue asynchronous reconciliation and SQL answer verified; only isolated demo services stopped |
| `docker compose config --quiet` | Passed |
| Clean-room `docker compose ... up --build -d --wait` | Fresh source image built; fresh role/migration initialization; API/PostgreSQL healthy and worker running with mock provider |
| Main `docker compose up -d --no-build --wait` | Updated main API/worker healthy/running; migration/provision exited 0; existing volume retained |
| Isolated setup-local smoke | Fresh private 64-hex signing key generated; second invocation preserved identical existing environment contents |
| OpenAPI parser/reference/contract checks | All fourteen operations and all nine UUID-authenticated POST declarations present; all local refs resolve |
| `npm.cmd run docs:concurrency` final run | Rendered only after a full successful twenty-run evidence series existed |
| Live main-stack checks | /health and /health/ready 200; new registration/wallet/reversal POST routes with valid keys but no token returned 401 |
| Main volume check | digital-wallet-ledger-system_postgres_data still has original 2026-11-17T06:56:44Z creation timestamp |

No remote GitHub Actions execution is claimed. YAML/reference checks are not represented as a separate full OpenAPI-validator product run. The clean-room check builds the current uncommitted source in a fresh isolated stack; it does not claim a Git clone/commit was performed.

## Registration, wallets and reversals

User creation is authenticated provisioner registration: the existing administrator owns the key before the new target user exists. The strict endpoint creates only normal users; role injection, anonymous/ordinary-user provisioning and duplicate email are tested. A trusted superuser CLI bootstraps the first administrator and zero-balance cash-in/out accounts explicitly; conflicting existing admin state is refused. No anonymous scope or publicly known signing key is invented.

Owners and administrators create multiple zero-opening INR wallets using existing accounts constraints. Balance/statement access is independently scoped in SQL, including admin access and inaccessible-wallet 404s. Statements require `ORDER BY created_at DESC, id DESC LIMIT ... OFFSET ...`; invalid/negative/fractional/oversized pagination and unknown keys are rejected. Tests cover tied timestamps, descending numeric IDs, empty statements, offset pages and exact money above Number.MAX_SAFE_INTEGER.

Reversals require an active administrator and a reason. The original sender alone cannot debit a recipient. All inverse-leg accounts lock in ascending numeric order, then the original parent locks and is reread. Only posted original payments qualify. Every original leg is inverted, every wallet debit rechecked, and a new reversal parent references the original. Original rows and cache bytes remain unchanged. Existing database inverse-leg/deferred/uniqueness guards are retained. Tests cover two/four-leg success, insufficient funds, unauthorized access, held parents, reversal-of-reversal, duplicate keys, different-key conflicts, six-way races, audit history and rollback after a real ledger insert.

## Protected deterministic seed

Actual random seed: **20261118**, using a deterministic Park–Miller recipient sequence. Fresh database identities, recipient graph, principal amounts and historical creation times are reproducible; load/audit completion timestamps naturally describe the current import run. There are exactly **1000 users including one administrator**, **2000 user wallets**, two system accounts, **100000 valid transfers** and **200000 entries**. First protected top-ups fund all wallets, followed by 98000 deterministic 100-paise payments. Historical outgoing rounds are twelve minutes apart. Every wallet starts at zero and has ample funds; all ledger projections, FK checks, audit triggers and deferred validation execute normally. No balance is directly overwritten and no session_replication_role/trigger bypass is used.

The script always creates a new separate wallet_demo database and rejects nonempty state; it has no reset/truncate/overwrite option. Therefore no destructive reset occurs without confirmation or otherwise. Repeated invocations produce separate databases rather than duplicate rows in an existing target. A final operational seed marker is committed with the load.

Observed counts/totals:

| Measure | Actual |
| --- | ---: |
| Users | 1000 |
| User wallets | 2000 |
| Transfers | 100000 |
| Ledger entries | 200000 |
| Negative user-wallet balances | 0 |
| Debit total, paise | 2009800000 |
| Credit total, paise | 2009800000 |
| Global / transfer / stored balance / overdraft / orphan findings | 0 / 0 / 0 / 0 / 0 |

The five-check verification used the existing restricted worker login and one normal reconciliation transaction. It passed again after database recovery, preserving counts and totals. [Actual seed evidence](evidence/demo-seed.json) contains the generated database name and report. This dataset is separate from the million-entry benchmark and from the small clean-room demo.

## Actual large-offset query experiment

The final protected statement fixture has **100102 entries on one user-owned wallet**, 100102 transfers including funding, and 200204 total entries. It uses the real migrated schema, normal two-entry postings and normal projected balances. Loading commits bounded 500-transfer transactions with all constraints enforced; no immutability/FK/projection bypass is used. VACUUM ANALYZE ran before measurement. The actual owner-scoped application query and all bind parameters are saved in [statement-offset.json](evidence/statement-offset.json).

| Query | Returned rows | Actual execution ms | Observed work |
| --- | ---: | ---: | --- |
| LIMIT 50 OFFSET 0 | 50 | 0.253 | ledger_entries_statement index scan of fifty entries, nested parent lookups |
| LIMIT 50 OFFSET 100000 | 50 | 146.452 | 100050 rows processed before limit, parallel scans/hash join, gather merge and external sort |

At offset 100000, the plan actually used parallel sequential scans of entries/transfers, a hash join, disk-backed sorts and a gather merge rather than blindly forcing the existing ordering index. It read 810/wrote 812 temporary blocks. The final limit outputs fifty after discarding the preceding hundred thousand. The index remains appropriate for selective early pages, but large OFFSET is not a seek and can make a broad scan/sort cheaper than many index/parent lookups. A future keyset/cursor option could seek from a (created_at,id) boundary, but it was not substituted for the required offset endpoint. These are local shared-host observations, not a production SLA. Full JSON plans retain actual row counts, loops, buffers, estimates and timing.

## Fresh-start and real demo evidence

The isolated project `wallet-clean-37b5f50f` used ports 61846/61847 and its own fresh PostgreSQL volume, separate from the existing project. A generated ignored .env.cleanroom file held random local secrets; no secret values appear in artifacts. Compose built the source, initialized all eight migrations, provisioned restricted logins, bootstrapped a provisioner through the admin CLI, started the compiled API/worker, and passed health checks. No real model key is needed.

Real HTTP exercised registration, wallets, balance, empty/paged statement, top-up, transfer, exact retry, withdrawal, full reversal, transfer detail/history, held payment/risk queue/decision, durable reconciliation/report polling and natural-language Q&A. Actual statuses and payloads are in [clean-room.json](evidence/clean-room.json). The main project and its original volume were untouched by that isolated startup. Its API/worker/PostgreSQL later stopped with exit code 0; its volume/private ignored configuration were retained.

The separately executed five-point demo then posted transfer 6 for 100 paise with ledger rows 9/10, replayed identical bytes, held transfer 7 for 2001 paise with source balance unchanged at 999800, retrieved amount-spike evidence, completed a zero-issue reconciliation, and answered gross sent-to-Bob = 1100 paise with supporting transfer IDs 2/6. It used the actual HTTP API and offline interpreter, not mocked financial answers. [demo-run.json](evidence/demo-run.json) and [demo-runbook.md](demo-runbook.md) preserve the proof and reproducible commands.

## Failures, investigation and recovery

Initial tooling checks caught an optional PostgreSQL notice message typing issue and missing explicit console import for a Node .mjs script. Both were corrected; final typecheck/lint/build passed. The first seed attempt hit PL/pgSQL name ambiguity between loop variable n and a generate_series alias; its transaction rolled back. The alias was qualified and a new separate database seeded successfully. No failed partial seed was published or reused.

The initial statement loader put over 100000 updates to two wallet rows in one transaction. It progressed very slowly; its exact isolated backend was cancelled using a database-name/PID guard and its transaction rolled back. Bounded protected 500-transfer batches completed the separate benchmark, preserving all guards. No production query or existing financial history was cancelled or modified.

A later full-suite attempt during the local database workload/recovery episode failed: 22 failed, 63 passed and 99 skipped after database setup/connection loss. The stampede series stopped at run 15, so the evidence renderer correctly refused to publish an incomplete twenty-run result. PostgreSQL logged one backend exiting with code 2, terminated other sessions and performed native recovery; the container itself remained running with OOMKilled=false. A complete underlying crash cause was not established and is not attributed speculatively. No volume reset, timeout relaxation or weakened test assertion was used.

After recovery and completion of bulk work, the seed was rechecked through the worker with zero issues, the main stack was updated, and the final full suite passed **184/184**, including all twenty stampedes and the original 172 regressions. Final generated concurrency evidence is from that successful complete run. Historical failed attempts remain recorded here; they are not represented as passing results.

## CI and remaining gates

GitHub Actions provisions fresh PostgreSQL 17, installs the lockfile, typechecks/lints, builds, migrates, runs the complete suite including stampedes/idempotency/reconciliation/fraud/injection/completion, renders valid concurrency evidence, validates Compose and builds the image. The order was audited and the equivalent local checks executed. Remote CI was not run because no commit/push/PR was requested or performed.

Correction from the final release audit: issue_count=3 is not a verified criterion of the supplied Milestone 4 instructions, which explicitly distinguish underlying problems from raw violations. Three known injected mutations create seven genuine raw findings under the mandatory queries; a PDF/rubric demanding exactly three persisted rows remains an unconfirmed interpretation. Root-cause grouping cannot be inferred uniquely from a snapshot, so no fake incident count was added. The controlled mutation manifest establishes three injected causes only for that test. Authoritative rubric/PDF clarification is still required before unconditional full-assignment compliance can be declared. The offline mock, lack of paid provider and absence of optional sharding are explicit allowed scope choices, not hidden completed integrations.

Recommendation: **not ready for final GitHub assignment submission pending PDF/rubric clarification**, despite the supplied fourteen-endpoint API contract and local verification being complete. Stop after Phase 6; no automatic publication is performed.
