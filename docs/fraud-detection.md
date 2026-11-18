# Configurable fraud detection and review

The supplied Milestone 5 requirements are the authority available here; the assignment PDF remains unavailable. Rules use SQL and exact integer arithmetic. Models never decide whether a rule fires or whether money moves.

## Configuration and schema

Migration 0008 extends the existing rule/flag tables without changing ledger, balance or transfer invariants. System-managed configuration can have a null creator, avoiding a fabricated administrator account. It seeds three enabled version-1 definitions:

| Code | Definition | Action |
| --- | --- | --- |
| velocity | threshold_count=5, window_second=600 | HOLD |
| amount_spike | threshold_multiplier=5, window_second=2592000 | HOLD |
| new_payee_large | threshold_paise=1000000 | FLAG_AND_ALLOW |

Definitions are immutable, including the new multiplier. Disable an old version, insert a replacement with a greater version, then enable it in one administrative transaction. The unique enabled-code index prevents two active revisions. Reserved codes have database checks tying their types/actions to the mandatory policy. Runtime API column grants require insertion initially disabled, followed by an explicit enabled update. Thresholds are database values, not service constants. No rule-management HTTP endpoint or automatic administrator seed is introduced.

Flag evidence, rule reference, evaluation number and action remain immutable. New columns hold explanation text/label/status/attempt count/error code/completion time. Only the worker may update those columns; completed explanations are immutable too. The original flag deletion/truncation protections remain. New indexes support posted history and explanation backlog selection. Existing monetary columns remain BIGINT integer paise.

## Rule semantics

Evaluation runs only for a user-wallet source, after account locks, current eligibility and funds checks. Cash-in system-source top-ups do not count as a sending wallet. Wallet payments and withdrawals are outgoing history. Evaluate all active mandatory definitions once, collect every matching rule, and let any HOLD dominate FLAG_AND_ALLOW. Database rule ID/version, observed counts/sums, thresholds and evaluation time are saved as evidence.

The reference time is PostgreSQL clock_timestamp captured **after** all affected account locks. History windows include the lower boundary and exclude the reference instant: `[reference - window, reference)`. The current request contributes one to velocity, but is excluded from the prior average/payee history because its parent is not inserted until evaluation finishes. User-supplied timestamps are not accepted.

- **Velocity:** prior admitted payment requests with posted, held or rejected status plus the current request must exceed five within ten minutes. Held attempts count even though they move no money; later rejection does not erase an attempt. Replays do not add attempts. Reversals are excluded by kind.
- **Amount spike:** use only posted outgoing payments in the preceding 30×24 hours. Held/rejected requests are excluded. With zero qualifying history, the rule does not fire. Avoid floating averages: `current_paise × sample_count > multiplier × sum_paise`, calculated with BigInt from exact PostgreSQL count/SUM decimal strings. Equality at exactly five times is allowed.
- **New payee:** strictly greater than 1,000,000 paise, and no prior posted payment from this sending wallet to that recipient user across any of their wallets. A held/rejected attempt does not establish a successful payee. Exactly 1,000,000 does not fire. System destinations have no person owner and are excluded. A transfer to another wallet owned by the sender follows the same recipient-identity rule; it is not granted a special exemption.

Insufficient-funds or otherwise invalid payments fail their existing checks rather than creating an unaffordable held request. A HOLD reserves no funds. Fraud rules are not rerun on an explicit administrator release; release is a reviewed override of the original evidence, with current funds/eligibility rechecked.

## Queries and indexes

Exact parameterized query strings are in src/repositories/fraud.repository.ts:

```sql
-- Velocity: parameters source, reference timestamp, configured seconds.
SELECT count(*) FROM transfers
WHERE source_account_id=$1 AND kind='payment'
  AND status IN ('posted','held','rejected')
  AND created_at >= $2::timestamptz-make_interval(secs=>$3::integer)
  AND created_at < $2;

-- Average: obtain an exact numerator and denominator.
SELECT count(*),coalesce(sum(amount_paise),0) FROM transfers
WHERE source_account_id=$1 AND status='posted' AND kind='payment'
  AND created_at >= $2::timestamptz-make_interval(secs=>$3::integer)
  AND created_at < $2;

-- Recipient identity spans their wallets; both values remain bind parameters.
SELECT EXISTS(SELECT 1 FROM transfers
WHERE source_account_id=$1 AND status='posted' AND kind='payment'
  AND destination_account_id IN (SELECT id FROM accounts WHERE owner_user_id=$2));
```

Velocity uses the existing transfers_source_history(source_account_id,created_at DESC,id DESC) to select one wallet's time window, then filters status/kind. The new transfers_posted_average(source_account_id,created_at) INCLUDE(amount_paise), partial on posted payments, supports exact range aggregation with possible index-only access after vacuum. The new transfers_posted_payee(source_account_id,destination_account_id), also partial on posted payments, supports recipient existence; accounts_owner_statement resolves the recipient's wallets. These add index/WAL/cache costs per posted payment/status transition, so they are targeted rather than duplicating every filter combination. Planner choices for the actual small benchmark are recorded separately; an available index is not a claim that every dataset uses it.

## Transactions and concurrency

Production server wiring always supplies createFraudEvaluator to the payment component. There is no production configuration switch that bypasses it. The existing internal posting-only adapter remains for controlled fixtures, earlier isolation/stampede experiments and baseline latency measurement; it is not exposed as an HTTP endpoint. Earlier component tests preserve their posting-only policy injection, while new HTTP tests wire the same mandatory fraud evaluator as the real server.

The existing request advisory lock, unique user/key, saved BYTEA response and one financial transaction remain unchanged. The posting operation locks all accounts in ascending numeric ID order before account-FK inserts. Competing requests from one wallet serialize; READ COMMITTED history queries after those locks see earlier committed attempts. The six-concurrent-request test produces five postings and one hold, rather than six writers observing the same old count. Rule definitions are selected together, and immutable revisions preserve the evaluated policy even if an operator activates a new version concurrently.

For a hold, insert the pending parent, every matching flag and the held transition, then save a 202 receipt and commit. No ledger entries or balance deltas occur. Audit history is create -> hold. FLAG_AND_ALLOW saves a flag but posts normal balanced entries and returns 201. A replay always returns the original response, including held 202 after later release or rejection.

## Administrative API and state machine

GET /admin/risk/queue requires an active administrator. It returns held parents, current source balance, endpoint IDs, description, immutable rule evidence and any advisory explanations. Cursor pagination uses after (BIGINT decimal, default 0) and limit (1–100, default 50). Current displayed funds are informational; release checks them again under locks.

POST /admin/risk/{transfer_id}/decision requires an active administrator, a UUID Idempotency-Key, no query parameters and JSON `{ "action": "release", "reason": "Verified with the sender" }`. approve is a documented alias of release; reject is also supported. The supplied body participates in hashing, so changing release to approve with the same key is still a changed request.

```mermaid
stateDiagram-v2
  pending --> held: matching HOLD rule
  pending --> posted: no HOLD (possibly FLAG_AND_ALLOW)
  held --> posted: administrator release with current funds
  held --> rejected: administrator rejection
  held --> held: release_failed audit, no movement
```

Decision processing owns a new idempotent transaction. Read immutable endpoints, lock accounts in numeric order, then lock and reread the parent. Only held parents can be decided. Release checks active INR accounts, gross debit affordability and BIGINT projections before inserting two balanced ledger entries and transitioning atomically to posted with actor/action/reason. Rejection changes status/audit only. Failed eligibility/funds checks retain held status and append release_failed, saving the corresponding error response. A new key is required for a later intentional release after circumstances change; replaying the failed decision key preserves the old result.

Different decision keys racing on one parent have one winner. Later terminal-state attempts return 409 without postings. The same decision key replays its saved 200 or business error. The creation request's key/result is never rewritten. Generic transactional failures roll back all new entries, projections, audit and decision response. Unknown COMMIT outcomes require the same request/key, as with payments.

## Observed performance

Actual raw samples and EXPLAIN ANALYZE plans are in [fraud-performance.json](evidence/fraud-performance.json). The reproducible benchmark creates 150 independent funded wallets with one posted outgoing transfer each, backdated one day only through the isolated administrative harness. All 150 measured requests post 1,100,000 paise to a returning payee; default thresholds do not cause holds, avoiding a post-versus-hold comparison. Each mode has 30 samples and includes the complete service transaction/response persistence. Configuration updates and fixture setup are outside timing.

| Mode | Mean ms | p50 ms | p95 ms | Observed mean delta vs baseline ms |
| --- | ---: | ---: | ---: | ---: |
| Posting baseline | 20.410 | 19.339 | 28.784 | 0 |
| Velocity | 26.667 | 23.954 | 35.713 | +6.257 |
| Amount spike | 28.602 | 25.579 | 44.797 | +8.191 |
| New payee | 26.256 | 24.015 | 38.302 | +5.846 |
| All three | 24.587 | 24.331 | 27.886 | +4.176 |

These are one ordered local run, not additive causal estimates or an SLA. Session/cache/host variance explains why the combined observed delta is below individual-series deltas; it does not prove combined rules cost less. Larger/interleaved repeated trials and production-like wallet histories remain future profiling. Query-specific execution times, scan nodes and full plans are preserved in the raw artifact and summarized in the verification report. Reproduce with npm run benchmark:fraud against a dedicated TEST_DATABASE_URL; the script always creates its own fresh isolated database.

Actual query plans captured after the measured requests completed:

| Rule query | Execution ms | Observed indexes/access |
| --- | ---: | --- |
| Velocity | 0.103 | Index Scan on transfers_source_history; one recent source row |
| Amount spike | 0.038 | Index Scan on transfers_posted_payee; two posted source rows, then date filter |
| New payee | 0.100 | Index Only Scan on transfers_posted_payee plus accounts_owner_statement bitmap access |

The small-history planner chose the payee index for the average query, rather than the available covering average index. That is an observed choice, not proof the covering index improves this workload. Plans captured after posting include the newly committed sample request; live evaluation excludes the current request. Heap-fetch, buffer and row-loop details remain in the complete raw JSON. The covering index's write/storage cost should be reevaluated against larger 30-day histories before further indexing changes.

## Explanation worker boundary

The worker processes closed UTC calendar days after the configured nightly boundary, in batches of at most ten flags. Further polls resume the oldest eligible backlog, including after restart. Per-flag FOR UPDATE SKIP LOCKED prevents simultaneous explanation writers; it takes no financial account/parent locks. Completed explanations are skipped permanently. Failed generation records a code and retries at most three times across batches. Each flag is attempted at most once per batch. Disabling nightly scheduling also disables explanation backlog work while preserving manual reconciliation consumption.

The model receives original rule parameters/evidence and the wallet's last ten transfers, incoming or outgoing, as bounded JSON with direction. Names, emails, owner/account/transfer identifiers are omitted from history; descriptions appear only as bounded untrustedNote fields with recognizable contact data redacted. Output must contain exactly two sentences and one of likely_ok, review or likely_fraud. It is advisory text only. The worker's role cannot post, reject or release financial transfers. See [LLM/statement design](llm-statement-qa.md).
