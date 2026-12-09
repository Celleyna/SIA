# CAMPACT — Quality Assurance Documentation

**System:** CAMPACT — Campus Payment Transaction Integration System, PUP San Pedro, with the DemoWallet mock payment API
**Course project:** INTE 301 — *Integration for Payment and Accounting Coordination for Transactions*
**Prepared by:** Quality Assurance review · **Date:** 9 December 2026
**Result:** **96 of 96 automated checks pass.** 14 of them fail on the original code and pass on the corrected code, each one demonstrating a real defect that was fixed.

---

## 1. Purpose and scope

This document records how the CAMPACT ↔ DemoWallet integration was tested, what defects were found, how they were corrected, and the evidence that the corrections work. Quality assurance covers:

- **DemoWallet mock API** (`api/mock-payment`): wallets, accounts, transfers, QR payment requests, idempotency.
- **CAMPACT backend and database** (`backend`, `database`): requests, payments, accounting verification, official receipts, audit log, role access.
- **Integration**: CAMPACT creates a payment request in DemoWallet, the student pays, CAMPACT detects the payment, Accounting verifies it and issues an official receipt.
- **Front end** (`campact-live.js`, DemoWallet `app.js`, QR generator): behaviour on slow or failing connections, security of rendered content, phone layout.

Out of scope: real banks or payment providers (DemoWallet is a simulation using demo credits), production hosting hardening, and penetration testing.

## 2. Approach

Testing was **risk-based**: the money-and-records path (payment → verification → official receipt) was tested hardest.

| Level | What is checked | Tool |
|---|---|---|
| Unit / database | Constraints, triggers, numbering functions, time-zone rules | PostgreSQL via `psql` (all cases roll back; no test data remains) |
| API contract & negative | Status codes, validation boundaries, malformed input, authentication, role isolation | Node.js HTTP tests |
| Concurrency | Double-pay, double-spend, duplicate numbers, idempotent retries under parallel load | Node.js (parallel requests) |
| Integration | Full payment flow across both apps | Shipped integration test + new suites |
| Performance & resilience | Latency vs. ledger size, concurrent users, behaviour while the database is locked | Node.js + SQL data seeding |
| End-to-end UI | Real browser, phone width, injected script, network failure, auto-confirmation | Playwright (Chromium) |
| Code generation | Every generated QR code decoded by an independent reader (jsQR) | Playwright + jsQR |

**Method for proving defects:** the same new test suites were run against the **original, unmodified code** on a fresh database, then against the **corrected code** on a fresh database. A test that fails before and passes after is evidence of a real defect and of its fix. Raw results are kept in `docs/quality-assurance/evidence/`.

**Environment:** Linux, PHP 8.3, PostgreSQL 16, Node.js 20+, Chromium (Playwright 1.63). Two PHP built-in servers (CAMPACT, DemoWallet) with 4 workers each.

## 3. Summary of results

| Test family | Checks | Passing |
|---|---|---|
| Regression (shipped suites) | 2 | 2 |
| DemoWallet API | 33 | 33 |
| CAMPACT API | 34 | 34 |
| Database rules | 12 | 12 |
| QR code generation | 3 | 3 |
| Browser end-to-end | 6 | 6 |
| Performance & resilience | 6 | 6 |
| **Total** | **96** | **96** |

Baseline for comparison: on the original code the same suites showed **14 failures**: TC-CAM-001, TC-CAM-008, TC-CAM-012, TC-DB-001, TC-DB-002, TC-DB-003, TC-DB-004, TC-PERF-002, TC-PERF-006, TC-UI-001, TC-UI-002, TC-UI-003, TC-WAL-004, TC-WAL-063.

## 4. Defects found and corrected

Severity: **High** = wrong data or unusable under normal growth; **Medium** = degrades reliability or correctness in some conditions; **Low** = hardening.

| ID | Sev. | Area | Defect | Evidence (fails before → passes after) |
|---|---|---|---|---|
| DEF-01 | High | Connection delays | Every DemoWallet request, even `GET /me`, loaded the **entire ledger** and took a **global lock**. Latency grew with every transaction ever made. | TC-PERF-002 |
| DEF-02 | High | Code generation | `REQ-` and `TXN-` numbers were built with `lpad(n, 4, '0')`, which **truncates** past 9,999: sequence value 10000 became `REQ-1000`, producing duplicates and the error *"CAMPACT could not complete this operation."* | TC-DB-001, TC-DB-002 |
| DEF-03 | High | Code generation / accounting | Official receipt (`OR-`) numbers came from a database sequence. Sequences **skip numbers when a transaction rolls back**, so receipt numbers could have gaps, which is an audit finding for official receipts. | TC-DB-003 |
| DEF-04 | Medium | Accounting data | The database used UTC. For a Philippine campus (UTC+8) "Verified today", weekly and monthly figures, and the year in `OR-YYYY-…`, were wrong between 00:00 and 08:00 local time (e.g. a receipt issued on 1 January 00:30 would carry the previous year). | TC-DB-004, TC-CAM-008 |
| DEF-05 | High | Connection delays | No connection timeout, no lock timeout, no statement timeout, no retry. If the database was unreachable or busy, requests **hung** until the browser gave up, and database errors surfaced as an opaque 500. | TC-PERF-006, TC-CAM-001 |
| DEF-06 | Medium | Connection delays (front end) | Browser calls had **no deadline** (endless spinner) and no retry; students had to press "Check payment" at the right moment to see their payment recognised. | TC-UI-001, TC-UI-002, TC-UI-003 |
| DEF-07 | Medium | Security | Login for an unknown ID used a stand-in password hash of **cost 12** while real hashes used cost 10, so *unknown user* was measurably slower than *wrong password*, letting an attacker list valid IDs. (Both apps.) | TC-WAL-063, TC-CAM-012 |
| DEF-08 | Low | Validation | DemoWallet accepted a JSON **array** (`[]`) as a request "object" and failed later with a misleading 422. | TC-WAL-004 |
| DEF-09 | Low | Connection delays | CAMPACT login held a **row lock** on the user while bcrypt ran, serialising concurrent logins of one account. | TC-CAM-013 (no failure before at this load; fixed by review) |
| DEF-10 | Low | Configuration | An *empty* `MOCK_WALLET_PG_DSN=` was treated as "PostgreSQL mode" and crashed instead of falling back to JSON storage. | Verified manually (`MOCK_WALLET_PG_DSN= node api/mock-payment/tests/smoke.cjs --cli`) |
| DEF-11 | Low | Maintenance | Expired DemoWallet sessions and old idempotency keys were never removed, so tables grew without bound. | Implemented; no automated test (see §8) |
| DEF-12 | Low | Observability | `/health` said "ok" without reporting database latency, DemoWallet storage, or time zone. | TC-CAM-001, TC-CAM-008 |

### 4.1 Corrections made

| Defect | Correction | Files |
|---|---|---|
| DEF-01 | DemoWallet now reads **only the rows a request can touch** (the caller's session/wallet, the target wallet, the one payment request, the idempotency key) instead of the whole ledger. Reads run as a read-only snapshot with **no lock**; only writes take the ledger lock. Added indexes. History lists return the newest 500 rows. | `api/mock-payment/database/postgres.php`, `public/api.php`, `database/schema.sql` |
| DEF-02 | New SQL function `format_ref()` pads **without truncating**; `REQ-`/`TXN-` defaults use it. | `database/schema.sql`, `database/migrations/001_…sql` |
| DEF-03 | Official receipts use a **gapless counter row** (`ref_counters` + `next_gapless()`), locked and incremented inside the issuing transaction, so a rollback can never consume a number. The migration continues numbering from the highest receipt already issued. | same |
| DEF-04 | Every CAMPACT connection sets the session time zone to **Asia/Manila** (override with `CAMPACT_TIMEZONE`); the `OR-` year default is explicitly Manila time. | `backend/database.php`, schema |
| DEF-05 | 5 s connect timeout with one quick retry, 5 s lock timeout, 20 s (CAMPACT) / 15 s (DemoWallet) statement timeout. Busy/unreachable/deadlock/timeout conditions return **HTTP 503 with `Retry-After`** and a friendly message instead of hanging or a generic 500. | `backend/database.php`, `backend/api.php`, `postgres.php`, `api.php` |
| DEF-06 | 15 s deadline on every browser call; reads are retried once automatically; writes are never silently replayed (DemoWallet retries reuse the same Idempotency-Key). DemoWallet payments are **detected automatically** every 5 s (up to 10 min) on the payment screen. | `campact-live.js`, `api/mock-payment/public/app.js` |
| DEF-07 | The stand-in hash now has the same cost as real hashes (both apps). | `backend/database.php`, `accounts.php` |
| DEF-08 | Request bodies must be JSON objects. | `public/api.php` |
| DEF-09 | The login query no longer locks the user row. | `backend/api.php` |
| DEF-10 | Empty variables count as "not set". | `postgres.php` |
| DEF-11 | Expired sessions and idempotency keys older than 7 days are pruned on sign-in/registration. | `postgres.php` |
| DEF-12 | `/health` reports `db_ms`, `demowallet_storage`, `timezone`. | `backend/api.php` |

**Upgrading an existing database:** run `database/migrations/001_reference_numbers_and_timezone.sql` once (safe to re-run), and re-run `api/mock-payment/database/schema.sql` (it is idempotent for the additions). Fresh installs need nothing extra.

## 5. Performance results (before → after)

Method: 3,000 wallets, 15,000 transactions and 15,000 idempotency keys seeded directly in the database; 120 concurrent `GET /me`, 40 concurrent writes.

| Measurement | Original code | Corrected code |
|---|---|---|
| Single read, small ledger | ≈ 7 ms | 4 ms |
| Single read, **grown** ledger | ≈ 66 ms (≈ 10× slower) | 4 ms (unchanged by growth) |
| 120 concurrent reads, grown ledger — median | ≈ 3.4 s | 145 ms |
| 120 concurrent reads, grown ledger — 95th percentile | ≈ 6.6 s | **264 ms** |
| 40 concurrent writes — 95th percentile | measured in TC-PERF-001: 499 ms (empty ledger) | 167 ms (grown ledger) |
| Write while ledger is locked for 16 s | **hangs ≈ 15 s, then succeeds** | **503 + Retry-After after ≈ 5006 ms**; recovers when released |
| Complete payment flow (create → pay → check → verify) | 77 ms | 59 ms |
| 30 students submit + start payment at once (p95) | 237 ms | 298 ms |
| Student sees payment recognised after paying in DemoWallet | only after pressing "Check payment" | automatically in ≈ 5.3 s (poll interval 5 s) |

The "original" numbers marked ≈ come from the benchmark run during the first analysis (same data volume); the others come from the saved result files in `evidence/before/`.

## 6. Requirements traceability

| Requirement (INTE 301 theme: payment and accounting coordination) | Verified by |
|---|---|
| A student can pay a document fee through the payment API and CAMPACT recognises it | TC-REG-002, TC-CAM-061, TC-UI-001, TC-PERF-004 |
| A payment is recorded **exactly once** (no double charge, no double recording) | TC-WAL-070/071/072/073, TC-CAM-060/061 |
| Unpaid work cannot proceed; only Accounting can verify; students cannot self-verify | TC-CAM-062/063, TC-DB-006 |
| Accounting issues unique, sequential, gapless official receipts | TC-CAM-051/052/053, TC-DB-003, TC-DB-004 |
| Reference numbers (request, transaction, receipt) never collide | TC-CAM-050, TC-DB-001/002 |
| Role-based access and data privacy between students | TC-CAM-005, TC-CAM-040, TC-CAM-041, TC-WAL-011 |
| Audit trail cannot be altered | TC-DB-005 |
| Amounts and inputs are validated | TC-WAL-012…021, TC-CAM-020…030, TC-DB-008 |
| Sign-in is hardened (no account enumeration, secure cookie, CSRF guard) | TC-CAM-003, TC-CAM-007, TC-CAM-010/012, TC-WAL-062/063 |
| Scannable QR codes for payments | TC-QR-001/002/003 |
| System stays responsive as data grows and stays usable on slow/failing connections | TC-PERF-001/002/003/005/006, TC-UI-002/003 |
| Usable on a phone; page content cannot run injected scripts | TC-UI-004, TC-UI-005 |

## 7. Complete test case catalogue

Each row shows the result on the **original code → corrected code**. `n/a` = not run against the original tree.

| ID | Test | Original → Corrected |
|---|---|---|
| TC-REG-001 | Admin navigation smoke test | PASS → PASS |
| TC-REG-002 | CAMPACT <-> DemoWallet integration flow | PASS → PASS |
| TC-WAL-001 | Health endpoint reports simulation + PostgreSQL storage | PASS → PASS |
| TC-WAL-002 | Responses carry no-store and nosniff headers | PASS → PASS |
| TC-WAL-003 | Unknown route -> 404 JSON; unsupported method -> 404 JSON (no stack trace) | PASS → PASS |
| TC-WAL-004 | Malformed JSON -> 400, oversize body -> 413 | **FAIL → PASS** |
| TC-WAL-010 | Missing / malformed / wrong tokens -> 401 | PASS → PASS |
| TC-WAL-011 | Token of one wallet cannot read another wallet's receipt | PASS → PASS |
| TC-WAL-012 | Cash-in amount 0 -> 422 | PASS → PASS |
| TC-WAL-013 | Cash-in amount 1 -> 200 | PASS → PASS |
| TC-WAL-014 | Cash-in amount 1000000 -> 200 | PASS → PASS |
| TC-WAL-015 | Cash-in amount 1000001 -> 422 | PASS → PASS |
| TC-WAL-016 | Cash-in amount -5 -> 422 | PASS → PASS |
| TC-WAL-017 | Cash-in amount 2.5 -> 422 | PASS → PASS |
| TC-WAL-018 | Cash-in amount "10" -> 422 | PASS → PASS |
| TC-WAL-019 | Cash-in amount true -> 422 | PASS → PASS |
| TC-WAL-020 | Cash-in amount null -> 422 | PASS → PASS |
| TC-WAL-021 | Wallet credit ceiling (1,000,000,000) enforced | PASS → PASS |
| TC-WAL-030 | Transfer rejects self, unknown recipient, insufficient funds | PASS → PASS |
| TC-WAL-031 | Transfer moves exact credits and history records both sides | PASS → PASS |
| TC-WAL-040 | Missing or malformed Idempotency-Key on a state change -> 422 | PASS → PASS |
| TC-WAL-041 | Same key + same body replays the original result once; different body -> 409 | PASS → PASS |
| TC-WAL-042 | Same key used by two different wallets does not collide | PASS → PASS |
| TC-WAL-050 | Payment request lifecycle: pending -> paid; double pay -> 409; owner-only cancel | PASS → PASS |
| TC-WAL-051 | A non-owner cannot cancel; a cancelled request cannot be paid | PASS → PASS |
| TC-WAL-052 | Paying an unknown / malformed code -> 404 | PASS → PASS |
| TC-WAL-053 | Request list is private to its merchant and ordered newest first | PASS → PASS |
| TC-WAL-060 | Register validation: username charset/length, password 8-72 bytes, display name | PASS → PASS |
| TC-WAL-061 | Register -> login (case-insensitive username) -> duplicate rejected -> logout revokes only that session | PASS → PASS |
| TC-WAL-062 | Unknown user and wrong password are indistinguishable (same status and message) | PASS → PASS |
| TC-WAL-063 | Unknown-user login costs about as much as a wrong-password login (no timing oracle) | **FAIL → PASS** |
| TC-WAL-070 | 20 parallel payments of ONE request code -> exactly one succeeds, merchant credited once | PASS → PASS |
| TC-WAL-071 | No double-spend: 10 parallel transfers of 60 from a 100 balance -> one succeeds | PASS → PASS |
| TC-WAL-072 | 15 parallel retries with the SAME idempotency key apply once and return one reference | PASS → PASS |
| TC-WAL-073 | 40 parallel distinct cash-ins sum exactly (no lost updates) | PASS → PASS |
| TC-CAM-001 | Health reports database latency and DemoWallet storage status | **FAIL → PASS** |
| TC-CAM-002 | Security headers present (no-store, nosniff, X-Frame-Options DENY) | PASS → PASS |
| TC-CAM-003 | CSRF guard: POST without X-CAMPACT-Request or without JSON content-type -> 415 | PASS → PASS |
| TC-CAM-004 | Malformed JSON / JSON array -> 400; oversize -> 413; PUT/DELETE -> 405 | PASS → PASS |
| TC-CAM-005 | Every protected route rejects an anonymous caller with 401 | PASS → PASS |
| TC-CAM-006 | Source, schema, tests and the mock API are not served over HTTP | PASS → PASS |
| TC-CAM-007 | Session cookie is HttpOnly + SameSite=Lax + path=/ | PASS → PASS |
| TC-CAM-008 | Database session runs on campus time (Asia/Manila) so "today", weekly and OR-year figures are correct | **FAIL → PASS** |
| TC-CAM-010 | Login: wrong password, wrong role, unknown ID -> 401 with no account enumeration | PASS → PASS |
| TC-CAM-011 | Login input validation: short password / NUL byte / non-string -> 422 | PASS → PASS |
| TC-CAM-012 | Unknown-ID login costs about as much as a wrong-password login (no timing oracle) | **FAIL → PASS** |
| TC-CAM-013 | Concurrent logins of one account do not block each other behind a row lock | PASS → PASS |
| TC-CAM-020 | Create request with copies = 0 -> 422 | PASS → PASS |
| TC-CAM-021 | Create request with copies = 21 -> 422 | PASS → PASS |
| TC-CAM-022 | Create request with copies = -1 -> 422 | PASS → PASS |
| TC-CAM-023 | Create request with copies = 1.5 -> 422 | PASS → PASS |
| TC-CAM-024 | Create request with copies = "1" (string) -> 422 | PASS → PASS |
| TC-CAM-025 | Create request with unknown service -> 422 | PASS → PASS |
| TC-CAM-026 | Create request with service_id as string -> 422 | PASS → PASS |
| TC-CAM-027 | Create request with description 1501 chars -> 422 | PASS → PASS |
| TC-CAM-028 | Create request with unknown ticket category -> 422 | PASS → PASS |
| TC-CAM-029 | Create request with copies = 20 (maximum) -> 200 | PASS → PASS |
| TC-CAM-030 | Total amount = fee x copies, frozen at submission | PASS → PASS |
| TC-CAM-040 | Role matrix: each role is refused the other roles' routes (403) | PASS → PASS |
| TC-CAM-041 | A student cannot see or act on another student's request (404) | PASS → PASS |
| TC-CAM-050 | Request numbers are unique and well formed across 30 parallel submissions | PASS → PASS |
| TC-CAM-051 | Official receipt numbers are sequential with no gaps (6 receipts) | PASS → PASS |
| TC-CAM-052 | Official receipt numbers stay unique and contiguous under 8 parallel verifications | PASS → PASS |
| TC-CAM-053 | A rejected duplicate manual OR number does not consume an automatic number | PASS → PASS |
| TC-CAM-060 | 10 parallel start-payment calls create ONE payment and ONE DemoWallet code | PASS → PASS |
| TC-CAM-061 | Pay in DemoWallet -> 10 parallel check-payment calls record the payment exactly once | PASS → PASS |
| TC-CAM-062 | Payment not yet made in DemoWallet is NOT recorded by check-payment | PASS → PASS |
| TC-CAM-063 | Student cannot verify their own payment or release their own document | PASS → PASS |
| TC-CAM-070 | Read endpoints answer fast: p95 < 250 ms over 30 calls each | PASS → PASS |
| TC-DB-001 | format_ref pads to width but never truncates (9999 / 10000 / 1,000,000) | **FAIL → PASS** |
| TC-DB-002 | REQ/TXN defaults use format_ref; a counter past 9999 yields distinct numbers, not duplicates | **FAIL → PASS** |
| TC-DB-003 | Gapless counter: a rolled-back transaction does not consume a receipt number | **FAIL → PASS** |
| TC-DB-004 | Official receipt default follows campus time (Asia/Manila) and uses the gapless counter | **FAIL → PASS** |
| TC-DB-005 | Audit log is append-only (UPDATE, DELETE and TRUNCATE are refused) | PASS → PASS |
| TC-DB-006 | Processing is locked until payment is verified (trigger) | PASS → PASS |
| TC-DB-007 | Only one live payment per request (partial unique index) | PASS → PASS |
| TC-DB-008 | CHECK constraints: amount = fee x copies, copies 1-20, QR code format, receipt needs reference | PASS → PASS |
| TC-DB-009 | Mark-ready requires the whole checklist (trigger) | PASS → PASS |
| TC-DB-010 | Status history is written automatically for every status change | PASS → PASS |
| TC-DB-011 | Dashboard views run and totals are internally consistent | PASS → PASS |
| TC-DB-012 | "Today" boundaries use campus time: 00:30 PHT counts as today, not yesterday | PASS → PASS |
| TC-QR-001 | 300 random payment codes (qr_ + 24 hex) all decode back to the exact code | PASS → PASS |
| TC-QR-002 | Edge payloads decode: all-zero, all-f, shortest and longest allowed | PASS → PASS |
| TC-QR-003 | A payload over 32 bytes is refused instead of drawing a corrupt code | PASS → PASS |
| TC-UI-001 | Student pays in DemoWallet and the screen confirms by itself (no "Check payment" click needed) | **FAIL → PASS** |
| TC-UI-002 | A transient 503 on a read is retried automatically and the page still loads | **FAIL → PASS** |
| TC-UI-003 | Network failure on a save shows a clear message instead of hanging | **FAIL → PASS** |
| TC-UI-004 | Stored XSS: HTML in an announcement is shown as text and never executes | PASS → PASS |
| TC-UI-005 | Phone width (375 px): sign-in and dashboard have no horizontal scroll | PASS → PASS |
| TC-UI-006 | Signing out ends the session: back/refresh cannot reopen the dashboard | PASS → PASS |
| TC-PERF-001 | Empty-ledger baseline: single read p95 < 100 ms; 120 concurrent reads p95 < 1.5 s | PASS → PASS |
| TC-PERF-002 | Latency does not grow with ledger size (3000 wallets / 15000 transactions seeded) | **FAIL → PASS** |
| TC-PERF-003 | A DemoWallet read is not blocked by an in-flight write burst (reads take no ledger lock) | PASS → PASS |
| TC-PERF-004 | CAMPACT end-to-end payment flow (create -> pay -> check -> verify) completes in under 1.5 s | PASS → PASS |
| TC-PERF-005 | 30 students submit and start payment at once: all succeed, no 5xx, p95 < 3 s | PASS → PASS |
| TC-PERF-006 | While the ledger is locked for 16 s, writes fail fast with a retryable 503 (not an endless hang) and recover afterwards | **FAIL → PASS** |

Notes: TC-QR and TC-REG checks were not changed by the fixes (the QR generator was independently verified at 300/300 on the original code as well). TC-DB-012 confirms the PostgreSQL date rule that the time-zone fix relies on; the application-level proof is TC-CAM-008.

## 8. Known limitations and residual risks

| # | Item | Recommendation |
|---|---|---|
| R-01 | **No login throttling or account lockout.** An attacker can guess passwords at full speed. Not added because lockout creates a denial-of-service risk against real accounts (including the admin) and the right design (per-IP + per-account limits) belongs at a reverse proxy. | Put CAMPACT behind a reverse proxy with rate limiting before any shared deployment. |
| R-02 | **Public demo passwords** (`admin123`, etc.) are seeded by `seed-demo-accounts.php`. | Local demos only. For hosted use, run `backend/bootstrap-admin.php` instead and never seed. |
| R-03 | PHP's built-in server is used. It is adequate for a class demo, not for the public internet. | Use PHP-FPM + nginx/Apache (HTTPS, set `CAMPACT_SECURE_COOKIES=1`). |
| R-04 | DemoWallet is a **simulation**; it exchanges demo credits only. | Replace with a real gateway adapter and add signed webhooks before any real money. |
| R-05 | DemoWallet history lists return the **newest 500** rows per wallet (previously unbounded). | Add pagination if longer histories are needed. |
| R-06 | DEF-11 (pruning) is implemented but has no automated test. | Add a test with an artificially expired session if desired. |
| R-07 | The gapless receipt counter serialises receipt issuance. At campus volume this is negligible; it would matter only at thousands of receipts per second. | None needed. |
| R-08 | The Docker files and the GitHub Actions workflow were written and reviewed but **could not be executed in the sandbox used for this QA** (no Docker daemon, no GitHub access). The equivalent flow (`scripts/dev.sh` on a brand-new database, and `node tests/qa/run-all.cjs --start` on a brand-new database) was executed and passes. | Run `docker compose up --build` once and check the first GitHub Actions run. |
| R-09 | Browser tests cover Chromium only. | Spot-check Firefox/Safari manually. |

## 9. How to run the checks yourself

```bash
# 1. Disposable database with both schemas applied and demo accounts seeded (README steps 2-4), then:
export CAMPACT_PG_DSN="pgsql:host=127.0.0.1;port=5432;dbname=campact_test"
export CAMPACT_PG_USER=demowallet_app CAMPACT_PG_PASSWORD=your-password
npm install && npx playwright install chromium     # one time; only the browser/QR suites need these
npm test                                            # starts both apps on free ports, runs everything
```

Each suite can also be run alone, e.g. `node tests/qa/wallet-api.cjs`. Results are written to `tests/qa/results/` (`summary.md` is the overview). The browser suites skip themselves with a notice if Playwright is not installed. **Use a disposable database:** the suites create users, requests, payments and receipts (the database suite rolls its own changes back).

## 10. Exit criteria and sign-off

| Criterion | Status |
|---|---|
| All automated checks pass on a freshly created database | ✅ 96/96 |
| No open High or Medium defects | ✅ DEF-01…DEF-07 corrected and verified |
| Fresh-install path verified (schemas → seed → both apps → login) | ✅ |
| Upgrade path for existing databases verified (migration applied, re-run safe) | ✅ |
| Residual risks documented | ✅ §8 |

**Conclusion:** with the corrections in this release, the CAMPACT ↔ DemoWallet integration is fit for its intended purpose — a campus demonstration and academic project — subject to the limitations in §8 (notably R-01 to R-04 before any shared or public deployment).
