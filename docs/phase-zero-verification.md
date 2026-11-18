# Phase 0 verification

Verified locally on 17 November 2026. No GitHub Actions run, push, pull request or commit was performed.

## Repository boundary

The current folder was empty at inspection and `git rev-parse --show-toplevel` initially reported that neither it nor its ancestors were a Git repository. No applicable ancestor `AGENTS.md` was found. No assignment PDF was present. No PDF requirements were verified.

`git init` initialized this folder. Subsequent checks confirmed repository root `C:/Airtribe/digital-wallet-ledger-system`, no remotes, untracked source/configuration files, and ignored `.env`, `node_modules` and `dist`. Windows sandbox ownership caused Git's dubious-ownership check under elevated execution. Verification used a temporary Git trust configuration limited to this folder and removed it afterward; no persistent global Git configuration was changed. A normal Git invocation under a different Windows identity may still report that ownership issue.

## Commands and results

| Command / check | Actual result |
| --- | --- |
| `node --version` | `v22.13.0` |
| `npm --version` | PowerShell blocked `npm.ps1`; used `npm.cmd` instead |
| `npm.cmd --version` | `11.11.1` |
| `docker --version` / `docker compose version` | Docker `29.6.2`, Compose `v5.3.1` |
| `docker info` | Initially denied in sandbox; succeeded with elevated access |
| `npm.cmd install` | Initial sandboxed install stalled and was interrupted; elevated install succeeded |
| Dependency remediation | Initial Vitest 3 dependency tree reported 3 vulnerabilities; upgraded to Vitest 5.1, ESLint 10 and compatible presets/plugins |
| `npm.cmd audit --audit-level=moderate` | Final audit: 0 vulnerabilities |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd run lint` | Initial unused Express middleware argument failure corrected; final run passed with zero warnings |
| `npm.cmd test` without test URL | 7 passed, 1 database integration test explicitly skipped |
| `npm.cmd test` with fresh test URL | Final result: 3 files passed, 8 tests passed, 0 skipped |
| `npm.cmd run build` | Passed |
| `npm.cmd run migrate:production` on fresh `wallet` database | Applied `0001_phase_zero.sql` |
| Same compiled migration command again | `Database is up to date` |
| `docker compose config --quiet` | Passed |
| Initial `docker compose up --build -d` | Failed because build began before initial dependency installation produced the lockfile; final rebuild succeeded |
| `docker compose up -d postgres` on port 5432 | Host port binding failed; existing listener occupied port 5432 |
| Start PostgreSQL on host port 55432 | Succeeded; ignored local `.env` records the port and host URL |
| `docker compose --progress plain up --build -d` after dependency changes | Passed, including `npm ci`, production-only install and TypeScript build inside Docker |
| `docker compose exec -T postgres createdb -U wallet wallet_test` | Created a separate empty integration-test database |
| PostgreSQL version query | PostgreSQL 17.12 |
| `docker compose ps -a` | PostgreSQL healthy, API healthy, worker running, migrate exited 0 |
| `Invoke-WebRequest http://localhost:3000/health` | HTTP 200, `{"status":"ok"}` |
| `Invoke-WebRequest http://localhost:3000/health/ready` | HTTP 200, `{"status":"ok","database":"up"}` |
| Worker logs | Confirmed connection to PostgreSQL and explicitly reported no Phase 0 jobs |
| Public-table inspection | Only `schema_migrations`; baseline has a 64-character SHA-256 checksum |

Final checks used the corrected lint configuration and patched dependencies. The integration test used `TEST_DATABASE_URL=postgresql://wallet:local-development-only@localhost:55432/wallet_test`. It verified concurrent migration calls, successful initialization of an empty schema, no-op rerun, metadata-only tables and readiness through a real PostgreSQL connection. The example credentials are local development values, not production secrets.

## State at handoff

The Compose stack remains running at `http://localhost:3000`, with PostgreSQL exposed only on `127.0.0.1:55432`. The named database volume contains only migration metadata in the application database and the separately initialized test database. `docker compose stop` stops this project's services without deleting data.

The GitHub Actions workflow is configured but has not run on GitHub. No business milestones, financial tables, financial sample data or LLM calls were implemented. Milestone 1 requires user approval and review of the authoritative assignment PDF.
