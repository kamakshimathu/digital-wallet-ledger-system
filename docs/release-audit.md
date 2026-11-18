# Final release audit

Audited on **2026-11-18, Australia/Sydney**. Scope: requirements traceability, corruption evidence, PostgreSQL recovery, repository safety and a new complete verification run. No features, financial constraints, runtime configuration, migrations or dependencies changed. No commit, push, PR, other-repository modification or volume deletion was performed.

The Airtribe Assignment 2 PDF was inaccessible. This audit uses the supplied milestone instructions and the existing implementation/evidence; it does **not** independently verify the PDF. Historical measurements are identified separately from checks rerun for this audit.

## Requirement → code → test → evidence

All paths below are relative to this document. A passing test establishes the particular behavior it asserts, not an unconditional production reliability guarantee.

| Requirement | Implementation | Automated verification | Documentation / actual evidence | Audit conclusion |
| --- | --- | --- | --- | --- |
| PostgreSQL 15+ | [Compose](../compose.yaml) and [CI](../.github/workflows/ci.yml) select PostgreSQL 17; [pg pool](../src/infrastructure/database/pool.ts) | [database](../tests/database.integration.test.ts), [migrations](../tests/migrations.integration.test.ts) | [benchmark metadata](evidence/reconciliation-benchmark.json) records 17.12 | Meets 15+ using 17. Compatibility with 15/16 is not claimed; reconciliation uses PostgreSQL 17 transaction_timeout. |
| BIGINT paise, no floating-point money | [core schema](../migrations/0003_core_schema.sql), [transfer domain](../src/domain/transfer.ts), pg's string conversion | [schema](../tests/schema.integration.test.ts), [transfers](../tests/transfers.integration.test.ts), [completion](../tests/completion.integration.test.ts): above-JS-safe-integer and overflow cases | [schema](schema.md) | Exact integer money retained. SQL aggregate NUMERIC is exact; outward amounts are strings. |
| Immutable double-entry ledger and nonnegative wallets | [financial integrity](../migrations/0004_financial_integrity.sql), [runtime grants](../migrations/0006_runtime_roles.sql) | Schema tests reject UPDATE/DELETE/TRUNCATE, unbalanced/single/wrong-endpoint entries, overdrafts and invalid full reversals | [schema constraints and ER diagram](schema.md) | Positive amounts plus explicit directions; deferred balance/lifecycle checks and projected balances. |
| Atomic, concurrency-safe transfers | [transfer service](../src/services/transfer.service.ts), [repository](../src/repositories/transfer.repository.ts), explicit client transaction and ascending numeric account locks | Transfers tests: opposite directions, rollback, funds, lock order; [stampedes](../tests/stampede.integration.test.ts) | [concurrency](concurrency.md), [stampede evidence](evidence/stampede.json) | Fixed-account posting invariants verified; no general predicate-isolation guarantee implied. |
| Idempotent POSTs | [payment service](../src/services/payment.service.ts), [shared operation](../src/services/idempotent-operation.ts), unique caller/key and immutable saved bytes | [payments](../tests/payments.integration.test.ts), completion, reconciliation and [milestone-five](../tests/milestone-five.integration.test.ts) tests cover replay, conflict, races and unknown COMMIT | [payments contract](payments.md), [14-endpoint matrix](submission-checklist.md) | All nine required POST operations use UUID keys and saved-response replay. |
| Nightly reconciliation and job lock | [worker](../src/worker.ts), [scheduler](../src/infrastructure/reconciliation-scheduler.ts), [service](../src/services/reconciliation.service.ts), [five SQL checks](../src/repositories/reconciliation.queries.ts), [migration 0007](../migrations/0007_reconciliation_execution.sql) | [scheduler](../tests/reconciliation-scheduler.test.ts), [reconciliation](../tests/reconciliation.integration.test.ts): RR snapshot, NOWAIT, durable admission/report, failure and restart behavior | [reconciliation](reconciliation.md), [worker evidence](evidence/reconciliation-worker.json) | Configurable nightly UTC schedule; independently executable worker. |
| Three fraud rules, held transfers and administrative review | [fraud evaluator](../src/services/fraud.service.ts), [SQL history](../src/repositories/fraud.repository.ts), [risk decisions](../src/services/risk.service.ts), [0008](../migrations/0008_fraud_and_explanations.sql) | Milestone-five tests: boundaries, six concurrent requests, simultaneous matches, release/reject races and failed releases | [fraud policy](fraud-detection.md) | Velocity, amount spike and new-payee-large enabled; rule decisions are SQL/integer logic. |
| LLM risk explanations and statement Q&A | [provider and strict schemas](../src/infrastructure/llm.ts), [explanations](../src/services/risk-explanation.service.ts), [statement service](../src/services/statement.service.ts), [fixed SQL](../src/repositories/statement.repository.ts) | [LLM tests](../tests/llm.test.ts), milestone-five tests: bounded provider, two sentences/enum, ten SQL examples, identity isolation | [LLM boundary](llm-statement-qa.md), [actual statement samples](evidence/statement-samples.json) | Deterministic offline substitute is explicit. Supplied Milestone 5 requires a mock and makes a real adapter optional. No live model integration is claimed. |
| Fourteen minimum API endpoints | [production wiring](../src/server.ts), [routes](../src/routes/), controllers/services/repositories | Payments, completion, reconciliation and milestone-five integration tests | [complete per-endpoint matrix](submission-checklist.md), [OpenAPI](openapi.yaml), [clean-room HTTP](evidence/clean-room.json) | All fourteen implemented; two additional operational health paths. |
| Versioned migrations and Docker Compose | [migration runner](../src/infrastructure/database/migrations.ts), [eight SQL migrations](../migrations/), [Dockerfile](../Dockerfile), [Compose](../compose.yaml) | Fresh migration, upgrade, checksum, concurrent runner and rollback tests | [fresh-start evidence](evidence/clean-room.json), [runbook](demo-runbook.md) | Fresh startup previously executed; existing stack restart and Compose validation passed again now. |
| 1,000 users / 2,000 wallets / 100,000 valid transfers | [protected seed](../scripts/seed-demo.ts), [worker verifier](../scripts/verify-demo-seed.ts) | Seed self-checks plus restricted-worker full reconciliation | [actual seed counts](evidence/demo-seed.json) | 1,000 users, 2,000 user wallets, 100,000 transfers, 200,000 entries, zero overdrafts/findings. Historical completed seed, not rerun during audit. |
| SQL isolation evidence | [two-session experiments](../tests/support/isolation-experiments.ts) | [isolation tests](../tests/isolation.integration.test.ts): RC, RR, joined RR, serializable write skew, isolated unsafe control | [isolation transcripts](isolation.md), [JSON evidence](evidence/) | Executed again by the full suite; real session barriers and observed SQLSTATEs. |
| Twenty-run stampede acceptance | [stampede test](../tests/stampede.integration.test.ts), [evidence renderer](../scripts/render-concurrency-evidence.mjs) | 100 submitted requests per run, 20 backend sessions; exactly 50 posted / 50 insufficient, zero unexpected errors, zero ending balance | [fresh twenty-run artifact](evidence/stampede.json) | 20/20 passed in this audit. This acceptance test intentionally exercises the posting adapter; production fraud behavior has separate concurrent tests. |
| Corruption acceptance test | [guarded isolated administrative harness](../tests/support/reconciliation-fixtures.ts), unchanged five checks | Reconciliation test injects exactly three mutations in 10,000 transfers and asserts seven raw findings | [latest test artifact](evidence/reconciliation-corruption.json), [read-only retained-database joins](evidence/release-audit.json) | Three known injected causes explain seven findings in the controlled fixture. See the precise interpretation below. |
| 1,000,000-entry query-plan benchmark | [benchmark runner](../scripts/benchmark-reconciliation.ts), [plan renderer](../scripts/render-reconciliation-performance.mjs) | Benchmark validates fixture and runs actual EXPLAIN ANALYZE BUFFERS for all five queries | [plans and methodology](reconciliation-performance.md), [raw JSON](evidence/reconciliation-benchmark.json) | Actual million-entry historical benchmark; isolated bulk fixture uses explicitly documented test-only trigger suppression. It is not a protected write-throughput benchmark. |
| Large-offset statement evidence | [owner-scoped query](../src/repositories/account.repository.ts), [protected loader/benchmark](../scripts/benchmark-offset.ts) | Completion pagination/tie/ownership tests; actual offset 100000 experiment | [raw plans](evidence/statement-offset.json), [interpretation](final-verification.md) | Actual 50-row pages: offset 0 = 0.253 ms; offset 100000 = 146.452 ms. Historical local observations, not an SLA. |
| Prompt-injection tests | Strict model schemas and caller-bound fixed statement SQL; explanations have no financial authority | Milestone-five malicious-note/model-scope/cross-user cases; LLM executable-SQL rejection and bounds | [trust-boundary documentation](llm-statement-qa.md) | Executed in fresh full suite; no model-generated SQL or unrestricted scope. |
| README, schema, ER diagram, five-minute demo | [README](../README.md), [schema with Mermaid ER](schema.md), [architecture](architecture.md), [demo runbook](demo-runbook.md) | Demo verifier and clean-room script assert real HTTP behavior | [executed five-point demo](evidence/demo-run.json), [final verification](final-verification.md) | Reproducible commands and expected results present; old private demo environment is intentionally not publishable. |

## Three corruptions versus seven findings

### What the supplied instructions actually say

The supplied Milestone 4 request says: “The assignment expects exactly three underlying injected problems to be reported.” It then explicitly distinguishes raw check failures, affected entities/underlying incidents and persisted issue-count semantics, and says not to suppress legitimate failures to make the count three.

Therefore **issue_count=3 is not a verified requirement of the supplied instructions**. Earlier documentation described a literal-three interpretation too strongly. The PDF is unavailable, so the instructor's exact PDF/rubric meaning is still unverified. Current implementation meets the supplied requirement to preserve and distinguish findings; it must not be represented as passing a hypothetical assertion requiring exactly three persisted raw rows.

### Database evidence, not just the injection manifest

Read-only queries inspected retained database wallet_m4_test_092ae96b2f7e4fbcbffcb5aff41d4994, report 1, and joined parent facts, remaining entries and account reconstructions. The complete SQL and results are in [release-audit.json](evidence/release-audit.json); this evidence is separate from the latest test-generated fixture. All amounts below are paise.

| Known mutation | Actual relational evidence | Associated retained report findings |
| --- | --- | --- |
| Debit 100 → 101 on transfer 1 | Parent amount 100, source 1, destination 2; debit entry 1 = 101 and credit entry 10001 = 100. Account 1 stored -1000000 versus reconstructed -1000001, residual +1. | Transfer imbalance (issue 3), account 1 mismatch (issue 5), contribution +1 to shared global imbalance (issue 1). |
| Delete transfer 2's credit | Parent source 1, destination 2, amount 100 remains posted; only debit entry 2 = 100 remains. Account 2 has 9999 credit entries and stored 1000000 versus reconstructed 999900, residual +100. | Transfer imbalance (issue 2), missing-required-entries lifecycle (issue 7), account 2 mismatch (issue 4), contribution +100 to shared global imbalance (issue 1). |
| Spare account stored 0 → 7 | Account 3 has no ledger entries, reconstructed zero and stored 7. | Account 3 mismatch (issue 6); no contribution to global ledger totals. |

Only transfers 1 and 2 fail per-transfer balance/cardinality checks. Global debit 1000001 minus credit 999900 = **101 = 1 + 100**. Account residuals are exactly 1, 100 and 7. Thus all seven legitimate findings are accounted for by the three known injections, with the global finding shared by the first two. It is not a fourth independent incident. The persisted counts remain global 1, transfer 2, stored-balance 3, overdraft 0, lifecycle/orphan 1: **seven**.

This is a reliable **fixture-specific association conditioned on the known clean construction and injection manifest**. It does not uniquely prove historical causation from an arbitrary final snapshot: the same residual can result from editing another entry or the stored balance, and an absent row needs a baseline/audit history to prove deletion. Transfers 1 and 2 also share accounts 1/2; grouping connected accounts would incorrectly merge two separate injections. General transfers support more than two legs, so inventing a missing leg solely from endpoints is not generally sound. No production grouping algorithm, suppressed finding or renamed count was introduced.

For instructor clarification, supply the original PDF/rubric clause, the three-operation manifest, the parent/entry/account query outputs, all seven issue rows and check-count semantics. Ask whether acceptance means **three known injected incidents with all seven supporting findings**, or exactly three persisted issue records with a specified causal/grouping model. The latter would need a clarified reporting contract and reliable provenance, not altered financial checks.

## PostgreSQL recovery investigation

Retained Docker logs confirm the following Sydney-local chronology on **2026-11-18** (the artifact preserves original UTC log timestamps):

| Sydney time | Observed fact |
| --- | --- |
| 02:19:39 AEDT | Backend PID 54550 exited with code 2; postmaster terminated other active server processes. |
| 02:19:40 | All server processes terminated; postmaster reinitialized. New connections received recovery-mode failures. |
| 02:20:17–02:20:32 | WAL redo ran and completed. |
| 02:21:41 | Recovery checkpoint finished; server accepted connections again. |

The recovery checkpoint wrote 14367 buffers, reported 15989 synced files, 13.897 seconds writing and 53.723 seconds syncing, total 68.058 seconds. This demonstrates costly recovery I/O; it does **not** identify what caused the first backend exit. There is no PID-54550-specific preceding cause message in the inspected interval, nor a retained connection-to-workload mapping for that PID. Connection/disconnection logging is off and the prefix records time/PID rather than database/application.

Inspected configuration and concurrency:

- PostgreSQL max_connections=100, superuser_reserved_connections=3, reserved_connections=0. Before this audit's full tests the snapshot had three client sessions: two idle and the inspecting query. That is current evidence, not a historical peak.
- Test files run serially (fileParallelism=false). Stampedes submit 100 concurrent promises through an API pool of 20; the fixture admin pool caps at 4 and worker pool at 2. The monitor uses the admin pool. Production API and worker each have a default maximum of 10; the worker does not explicitly override it in Compose. Other clients, isolated fixtures and administrative bulk tasks also consume cluster resources. These are pool ceilings, not observed simultaneous connection totals at the crash.
- The shared pool sets 5-second connection acquisition, 10-second statement and 30-second idle-client timeouts. PostgreSQL defaults show zero statement/lock/idle-in-transaction timeout; the application overrides statement timeout per connection. Reconciliation explicitly uses 120-second statement and transaction budgets. Default Vitest cases have 15 seconds, stampede acceptance 180 seconds, barriers 10 seconds. No timeout was relaxed for this audit.
- Docker inspection shows no explicit per-container memory/CPU/PID limit, 64 MiB shared memory, no restart policy, and unrotated json-file logging. Docker currently reports about 10.7 GiB engine memory and eight CPUs. PostgreSQL shared_buffers=128 MiB, work_mem=4 MiB, max_parallel_workers_per_gather=2, max_parallel_workers=8. These are current settings, not historical resource telemetry.
- OOMKilled=false is the container metadata observation. It does not prove no individual process ever faced memory pressure. Inspected incident messages do not establish OOM, connection-slot exhaustion, disk exhaustion, a signal, software defect or a host restart as the cause of PID 54550's exit.
- A later full test attempt suffered connection/setup failures during recovery (22 failed, 63 passed, 99 skipped); subsequent Phase 6 and this audit's complete runs passed. Passing later runs demonstrate recoverability and current behavior, **not that the originating fault is fixed**.
- At this audit's start all three long-running containers were stopped with exit 255 and FinishedAt 2026-11-18T08:41:10Z (19:41:10 Sydney). That is a separate later event; available metadata does not explain it. Restarting the existing stack succeeded. Do not conflate it with the earlier individual backend exit.

Conclusion: the immediate trigger of the observed recovery is established (unexpected backend exit); the underlying cause is **unresolved**. Shared-host workload/I/O pressure is a hypothesis, not a finding. Resolving it needs Docker Desktop/VM/host event logs, kernel OOM or crash records, per-process memory and disk telemetry, full preceding server logs and a database/application/PID workload timeline during a controlled reproduction. Those historical sources were not available in the retained repository/container evidence inspected. No unnecessary configuration change, resource increase, timeout increase or weakened test was applied. Retained fixture databases/roles and unbounded Docker logs merit future housekeeping/capacity review; nothing was deleted here.

## Repository safety and commit scope

Git inspection used a temporary global safe.directory entry for **this exact repository only**, restored/removed afterward. Normal Git commands reject the execution account's ownership mismatch; a command-line -c exception did not resolve it in this environment. Use the owning account or an explicitly trusted exact-path safe-directory setting before the first commit; do not use a wildcard trust setting. No permanent Git configuration or ownership was changed.

Before adding this audit there were **136 candidate files, 1102150 bytes total**, all untracked; no staged/tracked files, HEAD commit or remote existed. Largest file: package-lock.json, 150654 bytes; largest evidence JSON: reconciliation-benchmark.json, 59823 bytes. Generated database rows remain in Docker databases, not in the repository. Published evidence is compact synthetic-fixture metadata/plans/results, not database dumps.

The candidate scan checked private-key headers, GitHub/OpenAI/AWS token forms and signed JWT forms, and compared nontrivial private environment secret values against candidate text without printing values. It found **no matches**. No dumps, archives, key files or logs were present among repository candidates. This is a scoped local scan, not a guarantee against every possible secret format.

| Should be committed | Must remain excluded |
| --- | --- |
| src/, all eight migrations/, all tests/ including guarded support harnesses, scripts/ | .env and .env.cleanroom-* including generated signing/database secrets |
| package.json and package-lock.json, TypeScript/ESLint/Vitest configs | node_modules/, dist/, coverage/ |
| Dockerfile, compose.yaml, optional compose.demo.yaml, .dockerignore | *.log, editor/OS artifacts, .git internals |
| README, docs including ER/schema/OpenAPI/runbook/audit and compact synthetic evidence | Any future database dumps, volume exports, production data or large generated datasets; none currently exist in candidates |
| .github/workflows/ci.yml, .gitignore, .env.example | Bearer tokens, real credentials or real LLM keys; never paste these into evidence |

.gitignore ignores .env and .env.* while permitting .env.example; Git check-ignore confirmed both actual private env files plus node_modules/dist are excluded. An additional non-mutating check covers nonexistent representative coverage/log/env paths. .dockerignore similarly excludes private env files, .git, dependencies, build/coverage and logs. Dockerfile additionally uses explicit COPY instructions for package manifests, source/config, compiled output and migrations, so documentation/test evidence is not packaged into the runtime image. No financial dumps or fixture databases are included in the build context as files. Future dump/archive names are **not broadly covered** by the present ignore rules; the audited candidate list is safe, and future additions still require review.

.env.example contains clearly identified local-only placeholder passwords, a blank AUTH_TOKEN_SECRET and mock-provider configuration. CI uses explicit throwaway service passwords; no real credential was identified. Scripts generate private random secrets without writing tokens to public artifacts. The clean-room evidence names its ignored env file but does not contain its contents; another developer must generate their own fresh fixture using the documented script.

## Actual final verification

| Executed for this audit | Actual result |
| --- | --- |
| npm.cmd run typecheck | Passed, exit 0 |
| npm.cmd run lint | Passed, exit 0, zero-warning policy |
| npm.cmd run build | Passed, exit 0 |
| npm.cmd test with dedicated wallet_m2_test_20261117 TEST_DATABASE_URL | **184 passed, 16 files, zero failures/skips; 65.10 seconds** |
| npm.cmd run docs:concurrency | Passed; refreshed transcripts and twenty-run evidence |
| Independent twenty-run JSON assertions | Passed: every run 50 posted, 50 insufficient, zero unexpected errors |
| docker compose config --quiet | Passed, exit 0 |
| docker compose up -d --wait | Existing-volume restart passed; migrations/provisioning exit 0; API/PostgreSQL healthy, worker running |
| Read-only retained corruption SQL | Passed; all three associations and seven issues preserved in audit artifact |
| Git candidate/ignore/size/secret scan | Passed within stated scope; no index mutation |

The fresh full suite includes schema, real migrations, funds/concurrency, HTTP/idempotency/reversals, scheduling/reconciliation/corruption, fraud/review, offline explanation/Q&A and prompt-injection tests. Existing financial constraints and assertions were unchanged. It refreshed the existing synthetic test evidence files, so the first commit should include those refreshed artifacts and their generated documents together.

CI config selects Node 22/PostgreSQL 17, npm ci, typecheck, lint, build, migrations, full tests, concurrency evidence validation, Compose validation and image build. It was inspected, but **GitHub Actions was not run remotely**. This audit did not rerun the large seed, million-entry benchmark, isolated clean-room creation or five-point demo; their prior executed artifacts were inspected and remain valid historical evidence, rather than newly claimed runs. No Docker build was needed after documentation-only audit changes.

Two inspection/tooling attempts failed without changing financial data: initial sandbox launch failed; a corruption-evidence exporter initially tried to parse a single line of multiline PostgreSQL JSON. The exporter was corrected to parse the complete output and succeeded. Normal Git ownership checks failed until the scoped temporary configuration was used. These are not application-test failures.

## Release recommendation

**First commit:** candidate contents are suitable for a reviewed first commit once the local Git ownership/trust prerequisite is resolved. Include source, lockfile, migrations, tests, scripts, CI and documentation/evidence; keep private env files and generated dependencies/build output excluded. No commit was performed.

**GitHub assignment publication:** the supplied requirements have local implementation/test evidence, including a fixture-specific explanation of all three corruptions. Unconditional PDF-level compliance remains unverified until the authoritative PDF/rubric is available or the instructor confirms the reporting interpretation. The literal-three raw-count criterion is a conditional interpretation, not an established failure of the supplied Milestone 4 instructions. Obtain clarification before labeling the submission fully verified. Disclose the unresolved backend-exit investigation; do not describe it as fixed or claim production reliability based only on later passing tests. No additional code feature is proposed by this audit.
