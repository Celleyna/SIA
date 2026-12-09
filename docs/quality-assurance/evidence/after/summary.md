# QA run summary

Run: 2026-12-09T07:42:08.596Z

**96 passed, 0 failed, 0 skipped**

| ID | Suite | Test | Result |
|---|---|---|---|
| TC-CAM-001 | campact-api | Health reports database latency and DemoWallet storage status | PASS |
| TC-CAM-008 | campact-api | Database session runs on campus time (Asia/Manila) so "today", weekly and OR-year figures are correct | PASS |
| TC-CAM-002 | campact-api | Security headers present (no-store, nosniff, X-Frame-Options DENY) | PASS |
| TC-CAM-003 | campact-api | CSRF guard: POST without X-CAMPACT-Request or without JSON content-type -> 415 | PASS |
| TC-CAM-004 | campact-api | Malformed JSON / JSON array -> 400; oversize -> 413; PUT/DELETE -> 405 | PASS |
| TC-CAM-005 | campact-api | Every protected route rejects an anonymous caller with 401 | PASS |
| TC-CAM-006 | campact-api | Source, schema, tests and the mock API are not served over HTTP | PASS |
| TC-CAM-007 | campact-api | Session cookie is HttpOnly + SameSite=Lax + path=/ | PASS |
| TC-CAM-010 | campact-api | Login: wrong password, wrong role, unknown ID -> 401 with no account enumeration | PASS |
| TC-CAM-011 | campact-api | Login input validation: short password / NUL byte / non-string -> 422 | PASS |
| TC-CAM-012 | campact-api | Unknown-ID login costs about as much as a wrong-password login (no timing oracle) | PASS |
| TC-CAM-013 | campact-api | Concurrent logins of one account do not block each other behind a row lock | PASS |
| TC-CAM-020 | campact-api | Create request with copies = 0 -> 422 | PASS |
| TC-CAM-021 | campact-api | Create request with copies = 21 -> 422 | PASS |
| TC-CAM-022 | campact-api | Create request with copies = -1 -> 422 | PASS |
| TC-CAM-023 | campact-api | Create request with copies = 1.5 -> 422 | PASS |
| TC-CAM-024 | campact-api | Create request with copies = "1" (string) -> 422 | PASS |
| TC-CAM-025 | campact-api | Create request with unknown service -> 422 | PASS |
| TC-CAM-026 | campact-api | Create request with service_id as string -> 422 | PASS |
| TC-CAM-027 | campact-api | Create request with description 1501 chars -> 422 | PASS |
| TC-CAM-028 | campact-api | Create request with unknown ticket category -> 422 | PASS |
| TC-CAM-029 | campact-api | Create request with copies = 20 (maximum) -> 200 | PASS |
| TC-CAM-030 | campact-api | Total amount = fee x copies, frozen at submission | PASS |
| TC-CAM-040 | campact-api | Role matrix: each role is refused the other roles' routes (403) | PASS |
| TC-CAM-041 | campact-api | A student cannot see or act on another student's request (404) | PASS |
| TC-CAM-050 | campact-api | Request numbers are unique and well formed across 30 parallel submissions | PASS |
| TC-CAM-051 | campact-api | Official receipt numbers are sequential with no gaps (6 receipts) | PASS |
| TC-CAM-052 | campact-api | Official receipt numbers stay unique and contiguous under 8 parallel verifications | PASS |
| TC-CAM-053 | campact-api | A rejected duplicate manual OR number does not consume an automatic number | PASS |
| TC-CAM-060 | campact-api | 10 parallel start-payment calls create ONE payment and ONE DemoWallet code | PASS |
| TC-CAM-061 | campact-api | Pay in DemoWallet -> 10 parallel check-payment calls record the payment exactly once | PASS |
| TC-CAM-062 | campact-api | Payment not yet made in DemoWallet is NOT recorded by check-payment | PASS |
| TC-CAM-063 | campact-api | Student cannot verify their own payment or release their own document | PASS |
| TC-CAM-070 | campact-api | Read endpoints answer fast: p95 < 250 ms over 30 calls each | PASS |
| TC-DB-001 | database | format_ref pads to width but never truncates (9999 / 10000 / 1,000,000) | PASS |
| TC-DB-002 | database | REQ/TXN defaults use format_ref; a counter past 9999 yields distinct numbers, not duplicates | PASS |
| TC-DB-003 | database | Gapless counter: a rolled-back transaction does not consume a receipt number | PASS |
| TC-DB-004 | database | Official receipt default follows campus time (Asia/Manila) and uses the gapless counter | PASS |
| TC-DB-005 | database | Audit log is append-only (UPDATE, DELETE and TRUNCATE are refused) | PASS |
| TC-DB-006 | database | Processing is locked until payment is verified (trigger) | PASS |
| TC-DB-007 | database | Only one live payment per request (partial unique index) | PASS |
| TC-DB-008 | database | CHECK constraints: amount = fee x copies, copies 1-20, QR code format, receipt needs reference | PASS |
| TC-DB-009 | database | Mark-ready requires the whole checklist (trigger) | PASS |
| TC-DB-010 | database | Status history is written automatically for every status change | PASS |
| TC-DB-011 | database | Dashboard views run and totals are internally consistent | PASS |
| TC-DB-012 | database | "Today" boundaries use campus time: 00:30 PHT counts as today, not yesterday | PASS |
| TC-PERF-001 | performance | Empty-ledger baseline: single read p95 < 100 ms; 120 concurrent reads p95 < 1.5 s | PASS |
| TC-PERF-002 | performance | Latency does not grow with ledger size (3000 wallets / 15000 transactions seeded) | PASS |
| TC-PERF-003 | performance | A DemoWallet read is not blocked by an in-flight write burst (reads take no ledger lock) | PASS |
| TC-PERF-004 | performance | CAMPACT end-to-end payment flow (create -> pay -> check -> verify) completes in under 1.5 s | PASS |
| TC-PERF-005 | performance | 30 students submit and start payment at once: all succeed, no 5xx, p95 < 3 s | PASS |
| TC-PERF-006 | performance | While the ledger is locked for 16 s, writes fail fast with a retryable 503 (not an endless hang) and recover afterwards | PASS |
| TC-QR-001 | qr-code | 300 random payment codes (qr_ + 24 hex) all decode back to the exact code | PASS |
| TC-QR-002 | qr-code | Edge payloads decode: all-zero, all-f, shortest and longest allowed | PASS |
| TC-QR-003 | qr-code | A payload over 32 bytes is refused instead of drawing a corrupt code | PASS |
| TC-REG-001 | regression | Admin navigation smoke test | PASS |
| TC-REG-002 | regression | CAMPACT <-> DemoWallet integration flow | PASS |
| TC-UI-001 | ui-e2e | Student pays in DemoWallet and the screen confirms by itself (no "Check payment" click needed) | PASS |
| TC-UI-002 | ui-e2e | A transient 503 on a read is retried automatically and the page still loads | PASS |
| TC-UI-003 | ui-e2e | Network failure on a save shows a clear message instead of hanging | PASS |
| TC-UI-004 | ui-e2e | Stored XSS: HTML in an announcement is shown as text and never executes | PASS |
| TC-UI-005 | ui-e2e | Phone width (375 px): sign-in and dashboard have no horizontal scroll | PASS |
| TC-UI-006 | ui-e2e | Signing out ends the session: back/refresh cannot reopen the dashboard | PASS |
| TC-WAL-001 | wallet-api | Health endpoint reports simulation + PostgreSQL storage | PASS |
| TC-WAL-002 | wallet-api | Responses carry no-store and nosniff headers | PASS |
| TC-WAL-003 | wallet-api | Unknown route -> 404 JSON; unsupported method -> 404 JSON (no stack trace) | PASS |
| TC-WAL-004 | wallet-api | Malformed JSON -> 400, oversize body -> 413 | PASS |
| TC-WAL-010 | wallet-api | Missing / malformed / wrong tokens -> 401 | PASS |
| TC-WAL-011 | wallet-api | Token of one wallet cannot read another wallet's receipt | PASS |
| TC-WAL-012 | wallet-api | Cash-in amount 0 -> 422 | PASS |
| TC-WAL-013 | wallet-api | Cash-in amount 1 -> 200 | PASS |
| TC-WAL-014 | wallet-api | Cash-in amount 1000000 -> 200 | PASS |
| TC-WAL-015 | wallet-api | Cash-in amount 1000001 -> 422 | PASS |
| TC-WAL-016 | wallet-api | Cash-in amount -5 -> 422 | PASS |
| TC-WAL-017 | wallet-api | Cash-in amount 2.5 -> 422 | PASS |
| TC-WAL-018 | wallet-api | Cash-in amount "10" -> 422 | PASS |
| TC-WAL-019 | wallet-api | Cash-in amount true -> 422 | PASS |
| TC-WAL-020 | wallet-api | Cash-in amount null -> 422 | PASS |
| TC-WAL-021 | wallet-api | Wallet credit ceiling (1,000,000,000) enforced | PASS |
| TC-WAL-030 | wallet-api | Transfer rejects self, unknown recipient, insufficient funds | PASS |
| TC-WAL-031 | wallet-api | Transfer moves exact credits and history records both sides | PASS |
| TC-WAL-040 | wallet-api | Missing or malformed Idempotency-Key on a state change -> 422 | PASS |
| TC-WAL-041 | wallet-api | Same key + same body replays the original result once; different body -> 409 | PASS |
| TC-WAL-042 | wallet-api | Same key used by two different wallets does not collide | PASS |
| TC-WAL-050 | wallet-api | Payment request lifecycle: pending -> paid; double pay -> 409; owner-only cancel | PASS |
| TC-WAL-051 | wallet-api | A non-owner cannot cancel; a cancelled request cannot be paid | PASS |
| TC-WAL-052 | wallet-api | Paying an unknown / malformed code -> 404 | PASS |
| TC-WAL-053 | wallet-api | Request list is private to its merchant and ordered newest first | PASS |
| TC-WAL-060 | wallet-api | Register validation: username charset/length, password 8-72 bytes, display name | PASS |
| TC-WAL-061 | wallet-api | Register -> login (case-insensitive username) -> duplicate rejected -> logout revokes only that session | PASS |
| TC-WAL-062 | wallet-api | Unknown user and wrong password are indistinguishable (same status and message) | PASS |
| TC-WAL-063 | wallet-api | Unknown-user login costs about as much as a wrong-password login (no timing oracle) | PASS |
| TC-WAL-070 | wallet-api | 20 parallel payments of ONE request code -> exactly one succeeds, merchant credited once | PASS |
| TC-WAL-071 | wallet-api | No double-spend: 10 parallel transfers of 60 from a 100 balance -> one succeeds | PASS |
| TC-WAL-072 | wallet-api | 15 parallel retries with the SAME idempotency key apply once and return one reference | PASS |
| TC-WAL-073 | wallet-api | 40 parallel distinct cash-ins sum exactly (no lost updates) | PASS |
