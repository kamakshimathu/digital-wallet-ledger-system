# Five-minute reviewer demo

This demo uses a new isolated Compose project with random local ports, a private ignored environment file, an independent PostgreSQL volume and a small clean fixture. It exercises the actual compiled API/worker, not mocked financial responses. Main application and million-entry benchmark databases are untouched. Every model response is explicitly from the offline deterministic provider.

## One-time preparation (outside the five-minute clock)

PowerShell, from the repository root, with Node.js 22 and Docker running:

```powershell
npm.cmd ci
npm.cmd run setup:local
# Existing .env is retained. Fresh .env receives a private random signing key.
docker compose up --build -d --wait
npm.cmd run verify:clean-room -- --keep-running
```

The last command creates the separate clean project, runs migrations/provisioning, bootstraps its administrator out of band, creates Alice/Bob and their wallets through HTTP, and exercises all 14 mandatory endpoints. It records actual ports/IDs/statuses in docs/evidence/clean-room.json. No tokens or passwords are written into evidence. The small fixture includes a refunded original transfer and a rejected hold; the steps below add a distinct demo posting and hold.

Set private session variables without printing tokens:

```powershell
$Demo = Get-Content docs/evidence/clean-room.json -Raw | ConvertFrom-Json
$Settings = Get-Content -LiteralPath $Demo.envFile -Raw | ConvertFrom-StringData
$env:AUTH_TOKEN_SECRET = $Settings.AUTH_TOKEN_SECRET
$UserToken = npm.cmd run --silent auth:token -- $Demo.result.aliceId
$AdminToken = npm.cmd run --silent auth:token -- $Demo.result.administratorId
$Base = "http://127.0.0.1:$($Demo.ports.api)"
$UserAuth = @{ Authorization = "Bearer $UserToken" }
$AdminAuth = @{ Authorization = "Bearer $AdminToken" }
```

The trusted first-admin operation used by preparation is equivalent to:

```powershell
docker compose run --rm --no-deps -T migrate node dist/infrastructure/database/bootstrap-admin.js --confirm-bootstrap
```

Run that equivalent only on a target you intentionally provision; the clean-room tool already uses its isolated project/config. The provisioner owns POST /users keys before target users exist. There is no anonymous identity shortcut or default public signing key.

## 0:00–1:15 — successful transfer and ledger

```powershell
$PayKey = '90a5bb92-f43a-464d-b9b3-a948a36024b0'
$PayHeaders = @{ Authorization = "Bearer $UserToken"; 'Idempotency-Key' = $PayKey }
$PayBody = @{ sourceAccountId = $Demo.result.sourceWalletId; destinationAccountId = $Demo.result.destinationWalletId; amountPaise = '100' } | ConvertTo-Json -Compress
$First = Invoke-WebRequest -UseBasicParsing "$Base/transfers" -Method Post -Headers $PayHeaders -ContentType application/json -Body $PayBody
$Transfer = $First.Content | ConvertFrom-Json
$First.StatusCode
Invoke-RestMethod "$Base/transfers/$($Transfer.id)" -Headers $UserAuth
```

Expected: 201 posted; two ledger rows with equal 100-paise debit/credit; ordered create/post history. In the executed fixture this new transfer was ID 6 with entry IDs 9 and 10. IDs are discovered from responses, not assumed.

## 1:15–2:00 — exact retry, no duplicate movement

```powershell
$Retry = Invoke-WebRequest -UseBasicParsing "$Base/transfers" -Method Post -Headers $PayHeaders -ContentType application/json -Body $PayBody
($First.StatusCode -eq $Retry.StatusCode) -and ($First.Content -ceq $Retry.Content)
Invoke-RestMethod "$Base/transfers/$($Transfer.id)" -Headers $UserAuth
```

Expected: True, same 201 bytes and the same two ledger entry IDs. Do not change the amount or key when retrying an uncertain outcome; a changed body with the same key returns 422.

## 2:00–3:00 — held transfer and risk evidence

```powershell
$Before = Invoke-RestMethod "$Base/wallets/$($Demo.result.sourceWalletId)/balance" -Headers $UserAuth
$HoldHeaders = @{ Authorization = "Bearer $UserToken"; 'Idempotency-Key' = 'e04358cb-e2f9-4c10-98e1-882e067bc1f7' }
$HoldBody = @{ sourceAccountId = $Demo.result.sourceWalletId; destinationAccountId = $Demo.result.destinationWalletId; amountPaise = '2001' } | ConvertTo-Json -Compress
$HeldResponse = Invoke-WebRequest -UseBasicParsing "$Base/transfers" -Method Post -Headers $HoldHeaders -ContentType application/json -Body $HoldBody
$Held = $HeldResponse.Content | ConvertFrom-Json
$HeldResponse.StatusCode
Invoke-RestMethod "$Base/transfers/$($Held.id)" -Headers $UserAuth
Invoke-RestMethod "$Base/admin/risk/queue" -Headers $AdminAuth
$After = Invoke-RestMethod "$Base/wallets/$($Demo.result.sourceWalletId)/balance" -Headers $UserAuth
$Before.balancePaise -ceq $After.balancePaise
```

Expected: 202 held, zero ledger rows, amount_spike evidence and unchanged balance (999800 paise in the executed fixture). The prior posted outgoing average is 400 paise; 2001 exceeds five times that average. No LLM decides this hold. Reviewers can release/reject using the separate administrator decision API, but that is not needed for the five required demo points.

## 3:00–4:00 — asynchronous reconciliation

```powershell
$RunHeaders = @{ Authorization = "Bearer $AdminToken"; 'Idempotency-Key' = '58a218bf-6c0b-4c3c-99ed-4264ec5574d6' }
$Run = Invoke-RestMethod "$Base/admin/reconciliation/run" -Method Post -Headers $RunHeaders -ContentType application/json -Body '{}'
$Report = $null
for ($i = 0; $i -lt 50; $i++) {
  $Report = Invoke-RestMethod "$Base$($Run.statusUrl)" -Headers $AdminAuth
  if ($Report.status -ne 'running') { break }
  Start-Sleep -Milliseconds 200
}
$Report
```

Expected: initial HTTP 202 with durable report/status URL, then completed with issueCount '0' and zero hits for all five checks. A held parent with no entries is legitimate. If initial admission returns 409 because the worker briefly owns the lock, retry the identical body and SAME key; no run was accepted by that 409.

## 4:00–5:00 — natural language to validated JSON to SQL evidence

```powershell
$From = $Demo.result.answer.from
$To = [DateTime]::UtcNow.ToString('yyyy-MM-dd')
$AskHeaders = @{ Authorization = "Bearer $UserToken"; 'Idempotency-Key' = '6e265ccf-6c97-4a9d-9ba5-b2066536d3d7' }
$Question = @{ question = "How much did I send to Bob between $From and $To`?" } | ConvertTo-Json -Compress
Invoke-RestMethod "$Base/users/$($Demo.result.aliceId)/statement/ask" -Method Post -Headers $AskHeaders -ContentType application/json -Body $Question
```

Expected from a freshly prepared fixture and the exact steps above: amountPaise '1100', count '2', supporting IDs for the earlier 1000-paise original and the new 100-paise transfer (2 and 6 in the actual run), provider deterministic-mock. “Sent” is gross posted outgoing principal; the earlier refund is a separate incoming reversal, not a rewrite of the original. All dates are inclusive UTC calendar dates. A foreign user path is denied even for an administrator, and SQL independently binds owner scope.

## Automated replay of these five demo points

Instead of the manual sequence, run on a fresh prepared fixture:

```powershell
npm.cmd run demo:verify
```

This executes and asserts the same amounts, exact retry, ledger evidence, held funds, zero-issue report and 1100-paise SQL answer. It writes docs/evidence/demo-run.json and stops only the isolated demo services afterward. Do not run it after manually adding the same demonstration data: prepare a new clean fixture first. --keep-running is available if you intentionally want to retain running services.

Manual stop without deleting any volumes:

```powershell
docker compose --env-file $Demo.envFile -p $Demo.project stop
Remove-Item Env:AUTH_TOKEN_SECRET -ErrorAction SilentlyContinue
```

## Separate large seed and statement performance datasets

```powershell
npm.cmd run seed:demo
npm.cmd run verify:demo-seed
npm.cmd run benchmark:offset
```

The seed always creates a new separate database and never resets an existing target. Random seed defaults to 20261118 (DEMO_RANDOM_SEED can choose another integer); counts are exactly 1000 users including one provisioner, 2000 user wallets and 100000 valid transfers. Normal triggers, projected balances, FKs and deferred checks stay enabled. Every wallet receives a protected top-up before deterministic 100-paise payments. Outgoing historical rounds are twelve minutes apart, avoiding invented high-velocity posted activity. No destructive reset option exists.

docs/evidence/demo-seed.json records its actual generated database name, seed, counts, balanced totals and a restricted-worker zero-issue reconciliation. It is separate from the one-million-entry benchmark. To intentionally view the large seed through the main local API, set DEMO_DATABASE_NAME from that artifact and use the explicit compose.demo.yaml overlay; restoring ordinary compose.yaml retargets the original database without deleting either. This overlay is optional and is not used by the clean-room demo above.

The offset benchmark creates yet another separate database with over 100000 entries on one user wallet, retaining all protections. Its bounded transaction batches avoid an excessively long chain of versions on two frequently updated accounts. Actual OFFSET 0 and OFFSET 100000 plans are retained in docs/evidence/statement-offset.json and summarized in final verification. No output/screenshots or timing numbers are fabricated.
